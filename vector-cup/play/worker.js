const prefix = new URL('runtime/', self.registration.scope).pathname;
const offlineScope = new URL('./', self.registration.scope);
const offlineCachePrefix = `MisoOffline:${offlineScope.pathname}:`;
// The packager stamps the exact worker source, independently of the page's release.
const workerStamp = '48f15eadc63a8eb8433387a493be98ce';
const isVersion = value => typeof value === 'string' && /^[a-f0-9]{32}(?![\s\S])/.test(value);
const workerVersion = isVersion(workerStamp) ? workerStamp : undefined;

async function offlineMatch(cacheName, url) {
  // Looking up a named cache does not create it. Ordinary online sessions need
  // no offline storage, and unavailable storage must not disrupt networking.
  try { return await caches.match(url, { cacheName: offlineCachePrefix + cacheName }); }
  catch { return undefined; }
}

async function installedShell(file) {
  const marker = await offlineMatch('index', new URL('offline-install', offlineScope).href);
  if (!marker) return undefined;
  let version;
  try { ({ version } = await marker.json()); } catch { return undefined; }
  if (!isVersion(version)) return undefined;
  return offlineMatch(version, new URL(file, offlineScope).href);
}

const shellFiles = new Set([
  'index.html', 'mobile.js', 'diagnostics.js', 'shader-warmup.js', 'loader.js',
  'manifest.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png',
  'install-guide/chrome-home.webp', 'install-guide/chrome-share.webp',
  'install-guide/confirm.webp', 'install-guide/safari-home.webp', 'install-guide/safari-share.webp',
]);

function shellFile(url, request) {
  if (request.method !== 'GET' || !url.pathname.startsWith(offlineScope.pathname)) return undefined;
  const file = url.pathname.slice(offlineScope.pathname.length);
  if (request.mode === 'navigate') return file === '' || file === 'index.html' ? 'index.html' : undefined;
  // Explicit installer downloads must get the new shell from the network, not
  // accidentally add the previous version's fallback to a new installation.
  if (url.search || request.cache === 'no-store') return undefined;
  return shellFiles.has(file) ? file : undefined;
}

// Nothing here may wait for ever: the browser shows a blank page with a spinner until the page itself is answered.
function withinMs(promise, ms) {
  let timer;
  return Promise.race([promise, new Promise(resolve => { timer = setTimeout(resolve, ms); })]).finally(() => clearTimeout(timer));
}

const shellWaitMs = [6_000, 20_000], installedShellWaitMs = 3_000;
async function fetchShell(request, ms, cache) {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), ms);
  try { return { response: await fetch(request, { signal: abort.signal, ...(cache && { cache }) }) }; }
  catch (failed) { return { failed, stalled: abort.signal.aborted }; }
  finally { clearTimeout(timer); }
}

async function serveShell(request, file) {
  let { response, failed, stalled } = await fetchShell(request, shellWaitMs[0]);
  if (response && response.status < 500) return response;
  const cached = await withinMs(installedShell(file), installedShellWaitMs);
  if (cached) {
    response?.body?.cancel().catch(() => {});
    return cached;
  }
  // A new request gets past a connection or a cache entry that never answers.
  if (stalled) ({ response, failed } = await fetchShell(request, shellWaitMs[1], 'reload'));
  if (response) return response;
  throw failed;
}

function safeAssetPath(path) {
  return typeof path === 'string' && path.length <= 192 &&
    /^(?:Build|StreamingAssets)\/[A-Za-z0-9_. -]+(?:\/[A-Za-z0-9_. -]+)*(?![\s\S])/.test(path) &&
    !path.split('/').some(part => part === '.' || part === '..') ? path : undefined;
}

let publishedLookup;
function publishedVersion() {
  if (publishedLookup) return publishedLookup;
  const abort = new AbortController();
  let timer;
  publishedLookup = Promise.race([
    (async () => {
      try {
        const response = await fetch(new URL('release.json', self.registration.scope), { cache: 'no-store', signal: abort.signal });
        const { version } = response.ok ? await response.json() : {};
        return isVersion(version) ? version : undefined;
      } catch { return undefined; }
    })(),
    new Promise(resolve => { timer = setTimeout(() => { abort.abort(); resolve(undefined); }, 1500); }),
  ]).finally(() => { clearTimeout(timer); publishedLookup = undefined; });
  return publishedLookup;
}

