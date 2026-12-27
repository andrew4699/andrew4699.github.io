// Anonymous release diagnostics. Install listeners only after a valid manifest is unlocked.
(() => {
  const prefix = 'soccer-diagnostics-v1:';
  const errorPrefix = prefix + 'error:';
  const startupPrefix = prefix + 'startup:';
  const stages = ['release-unlocked', 'service-worker', 'runtime-download', 'wasm-initialization', 'game-assets', 'lobby-ready'];
  const reasons = new Set(['out-of-memory', 'wasm-trap', 'javascript', 'download', 'webgl-context-lost', 'unity', 'unknown']);
  const maxErrors = 40, maxOverflow = 8, maxAttempts = 64, maxCount = 1_000_000;
  const retryLifetime = 6 * 24 * 60 * 60 * 1000; // Keep retries inside the server's seven-day receipt lifetime.
  const memory = new Map(), seen = new Set(), startupInFlight = new Set();
  const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const releasePattern = /^[0-9a-f]{32}(?![\s\S])/;
  const versionPattern = /^\d+(?:\.\d+)*(?![\s\S])/;
  const assetPattern = /^(?:Build|StreamingAssets)\/[A-Za-z0-9_. -]+(?:\/[A-Za-z0-9_. -]+)*(?![\s\S])/;
  const failures = new Set(['key-transfer', 'key-timeout', 'client-unavailable', 'release-mismatch', 'invalid-path',
    'download-http', 'download-network', 'decrypt', 'decompress', 'stream', 'unity-asset-request', 'unknown']);
  const scripts = new Set(['loader.js', 'worker.js', 'diagnostics.js', 'mobile.js', 'shader-warmup.js']);
  const captured = new WeakSet();
  const unityDownloads = new Map();
  let backend, build, platform, screen, startupId, startedAt, sequence = 0, currentStage = stages[0];
  let browserVersion, osVersion, releaseVersion, workerVersion;
  let active = false, terminal = false, sending = false, pending = false, retryDelay = 1000, timer, dropped = 0;

  function uuid() {
    if (crypto.randomUUID) return crypto.randomUUID();
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    const hex = Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  function keys(kind) {
    const found = new Set([...memory.keys()].filter(key => key.startsWith(kind)));
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key?.startsWith(kind)) found.add(key);
      }
    } catch { /* Private browsers can deny storage. */ }
    return [...found];
  }
  function read(key) {
    if (memory.has(key)) return memory.get(key);
    try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
  }
  function write(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      memory.delete(key);
    } catch { memory.set(key, value); }
  }
  function remove(key) {
    memory.delete(key);
    try { localStorage.removeItem(key); } catch {}
  }
  function entries(kind) {
    const result = [];
    for (const key of keys(kind)) {
      const entry = read(key);
      const item = kind === errorPrefix ? entry?.report : entry?.event;
      if (typeof entry?.backend === 'string' && Number.isFinite(entry.createdAt) && idPattern.test(item?.id ?? '')) result.push([key, entry]);
      else remove(key);
    }
    return result.sort((a, b) => a[1].createdAt - b[1].createdAt);
  }

  function browserInfo() {
    const ua = navigator.userAgent;
    const os = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) ? 'ios'
      : /Android/.test(ua) ? 'android' : /Windows/.test(ua) ? 'windows'
      : /Macintosh|Mac OS/.test(ua) ? 'macos' : /Linux/.test(ua) ? 'linux' : 'other';
    const family = /Edg(?:e|A|iOS)?\//.test(ua) ? 'edge' : /OPR\/|Opera\//.test(ua) ? 'opera' : /FxiOS|Firefox\//.test(ua) ? 'firefox'
      : /CriOS|Chrome\//.test(ua) ? 'chrome' : /Safari\//.test(ua) ? 'safari' : 'other';
    const browser = {
      edge: /Edg(?:e|A|iOS)?\/([\d.]+)/, opera: /(?:OPR|Opera)\/([\d.]+)/,
      firefox: /(?:FxiOS|Firefox)\/([\d.]+)/, chrome: /(?:CriOS|Chrome)\/([\d.]+)/,
      safari: /Version\/([\d.]+)/,
    }[family];
    const operatingSystem = {
      ios: /(?:CPU(?: iPhone)? OS|iPhone OS) ([\d_]+)/, android: /Android ([\d.]+)/,
      macos: /Mac OS X ([\d_\.]+)/, windows: /Windows NT ([\d.]+)/,
    }[os];
    return { platform: `${os}-${family}`, browserVersion: numericVersion(browser && ua.match(browser)?.[1]),
      osVersion: numericVersion(operatingSystem && ua.match(operatingSystem)?.[1]?.replaceAll('_', '.')) };
  }
  function numericVersion(value) {
    return typeof value === 'string' && value.length <= 24 && versionPattern.test(value) ? value : undefined;
  }
  function refreshBrowserVersions() {
    // Chromium reduces the user-agent string. Request only the two version fields;
    // avoid collecting the full user agent, model, architecture or other device data.
    const data = navigator.userAgentData;
    if (!data?.getHighEntropyValues) return;
    try {
      data.getHighEntropyValues(['platformVersion', 'fullVersionList']).then(hints => {
        const family = platform.split('-').at(-1);
        const brand = { chrome: 'Google Chrome', edge: 'Microsoft Edge', opera: 'Opera' }[family];
        const full = hints.fullVersionList?.find(entry => entry.brand === brand)?.version;
        browserVersion = numericVersion(full) ?? browserVersion;
        osVersion = numericVersion(hints.platformVersion) ?? osVersion;
      }).catch(() => {});
    } catch {}
  }
  const validRelease = value => typeof value === 'string' && releasePattern.test(value);
  const boundedInteger = (value, max, min = 0) => Number.isSafeInteger(value) && value >= min && value <= max;
  function assetPath(value) {
    return typeof value === 'string' && value.length <= 192 && assetPattern.test(value) &&
      !value.split('/').some(segment => segment === '.' || segment === '..') ? value : undefined;
  }
  function sourceFile(value) {
    if (scripts.has(value)) return value;
    const path = assetPath(value);
    return path?.startsWith('Build/') && path.endsWith('.js') ? path : undefined;
  }
  function runtimeAssetPath(value) {
    try {
      const root = new URL(`./runtime/${releaseVersion}/`, window.location.href);
      const url = new URL(value, window.location.href);
      if (url.origin !== root.origin || !url.pathname.startsWith(root.pathname)) return undefined;
      return assetPath(decodeURIComponent(url.pathname.slice(root.pathname.length)));
    } catch { return undefined; }
  }
  function canTrackUnityDownload(path) {
    return path?.startsWith('Build/') && (unityDownloads.has(path) || unityDownloads.size < 8);
  }
  function sourceLocation(filename, line, column) {
    try {
      const base = new URL('./', window.location.href);
      const url = new URL(filename, base);
      if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) return {};
      const relative = decodeURIComponent(url.pathname.slice(base.pathname.length));
      const script = sourceFile(relative.replace(/^runtime\/[0-9a-f]{32}\//, ''));
      if (!script) return {};
      return { sourceFile: script, line: boundedInteger(line, 100_000_000, 1) ? line : undefined,
        column: boundedInteger(column, 100_000_000, 1) ? column : undefined };
    } catch { return {}; }
  }
  function stackLocation(stack) {
    for (const frame of String(stack ?? '').slice(0, 16000).split('\n')) {
      const match = /(https?:\/\/[^\s()]+):(\d+):(\d+)\)?$/.exec(frame);
      if (match) {
        const location = sourceLocation(match[1], Number(match[2]), Number(match[3]));
        if (location.sourceFile) return location;
      }
    }
    return {};
  }
  function startupContext(occurredAt = Date.now()) {
    return { occurredAt, startedAt, browserVersion, osVersion, releaseVersion, workerVersion };
  }
  function errorContext(detail = {}) {
    const occurredAt = boundedInteger(detail.occurredAt, Number.MAX_SAFE_INTEGER, 1) ? detail.occurredAt : Date.now();
    const elapsed = occurredAt - startedAt;
    return { occurredAt, startupId, elapsedMs: boundedInteger(elapsed, retryLifetime) ? elapsed : undefined,
      browserVersion, osVersion, releaseVersion: validRelease(detail.releaseVersion) ? detail.releaseVersion : releaseVersion,
      publishedVersion: validRelease(detail.publishedVersion) ? detail.publishedVersion : undefined,
      workerVersion: validRelease(detail.workerVersion) ? detail.workerVersion : workerVersion,
      failure: failures.has(detail.failure) ? detail.failure : undefined, assetPath: assetPath(detail.assetPath),
      httpStatus: boundedInteger(detail.httpStatus, 599) ? detail.httpStatus : undefined,
      retryCount: boundedInteger(detail.retryCount, 32) ? detail.retryCount : undefined,
      part: boundedInteger(detail.part, 10000) ? detail.part : undefined, sourceFile: sourceFile(detail.sourceFile),
      line: boundedInteger(detail.line, 100_000_000, 1) ? detail.line : undefined,
      column: boundedInteger(detail.column, 100_000_000, 1) ? detail.column : undefined,
      receivedBytes: boundedInteger(detail.receivedBytes, Number.MAX_SAFE_INTEGER) ? detail.receivedBytes : undefined,
      expectedBytes: boundedInteger(detail.expectedBytes, Number.MAX_SAFE_INTEGER) ? detail.expectedBytes : undefined,
      online: typeof detail.online === 'boolean' ? detail.online : undefined,
      hidden: typeof detail.hidden === 'boolean' ? detail.hidden : undefined };
  }
  function contextSignature(context) {
    if (!context) return '';
    const { occurredAt, elapsedMs, ...details } = context;
    return JSON.stringify(details);
  }
  const clean = (text, limit) => text.replace(/[^A-Za-z0-9_ .,:;()<>\[\]#*+=!?|$-]+/g, ' ')
    .replace(/\s+/g, ' ').trim().slice(0, limit).trim();
  const scrub = text => text.replace(/"[^"]*(?:"|$)|'[^']*'|`[^`]*(?:`|$)|\S*[\\/@]\S*|\b[0-9a-fA-F-]{16,}\b/g, '*')
    .replace(/\b(?:authorization\s*[:=]?\s*(?:bearer\s+)?|bearer\s+|(?:password|token|cookie|credential|account(?:id)?|device(?:id)?|session(?:id)?|steamid|invite(?:code)?|username)\s*[:=]\s*)[^\s,;]+/gi, '*');
  function messageText(value) {
    return clean(scrub(String(value ?? '').slice(0, 4000).split('\n')[0]).replace(/\d+/g, '#'), 200) || 'Unknown error';
  }
  function browserStack(value) {
    const frames = String(value ?? '').slice(0, 16000).split('\n').flatMap(line => {
      const frame = /^\s*(?:at\s+)?([\w.:+<>|$`\[\]-]+)(?:\s*\(|@)/.exec(line);
      const wasm = /\b(wasm-function\[\d+\])/.exec(line);
      return frame ? [frame[1]] : wasm ? [wasm[1]] : [];
    });
    return clean(frames.slice(0, 40).join(' < '), 2000);
  }
  function classify(error) {
    const message = String(error?.message ?? error ?? '');
    if (/out[- ]of[- ]memory|memory allocation failed|cannot allocate memory|could not allocate memory|\boom\b/i.test(message)) return 'out-of-memory';
    if (error?.name === 'RuntimeError' || /memory access out of bounds|wasm trap|wasm-function|unreachable code/i.test(message)) return 'wasm-trap';
    if (/webgl.*context lost|contextlost/i.test(message)) return 'webgl-context-lost';
    if (/fetch|download|network|loading.*failed|failed to load|could not be loaded|HTTP [45]\d\d/i.test(message)) return 'download';
    return 'javascript';
  }
  const validBuild = value => /^(?:[0-9a-f]{40}|[0-9a-f]{32}|local|unknown)$/.test(value);
  const validScreen = value => typeof value === 'string' && /^[A-Za-z0-9._:/+-]{1,96}$/.test(value);
  const stageScreen = () => 'loading/' + currentStage;
  const errorKey = id => errorPrefix + id;
  const startupKey = id => startupPrefix + id;

  function schedule(delay = 0) {
    if (!active) return;
    if (sending) { pending = true; return; }
    if (timer) return;
    timer = setTimeout(() => { timer = null; void flush(); }, delay);
  }
  function addError(report, overflow = false) {
    const key = errorKey(report.id);
    if (read(key)) return true;
    const all = entries(errorPrefix);
    // Only the originating launch can merge unsent entries. Overflow counters have a longer
    // coalescing window so a prolonged offline error storm still keeps its dropped count.
    // Other tabs wait beyond that window before sending an unsealed entry.
    const now = Date.now();
    const existing = all.find(([, e]) => e.owner === startupId && e.backend === backend && !e.firstAttempt &&
      now - (e.updatedAt ?? e.createdAt) < (overflow ? 60000 : 1000) && e.overflow === overflow && e.report.build === report.build &&
      e.report.screen === report.screen && e.report.error === report.error &&
      contextSignature(e.report.context) === contextSignature(report.context) && e.report.count <= maxCount - report.count);
    if (existing) {
      const [existingKey, e] = existing;
      e.report.count += report.count;
      e.report.first ||= report.first;
      if (overflow) e.updatedAt = now;
      write(existingKey, e);
      return true;
    }
    const sameKind = all.filter(([, e]) => Boolean(e.overflow) === overflow);
    if (sameKind.length >= (overflow ? maxOverflow : maxErrors)) return false;
    write(key, { report, backend, owner: startupId, createdAt: now, firstAttempt: 0, overflow });
    return true;
  }
  function noteDropped(count) {
    dropped = Math.min(maxCount, dropped + count);
    if (!dropped) return;
    const report = { id: uuid(), build, platform, screen: 'diagnostics', error: 'Diagnostic queue overflow', stack: '', count: dropped, first: false };
    if (addError(report, true)) { dropped = 0; schedule(); }
  }
  function queueError(error, stack, supplied, detail) {
    if (!active) return false;
    const reportBuild = supplied?.build !== 'local' && validBuild(supplied?.build) ? supplied.build : build;
    const stackText = supplied ? clean(scrub(String(stack ?? '').slice(0, 4000)), 2000) : browserStack(stack);
    const method = supplied ? '' : stackText.split(' < ')[0].slice(0, 80);
    const suffix = method ? ' at ' + method : '';
    const signature = messageText(error).slice(0, 200 - suffix.length).trimEnd() + suffix;
    const firstKey = reportBuild + '\n' + signature;
    const first = supplied && typeof supplied.first === 'boolean' ? supplied.first : !seen.has(firstKey) && seen.size < 256;
    if (seen.size < 256) seen.add(firstKey);
    const count = Number.isSafeInteger(supplied?.count) ? Math.max(1, Math.min(maxCount, supplied.count)) : 1;
    const reportScreen = validScreen(supplied?.screen) ? supplied.screen : screen;
    const report = { id: idPattern.test(supplied?.id ?? '') ? supplied.id : uuid(), build: reportBuild, platform,
      screen: currentStage !== 'lobby-ready' && /^loading(?:\/error)?$/.test(reportScreen) ? stageScreen() : reportScreen,
      error: signature, stack: stackText, count, first };
    // An old Unity report may have survived a previous launch. Its original launch is unknown.
    if (reportBuild === build) report.context = errorContext(detail ?? (supplied ? supplied.context : stackLocation(stack)));
    if (!addError(report)) noteDropped(count);
    schedule();
    return true;
  }
  function snapshot(status, reason, immediate = false) {
    if (!active || terminal) return;
    const event = { id: startupId, sequence: ++sequence, build, platform, stage: currentStage, status, context: startupContext() };
    if (status === 'failed') event.reason = reasons.has(reason) ? reason : 'unknown';
    if (status === 'ready' || status === 'failed' || status === 'exited') terminal = true;
    const key = startupKey(startupId);
    if (!read(key)) {
      const all = entries(startupPrefix);
      if (all.length >= maxAttempts) { remove(all[0][0]); noteDropped(1); }
    }
    write(key, { event, backend, createdAt: startedAt });
    if (immediate) void sendStartup(key).catch(() => schedule(retryDelay));
    schedule();
  }

  function post(path, payload) {
    return fetch(new URL(backend + '/api/v1/diagnostics/' + path), { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload), credentials: 'omit', redirect: 'error', keepalive: true,
      ...(typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? { signal: AbortSignal.timeout(10000) } : {}) });
  }
  async function sendErrors(batch) {
    const reports = [];
    for (const [key] of batch) {
      const e = read(key);
      if (!e || e.backend !== backend) continue;
      if (e.firstAttempt && Date.now() - e.firstAttempt >= retryLifetime) { remove(key); noteDropped(e.report.count); continue; }
      if (!e.firstAttempt) { e.firstAttempt = Date.now(); write(key, e); }
      reports.push([key, e.report]);
    }
    if (!reports.length) return;
    const payload = { reports: reports.map(([, report]) => report) };
    const response = JSON.stringify(payload).length <= 8192 ? await post('errors', payload) : { status: 413 };
    if (response.status === 400 || response.status === 413) {
      if (reports.length === 1) {
        const [key, report] = reports[0];
        const overflow = read(key)?.overflow;
        remove(key);
        if (!overflow) noteDropped(report.count);
        return;
      }
      const middle = Math.floor(reports.length / 2);
      await sendErrors(reports.slice(0, middle));
      await sendErrors(reports.slice(middle));
      return;
    }
    if (!response.ok) throw new Error('diagnostics delivery failed');
    const result = await response.json();
    const rejected = new Set(result.rejected ?? []);
    const acknowledged = new Set([...(result.acknowledged ?? []), ...rejected]);
    for (const [key, report] of reports) if (acknowledged.has(report.id) && read(key)?.report.id === report.id) {
      const overflow = read(key).overflow;
      remove(key);
      if (rejected.has(report.id) && !overflow) noteDropped(report.count);
    }
    if (reports.some(([, report]) => !acknowledged.has(report.id))) throw new Error('diagnostics response incomplete');
  }
  async function sendStartup(key) {
    const e = read(key);
    if (!e || e.backend !== backend) return;
    if (Date.now() - e.createdAt >= retryLifetime) { remove(key); return; }
    const requestId = e.event.id + ':' + e.event.sequence;
    if (startupInFlight.has(requestId)) return;
    startupInFlight.add(requestId);
    try {
      const response = await post('startup', e.event);
      if (response.ok || [400, 409, 413].includes(response.status)) {
        if (read(key)?.event.sequence === e.event.sequence) remove(key);
        return;
      }
      throw new Error('startup diagnostics delivery failed');
    } finally {
      startupInFlight.delete(requestId);
    }
  }
  async function flush() {
    if (!active || sending) return;
    sending = true;
    let retry = false, remaining = false;
    try {
      const startups = entries(startupPrefix).filter(([, e]) => e.backend === backend);
      try { for (const [key] of startups.slice(0, 8)) await sendStartup(key); } catch { retry = true; }
      remaining ||= startups.length > 8;
      const errors = entries(errorPrefix).filter(([, e]) => e.backend === backend);
      const eligible = errors.filter(([, e]) => e.owner === startupId || e.firstAttempt ||
        Date.now() - (e.updatedAt ?? e.createdAt) >= (e.overflow ? 120000 : 2000));
      try { for (let i = 0; i < Math.min(eligible.length, 12); i += 3) await sendErrors(eligible.slice(i, i + 3)); } catch { retry = true; }
      remaining ||= errors.length > Math.min(eligible.length, 12);
      noteDropped(0);
    } catch { retry = true; }
    finally {
      sending = false;
      if (retry) { schedule(retryDelay); retryDelay = Math.min(retryDelay * 2, 60000); }
      else { retryDelay = 1000; if (pending || remaining) schedule(remaining ? 2000 : 0); }
      pending = false;
    }
  }
  function capture(error, explicitReason, fatal = false, location) {
    if (!active) return;
    const reason = explicitReason ?? classify(error);
    if (error && !captured.has(error)) queueError((error.name ? error.name + ': ' : '') + (error.message ?? String(error)), error.stack,
      undefined, location?.sourceFile ? location : stackLocation(error.stack));
    // Ordinary JS exceptions may be recoverable. The loader or Unity explicitly reports a
    // fatal startup error, and a memory allocation error or Wasm trap can stop the runtime itself.
    if (fatal || reason === 'out-of-memory' || reason === 'wasm-trap') snapshot('failed', reason, true);
  }
  function assetFailure(detail, error) {
    if (!active || !detail || !failures.has(detail.failure)) return;
    if (validRelease(detail.workerVersion)) workerVersion = detail.workerVersion;
    let location = error ? stackLocation(error.stack) : {};
    if (error && !location.sourceFile) location = sourceLocation(error.sourceURL ?? error.fileName,
      error.line ?? error.lineNumber, error.column ?? error.columnNumber);
    const message = error ? (error.name ? error.name + ': ' : '') + (error.message ?? String(error)) : 'Asset load failed: ' + detail.failure;
    queueError(message, error?.stack, undefined, { ...detail, ...location });
    if (error && typeof error === 'object') captured.add(error);
  }

  window.soccerDiagnostics = {
    get backend() { return backend; },
    start(releaseBackend, releaseBuild, version) {
      if (active) return;
      const url = new URL(releaseBackend);
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return;
      backend = url.href.replace(/\/+$/, '');
      build = validBuild(releaseBuild) ? releaseBuild : 'unknown';
      ({ platform, browserVersion, osVersion } = browserInfo());
      releaseVersion = validRelease(version) ? version : undefined;
      screen = stageScreen();
      startupId = uuid();
      startedAt = Date.now();
      active = true;
      refreshBrowserVersions();
      // A different backend override must never receive old reports. Prune stale local
      // entries for any backend, even when that backend will never be visited again.
      for (const [key, e] of entries(startupPrefix)) if (startedAt - e.createdAt >= retryLifetime) remove(key);
      for (const [key, e] of entries(errorPrefix)) if ((e.firstAttempt || e.backend !== backend) &&
        startedAt - (e.firstAttempt || e.createdAt) >= retryLifetime) {
        remove(key);
        if (e.backend === backend && !e.overflow) noteDropped(e.report.count);
      }
      snapshot('loading', undefined, true);
      window.addEventListener('error', event => {
        try { if (!/-extension:/.test(event.filename ?? '') && (event.error || event.message)) capture(event.error ?? event.message,
          undefined, false, sourceLocation(event.filename, event.lineno, event.colno)); } catch {}
      }, true);
      window.addEventListener('unhandledrejection', event => { try { capture(event.reason); } catch {} }, true);
      document.addEventListener('visibilitychange', () => snapshot(document.hidden ? 'hidden' : 'loading', undefined, true));
      window.addEventListener('pagehide', event => snapshot(event.persisted ? 'hidden' : 'exited', undefined, true));
      window.addEventListener('pageshow', event => { if (event.persisted) snapshot('loading', undefined, true); });
      window.addEventListener('online', () => schedule());
      setInterval(() => { if (!document.hidden) snapshot('loading'); schedule(); }, 60000);
    },
    stage(next) {
      if (!active || terminal || !stages.includes(next) || stages.indexOf(next) <= stages.indexOf(currentStage)) return;
      currentStage = next;
      screen = stageScreen();
      snapshot(next === 'lobby-ready' ? 'ready' : 'loading', undefined, true);
    },
    context(next) { if (active && validScreen(next)) screen = currentStage !== 'lobby-ready' && /^loading(?:\/error)?$/.test(next) ? stageScreen() : next; },
    workerVersion(version) { if (active && validRelease(version)) workerVersion = version; },
    assetFailure,
    unityDownloadResponse(url, status, contentLength) {
      if (!active) return;
      const path = runtimeAssetPath(url);
      if (!canTrackUnityDownload(path)) return;
      const expectedBytes = /^\d+$/.test(contentLength ?? '') ? Number(contentLength) : undefined;
      unityDownloads.set(path, { httpStatus: status, receivedBytes: 0, expectedBytes });
    },
    unityDownloadProgress(url, event) {
      if (!active) return;
      const path = runtimeAssetPath(url);
      if (!canTrackUnityDownload(path)) return;
      unityDownloads.set(path, { httpStatus: event.response?.status, receivedBytes: event.loaded,
        expectedBytes: event.lengthComputable ? event.total : undefined });
    },
    unityDownloadFailure(url, error, loaderPath) {
      if (!active) return;
      const path = runtimeAssetPath(url);
      assetFailure({ failure: 'unity-asset-request', assetPath: path, sourceFile: loaderPath,
        ...unityDownloads.get(path), online: navigator.onLine, hidden: document.hidden }, error);
      unityDownloads.delete(path);
    },
    failUnity(reason, error) { capture(error, reason ?? (error ? classify(error) : 'unity'), true); },
    recordUnity(reportJSON) {
      if (!active) return false;
      try { const report = JSON.parse(reportJSON); return report && typeof report.error === 'string' && queueError(report.error, report.stack, report); }
      catch { return false; }
    },
  };
})();