// Report only fixed technical fields. Never include exception text, full URLs or the key.
function assetReporter(event, releaseVersion, assetPath) {
  let pending;
  return (failure, { httpStatus, retryCount, part, published } = {}) => {
    if (pending || event.request.signal?.aborted) return pending;
    const occurredAt = Date.now();
    pending = (async () => {
      const client = await self.clients.get(event.clientId);
      if (!client) return;
      client.postMessage({ assetDiagnostic: {
        occurredAt, releaseVersion, publishedVersion: published ?? await publishedVersion(), workerVersion,
        failure, assetPath, httpStatus, retryCount,
        part: Number.isInteger(part) && part >= 0 && part <= 10000 ? part : undefined, sourceFile: 'worker.js',
      } });
    })().catch(() => {});
    // The initial fetch can return immediately. Streaming error paths await this
    // bounded lookup because the fetch event may already be finishing.
    try { event.waitUntil(pending); } catch { }
    return pending;
  };
}

function assetError(failure, details = {}) {
  return Object.assign(new Error(failure), { failure, ...details });
}
function outdatedRelease(error, published) {
  return assetError('release-mismatch', { status: 409, httpStatus: error.httpStatus,
    retryCount: error.retryCount, published });
}
const contentTypes = {
  js: 'application/javascript',
  wasm: 'application/wasm',
  json: 'application/json',
  png: 'image/png',
  jpg: 'image/jpeg',
  wav: 'audio/wav',
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
};

// Ask the network for the page and its scripts at the same time as this worker. A worker that is slow to start or
// has stopped answering then no longer holds up the page. The worker's answer still counts when the network fails.
function raceShell(event) {
  if (!event.addRoutes) return;
  const source = 'race-network-and-fetch-handler';
  const scripts = [...shellFiles].filter(file => file.endsWith('.js'));
  return event.addRoutes([
    { condition: { requestMode: 'navigate' }, source },
    // This worker never answers for these, so the page need not wait for it either. The page downloads the encrypted
    // files itself when this worker has stopped.
    { condition: { urlPattern: new URL('release.json', offlineScope).href }, source: 'network' },
    { condition: { urlPattern: { pathname: offlineScope.pathname + 'encrypted/*' } }, source: 'network' },
    ...scripts.map(file => ({ condition: { urlPattern: new URL(file, offlineScope).href, requestMethod: 'GET' }, source })),
  ]);
}

self.addEventListener('install', event => {
  // The worker does the same work without these rules, so a browser that refuses them still installs it.
  try { event.waitUntil(Promise.resolve(raceShell(event)).catch(() => {})); } catch { }
  event.waitUntil(self.skipWaiting());
});
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

// Each unlocked page seeds its own release. Keep only a bounded, in-memory cache
// of non-extractable keys so a suspended page does not have to answer every read.
const releaseCache = new Map();
const releaseCacheLimit = 32;
function rememberRelease(clientId, version, task) {
  const entry = { version, task };
  releaseCache.delete(clientId);
  releaseCache.set(clientId, entry);
  while (releaseCache.size > releaseCacheLimit) releaseCache.delete(releaseCache.keys().next().value);
  task.catch(() => { if (releaseCache.get(clientId) === entry) releaseCache.delete(clientId); });
  return task;
}

async function importRelease(data) {
  if (!(data?.keyBytes instanceof ArrayBuffer) || data.keyBytes.byteLength !== 32 ||
      !data.split || typeof data.split !== 'object') throw assetError('key-transfer');
  try {
    const key = await crypto.subtle.importKey('raw', data.keyBytes, 'AES-GCM', false, ['decrypt']);
    return { key, split: data.split };
  } catch { throw assetError('key-transfer'); }
}

async function requestRelease(clientId, version, assetPath) {
  const client = await self.clients.get(clientId);
  if (!client) throw assetError('client-unavailable');
  const channel = new MessageChannel();
  let timeout;
  try {
    return await new Promise((resolve, reject) => {
      timeout = setTimeout(() => reject(assetError('key-timeout')), 12000);
      channel.port1.onmessage = event => {
        if (!event.data) reject(assetError('key-transfer'));
        else resolve(event.data);
      };
      channel.port1.onmessageerror = () => reject(assetError('key-transfer'));
      try { client.postMessage({ releaseKey: version, workerVersion, assetPath }, [channel.port2]); }
      catch { reject(assetError('key-transfer')); }
    });
  } finally {
    clearTimeout(timeout);
    channel.port1.close();
  }
}

function releaseAccess(clientId, version, assetPath) {
  const entry = releaseCache.get(clientId);
  if (entry?.version === version) {
    releaseCache.delete(clientId);
    releaseCache.set(clientId, entry);
    return entry.task;
  }
  return rememberRelease(clientId, version, requestRelease(clientId, version, assetPath).then(importRelease));
}

// GitHub Pages occasionally answers 503 or drops a transfer. Retry temporary
// failures, and abort a stalled response without penalizing slow downloads that
// continue to make progress.
const retryDelays = [500, 1000, 2000, 4000, 8000, 15000];
const downloadIdleMs = 15000;

async function download(url, signal, cache, onBytes) {
  if (signal?.aborted) throw signal.reason;
  const version = url.searchParams.get('v');
  if (cache !== 'reload' && isVersion(version)) {
    const response = await offlineMatch(version, url.href);
    if (response?.ok) {
      let bytes;
      try { bytes = await response.arrayBuffer(); } catch { /* Fall back to the normal download. */ }
      if (signal?.aborted) throw signal.reason;
      if (bytes) {
        onBytes?.(bytes.byteLength);
        return { bytes, httpStatus: response.status, retryCount: 0 };
      }
    }
  }
  let stalls = 0;
  for (let attempt = 0; ; attempt++) {
    if (signal?.aborted) throw signal.reason;
    let status = 503, httpStatus = 0, failure = 'download-network';
    const abort = new AbortController();
    const onAbort = () => abort.abort(signal.reason);
    signal?.addEventListener('abort', onAbort, { once: true });
    let timer, received = 0;
    function progress() {
      clearTimeout(timer);
      timer = setTimeout(() => { stalls++; abort.abort(); }, downloadIdleMs);
    }
    try {
      progress();
      const response = await fetch(url, { signal: abort.signal, cache });
      httpStatus = response.status;
      if (response.ok) {
        progress();
        const body = response.body?.pipeThrough(new TransformStream({
          transform(chunk, controller) {
            progress();
            received += chunk.byteLength;
            onBytes?.(chunk.byteLength);
            controller.enqueue(chunk);
          },
        }));
        const bytes = await (body ? new Response(body) : response).arrayBuffer();
        return { bytes, httpStatus, retryCount: attempt };
      }
      status = response.status;
      failure = 'download-http';
      response.body?.cancel().catch(() => {});
    } catch { onBytes?.(-received); } // A dropped connection, including a failure while reading a successful response.
    finally { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); }
    if (signal?.aborted) throw signal.reason;
    const temporary = status >= 500 || status === 429 || status === 408;
    if (!temporary || stalls >= 2 || attempt === retryDelays.length) throw assetError(failure, { status, httpStatus, retryCount: attempt });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', abort);
        resolve();
      }, retryDelays[attempt] * (.75 + Math.random() / 2));
      function abort() {
        clearTimeout(timer);
        reject(signal.reason);
      }
      signal?.addEventListener('abort', abort, { once: true });
    });
  }
}

// Fetch only the small, format-independent startup packs ahead of Unity.
// Keep encrypted bytes per tab; the original request still performs sequential
// authentication/decompression, and retries normally after a speculative failure.
const startupPrefetch = new Map();
const prefetchQueue = [];
let prefetchActive = 0;
const prefetchLimit = 2;
const prefetchCapacity = 8;

function prefetchKey(clientId, asset) { return clientId + '|' + asset.href; }

function pumpStartupPrefetch() {
  while (prefetchActive < prefetchLimit && prefetchQueue.length) {
    const entry = prefetchQueue.shift();
    if (entry.abort.signal.aborted) {
      entry.reject(entry.abort.signal.reason);
      continue;
    }
    prefetchActive++;
    download(entry.asset, entry.abort.signal).then(entry.resolve, entry.reject).finally(() => {
      prefetchActive--;
      pumpStartupPrefetch();
    });
  }
}

function prefetchStartupPart(clientId, asset) {
  const key = prefetchKey(clientId, asset);
  if (startupPrefetch.has(key)) return startupPrefetch.get(key).task;
  if (startupPrefetch.size >= prefetchCapacity) return Promise.resolve();
  const entry = { asset, abort: new AbortController() };
  entry.task = new Promise((resolve, reject) => {
    Object.assign(entry, { resolve, reject });
    prefetchQueue.push(entry);
  });
  entry.expiry = setTimeout(() => {
    startupPrefetch.delete(key);
    entry.abort.abort();
  }, 30_000);
  startupPrefetch.set(key, entry);
  pumpStartupPrefetch();
  return entry.task;
}

async function takeStartupPrefetch(clientId, asset, signal, onBytes) {
  const key = prefetchKey(clientId, asset);
  const entry = startupPrefetch.get(key);
  if (!entry) return download(asset, signal, undefined, onBytes);
  startupPrefetch.delete(key);
  clearTimeout(entry.expiry);
  const cancel = () => entry.abort.abort(signal.reason);
  if (signal?.aborted) cancel();
  else signal?.addEventListener('abort', cancel, { once: true });
  try {
    return await entry.task;
  } catch {
    return await download(asset, signal, undefined, onBytes);
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
}

self.addEventListener('message', event => {
  const seed = event.data?.releaseAccess;
  if (seed && event.source?.id && isVersion(seed.version)) {
    const clientId = event.source.id;
    const port = event.ports[0];
    const task = rememberRelease(clientId, seed.version, importRelease(seed));
    event.waitUntil(task.then(async () => {
      port?.postMessage({ ready: true });
      // Crash/close may bypass pagehide. Prune dead clients opportunistically on
      // the next startup, and cap the cache even if the client list is stale.
      const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const live = new Set(clients.map(client => client.id));
      for (const id of releaseCache.keys()) if (id !== clientId && !live.has(id)) releaseCache.delete(id);
    }, () => port?.postMessage({ ready: false })).catch(() => {}).finally(() => port?.close()));
    return;
  }
  if (event.data?.diagnosticWorkerVersion === true) {
    try { event.source?.postMessage({ diagnosticWorkerVersion: workerVersion }); } catch { }
    return;
  }
  const { version, paths } = event.data?.startupPrefetch ?? {};
  if (!event.source?.id || !/^[a-f0-9]{32}$/.test(version ?? '') || !Array.isArray(paths)) return;
  const tasks = [];
  for (const path of paths.slice(0, prefetchCapacity)) {
    // The authenticated release manifest advertises these paths. Never accept
    // arbitrary URLs, different asset folders, media, or multipart requests.
    if (typeof path !== 'string' || !/^StreamingAssets\/Soccer\/startup\/(?:index\.json|[A-Za-z0-9_-]+\.pack)$/.test(path)) continue;
    const asset = new URL('encrypted/' + path + '.enc', self.registration.scope);
    asset.searchParams.set('v', version);
    tasks.push(prefetchStartupPart(event.source.id, asset));
  }
  event.waitUntil(Promise.allSettled(tasks));
});

// Browsers request the first two bytes to probe media support, then arbitrary ranges for playback and seeking.
// Each media part is independently authenticated and maps directly to its original byte offsets.
function mediaRange(header, bytes) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, bytes - Number(match[2]));
  const end = !match[1] || !match[2] ? bytes - 1 : Math.min(bytes - 1, Number(match[2]));
  return Number.isSafeInteger(start) && start >= 0 && start <= end && start < bytes ? { start, end } : null;
}

async function serveMedia(request, headers, bytes, chunkBytes, open, report) {
  headers['Accept-Ranges'] = 'bytes';
  const range = request.method === 'GET' ? request.headers.get('Range') : null;
  const interval = range === null ? { start: 0, end: bytes - 1 } : mediaRange(range, bytes);
  if (!interval) {
    headers['Content-Range'] = `bytes */${bytes}`;
    return new Response(null, { status: 416, headers });
  }
  const { start, end } = interval;
  const status = range === null ? 200 : 206;
  headers['Content-Length'] = end - start + 1;
  if (range !== null) headers['Content-Range'] = `bytes ${start}-${end}/${bytes}`;
  if (request.method === 'HEAD') return new Response(null, { status, headers });

  const abort = new AbortController();
  const onAbort = () => abort.abort(request.signal.reason);
  request.signal.addEventListener('abort', onAbort, { once: true });
  if (request.signal.aborted) onAbort();
  const firstPart = Math.floor(start / chunkBytes);
  const lastPart = Math.floor(end / chunkBytes);
  let next = firstPart;
  let cancelled = false;
  function cleanup() {
    request.signal.removeEventListener('abort', onAbort);
  }
  async function piece(part) {
    const data = await open(part, abort.signal);
    const offset = part * chunkBytes;
    return data.subarray(Math.max(0, start - offset), Math.min(data.length, end - offset + 1));
  }
  const body = new ReadableStream({
    async pull(controller) {
      try {
        controller.enqueue(await piece(next++));
        if (next > lastPart) {
          cleanup();
          controller.close();
        }
      } catch (error) {
        cleanup();
        if (!cancelled) {
          await report('stream');
          if (!cancelled) controller.error(error);
        }
      }
    },
    cancel() {
      cancelled = true;
      cleanup();
      abort.abort();
    },
  }, { highWaterMark: 0 });
  return new Response(body, { status, headers });
}

// Decompression can fail while the browser consumes a response, after respondWith
// has returned. Observe the stream without buffering the decoded asset.
function observeDecompression(stream, report, stop) {
  const reader = stream.getReader();
  let cancelled = false;
  return new ReadableStream({
    async pull(controller) {
      try {
        const { value, done } = await reader.read();
        if (cancelled) return;
        if (done) {
          reader.releaseLock();
          controller.close();
        } else controller.enqueue(value);
      } catch (error) {
        if (cancelled) return;
        await report('decompress');
        if (!cancelled) {
          reader.releaseLock();
          controller.error(error);
        }
      }
    },
    async cancel(reason) {
      cancelled = true;
      stop(reason);
      try { await reader.cancel(reason); } finally { reader.releaseLock(); }
    },
  }, { highWaterMark: 0 });
}

// Tell the loading screen how much of an engine file has arrived.
function progressReporter(clientId, path) {
  let received = 0, sentAt = 0;
  return bytes => {
    received += bytes;
    const now = Date.now();
    if (now - sentAt < 200) return;
    sentAt = now;
    self.clients.get(clientId).then(client => client?.postMessage({ downloadProgress: { path, received } })).catch(() => {});
  };
}

async function serve(event, requestPath) {
  const { clientId, request } = event;
  const match = /^([a-f0-9]{32})\/((?:Build|StreamingAssets)\/.+)$/.exec(requestPath);
  if (!match) {
    const version = requestPath.split('/')[0];
    assetReporter(event, isVersion(version) ? version : undefined)('invalid-path');
    return new Response(null, { status: 404 });
  }
  const [, version, encodedPath] = match;
  let path;
  try { path = decodeURIComponent(encodedPath); }
  catch {
    assetReporter(event, version)('invalid-path');
    return new Response(null, { status: 404 });
  }
  const report = assetReporter(event, version, safeAssetPath(path));
  try {
    let access;
    try { access = await releaseAccess(clientId, version, safeAssetPath(path)); }
    catch (error) {
      const published = await publishedVersion();
      if (published && published !== version) throw outdatedRelease(error, published);
      error.published = published;
      throw error;
    }
    const { parts = 1, bytes, chunkBytes } = access.split[path] ?? {};
    const multipart = chunkBytes || parts > 1;
    let singlePartDownload;
    const onBytes = path.startsWith('Build/') ? progressReporter(clientId, path) : undefined;
    async function open(part, signal) {
      const asset = new URL('encrypted/' + encodedPath + '.enc' + (multipart ? '.' + part : ''), self.registration.scope);
      asset.searchParams.set('v', version);
      async function read(retryCount = 0, fresh = false) {
        let downloaded;
        try {
          downloaded = fresh || multipart ? await download(asset, signal, fresh ? 'reload' : undefined, onBytes)
            : await takeStartupPrefetch(clientId, asset, signal, onBytes);
        } catch (error) {
          if (error?.retryCount !== undefined) error.retryCount += retryCount;
          throw error;
        }
        const details = { httpStatus: downloaded.httpStatus, retryCount: downloaded.retryCount + retryCount, part };
        if (!multipart) singlePartDownload = details;
        const sealed = new Uint8Array(downloaded.bytes);
        const name = multipart ? `${path}#${part}/${parts}` : path;
        try {
          return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: sealed.subarray(0, 12), additionalData: new TextEncoder().encode(name) },
            access.key, sealed.subarray(12)));
        } catch { throw assetError('decrypt', details); }
      }
      const possiblyReplaced = error => error?.failure === 'decrypt' || error?.status === 404;
      try {
        try { return await read(); }
        catch (error) {
          if (signal?.aborted || !possiblyReplaced(error)) throw error;
          let published = await publishedVersion();
          if (published && published !== version) throw outdatedRelease(error, published);
          // A temporary missing or corrupt ciphertext can recover when the
          // requested release is still current. Bypass the HTTP cache once.
          if (published !== version) throw error;
          try { return await read((error.retryCount ?? 0) + 1, true); }
          catch (retryError) {
            if (signal?.aborted || !possiblyReplaced(retryError)) throw retryError;
            published = await publishedVersion();
            if (published && published !== version) throw outdatedRelease(retryError, published);
            retryError.published = published;
            throw retryError;
          }
        }
      } catch (error) {
        if (!signal?.aborted) report(error?.failure ?? 'unknown', { httpStatus: error?.httpStatus,
          retryCount: error?.retryCount, part, published: error?.published });
        throw error;
      }
    }

    const headers = { 'Content-Type': contentTypes[path.split('.').at(-1)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' };
    if (chunkBytes) return await serveMedia(request, headers, bytes, chunkBytes, open, report);

    // Hold one or two parts in memory, never the whole file.
    const abort = new AbortController();
    const onAbort = () => abort.abort(request.signal.reason);
    request.signal.addEventListener('abort', onAbort, { once: true });
    if (request.signal.aborted) onAbort();
    const cleanup = () => request.signal.removeEventListener('abort', onAbort);
    try {
      // Send headers before waiting on downloads. Chromium otherwise keeps the
      // worker's fetch alive when the page aborts before the first byte arrives.
      let next = 0;
      const packed = new ReadableStream({
        async pull(controller) {
          try {
            controller.enqueue(await open(next++, abort.signal));
            if (next === parts) { cleanup(); controller.close(); }
          } catch (error) {
            cleanup();
            controller.error(error);
          }
        },
        cancel(reason) { cleanup(); abort.abort(reason); },
      });
      // Unity reads into one buffer of this size. Without it, Unity collects pieces and then copies them all.
      if (bytes) headers['Content-Length'] = bytes;
      let decoded;
      try { decoded = packed.pipeThrough(new DecompressionStream('gzip')); }
      catch (error) { report('decompress', singlePartDownload); abort.abort(); throw error; }
      return new Response(observeDecompression(decoded, failure => report(failure, singlePartDownload), reason => abort.abort(reason)), { headers });
    } catch (error) { cleanup(); throw error; }
  } catch (error) {
    report(error?.failure ?? 'unknown', { httpStatus: error?.httpStatus,
      retryCount: error?.retryCount, published: error?.published });
    return new Response(null, { status: error?.status ?? 404 });
  }
}

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith(prefix)) {
    event.respondWith(serve(event, url.pathname.slice(prefix.length)));
    return;
  }
  const file = shellFile(url, event.request);
  if (file) event.respondWith(serveShell(event.request, file));
});
