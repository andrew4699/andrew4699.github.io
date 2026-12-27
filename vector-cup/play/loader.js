// Match the 30 frame holds and atlas gutters used by the in-game yarn loader.
const yarnFrameMs = [
  400, 130, 130, 170, 130, 130, 130, 130,
  130, 130, 130, 130, 130, 170, 130, 400,
  130, 170, 130, 130, 130, 130, 130, 130,
  130, 130, 130, 170, 130, 130,
];
// On a long wait the yarn runs out, shot for shot as in SoccerLoadingScreen. After four rounds of play the ball
// unwinds, Miso looks at whoever is waiting, leaves, and comes back with another.
const yarnRounds = 4, yarnStepMs = 150, yarnAway = 160;
const yarnRunsOut = [
  { hold: 400, frame: 12 }, { hold: 500, frame: 30 }, { hold: 500, frame: 31 }, { hold: 1000, frame: 32 },
  { hold: 2200, frame: 33, label: 'OUT OF YARN' },
  { hold: 1200, frame: 34, from: 0, to: yarnAway, label: 'GETTING MORE' },
  { hold: 1000, frame: null, label: 'GETTING MORE' },
  { hold: 1200, frame: 24, from: yarnAway, to: 0, back: true }, { hold: 300, frame: 24, back: true },
];

// Keyframes for the atlas, for the box around it and for each label. Only transform and opacity change, so the
// compositor can keep Miso moving while WebAssembly has the main thread.
function yarnAnimation() {
  const shots = [];
  for (let round = 0; round < yarnRounds; round++) yarnFrameMs.forEach((hold, frame) => shots.push({ hold, frame }));
  for (const shot of yarnRunsOut) {
    const { hold, frame, from, to } = shot;
    if (from === undefined) {
      shots.push(shot);
      continue;
    }
    for (let at = 0, step = 0; at < hold; at += yarnStepMs, step++) {
      shots.push({
        ...shot, hold: yarnStepMs, frame: frame === 34 ? 34 + step % 2 : frame, hop: step % 2 ? -3 : 0,
        from: from + (to - from) * at / hold, to: from + (to - from) * (at + yarnStepMs) / hold,
      });
    }
  }
  const duration = shots.reduce((total, { hold }) => total + hold, 0);
  const atlas = [], box = [], labels = { 'LOADING': [], 'OUT OF YARN': [], 'GETTING MORE': [] };
  let elapsed = 0;
  for (const { hold, frame, from = 0, to = 0, hop = 0, back, label = 'LOADING' } of shots) {
    const start = elapsed / duration, end = Math.min(1, (elapsed += hold) / duration);
    const x = -((frame ?? 0) % 6 * 132 + 2) / 792 * 100, y = -(Math.floor((frame ?? 0) / 6) * 132 + 2) / 792 * 100;
    const place = shift => `translate(${shift}%, ${hop}%) scaleX(${back ? -1 : 1})`;
    const opacity = frame === null ? 0 : 1;
    atlas.push({ offset: start, transform: `translate(${x}%, ${y}%)`, easing: 'steps(1, end)' });
    box.push({ offset: start, transform: place(from), opacity }, { offset: end, transform: place(to), opacity });
    for (const [text, keyframes] of Object.entries(labels)) {
      keyframes.push({ offset: start, opacity: text === label ? 1 : 0, easing: 'steps(1, end)' });
    }
  }
  atlas.push({ ...atlas[0], offset: 1 });
  for (const keyframes of Object.values(labels)) keyframes.push({ ...keyframes[0], offset: 1 });
  return { duration, atlas, box, labels };
}

function showLoading(screen, assetRoot, onClose) {
  const splash = document.createElement('div');
  splash.id = 'soccer-loading';
  splash.setAttribute('role', 'status');
  const art = new Image();
  art.className = 'loading-art';
  art.alt = '';
  art.src = assetRoot + 'Build/Loading/PawSave.png';
  const status = document.createElement('div');
  status.className = 'loading-status';
  const { duration, atlas: frames, box, labels } = yarnAnimation();
  const label = document.createElement('div');
  label.className = 'loading-label';
  const lines = Object.entries(labels).map(([text, keyframes]) => {
    const line = document.createElement('span');
    line.textContent = text;
    line.style.opacity = keyframes[0].opacity;
    // A screen reader only needs to hear that the game is loading.
    if (text !== 'LOADING') line.setAttribute('aria-hidden', 'true');
    label.append(line);
    return { line, keyframes };
  });
  const yarn = document.createElement('div');
  yarn.className = 'loading-yarn';
  const atlas = new Image();
  atlas.alt = '';
  atlas.src = assetRoot + 'Build/Loading/MisoYarnLoader.png';
  yarn.append(atlas);
  const progress = document.createElement('span');
  progress.className = 'loading-progress';
  progress.setAttribute('aria-hidden', 'true');
  label.append(progress);
  status.append(label, yarn);
  splash.append(art, status);
  screen.replaceChildren(splash);
  window.installMobileViewport?.();

  function resize() {
    // Match SoccerLoadingScreen. Narrow windows show the full landscape illustration.
    const narrow = splash.clientWidth <= splash.clientHeight * 1.15;
    art.style.objectFit = narrow ? 'contain' : 'cover';
    art.style.objectPosition = narrow ? '50% 50%' : '12% 44%';
    const scale = Math.sqrt(splash.clientWidth / 1920 * (splash.clientHeight / 1280));
    splash.style.setProperty('--loading-pixel', `${scale}px`);
  }
  resize();
  const observer = new ResizeObserver(resize);
  observer.observe(splash);

  atlas.style.transform = frames[0].transform;

  const ready = Promise.allSettled([art.decode(), atlas.decode()]).then(() => {
    if (!splash.isConnected) return;
    // Transform animation can continue on the compositor during WebAssembly startup.
    const timing = { duration, iterations: Infinity };
    atlas.animate(frames, timing);
    yarn.animate(box, timing);
    for (const { line, keyframes } of lines) line.animate(keyframes, timing);
    return new Promise(resolve => {
      const fallback = setTimeout(resolve, 100);
      requestAnimationFrame(() => {
        clearTimeout(fallback);
        setTimeout(resolve, 0);
      });
    });
  });
  function close() {
    try { onClose?.(); } catch { /* Optional shader cleanup must not delay the handoff. */ }
    observer.disconnect();
    splash.remove();
    delete window.soccerLoadingPresented;
  }
  window.soccerLoadingPresented = close;
  // Unity has no figure of its own until a whole file is unpacked, so count what the service worker received.
  function received(bytes, total) {
    if (total) progress.textContent = `${Math.min(99, Math.floor(bytes / total * 100))}% loaded`;
  }
  return { ready, close, received };
}

// A variant is the base64 of the password with every letter moved one place forward (a to b, Z to A).
// Digits and symbols stay as they are. A "+" that a link turned into a space, URL-safe characters and missing padding are accepted.
function passwordFromVariant(variant) {
  const base64 = variant.replaceAll(' ', '+').replaceAll('-', '+').replaceAll('_', '/');
  const shifted = new TextDecoder().decode(Uint8Array.from(atob(base64), char => char.charCodeAt(0)));
  return shifted.replace(/[a-z]/gi, letter => {
    const base = letter <= 'Z' ? 65 : 97;
    return String.fromCharCode((letter.charCodeAt(0) - base + 25) % 26 + base);
  });
}

// GitHub Pages occasionally answers 503. The service worker retries the game files the same way.
async function retry(operation) {
  for (let delay = 500; ; delay *= 2) {
    try {
      return await operation();
    } catch (error) {
      if (delay > 8000) throw error;
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }
}

// The game replaces these with the player's language as soon as it knows it.
let updateTexts = { title: 'A new version is available', detail: 'Reload the game to get the latest version.', button: 'Reload game' };

function reloadButton() {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = 'Reload game';
  button.addEventListener('click', () => location.reload());
  return button;
}

function showRecovery(outdated = false, startup = true, stopped = null) {
  const existing = document.getElementById('release-recovery');
  if (existing && !startup) return;
  existing?.remove();
  document.title = 'Miso Ball';
  const panel = document.createElement(startup ? 'section' : 'aside');
  panel.id = 'release-recovery';
  panel.className = startup ? 'release-recovery' : 'release-recovery release-update';
  panel.setAttribute('role', startup ? 'alert' : 'status');
  const title = document.createElement('h2');
  title.textContent = outdated ? updateTexts.title : stopped ? 'Miso Ball stopped' : 'Miso Ball could not load';
  const detail = document.createElement('p');
  detail.textContent = outdated ? updateTexts.detail : stopped ?? 'Check your connection and reload the game.';
  const button = reloadButton();
  if (outdated) button.textContent = updateTexts.button;
  panel.append(title, detail, button);
  if (startup) document.querySelector('#game').replaceChildren(panel);
  else document.body.append(panel);
}

async function within(promise, ms, message) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    })]);
  } finally { clearTimeout(timer); }
}

const offlineScope = new URL('./', location.href);
const offlineCachePrefix = `MisoOffline:${offlineScope.pathname}:`;
const offlineIndex = offlineCachePrefix + 'index';
const offlineMarker = new URL('offline-install', offlineScope).href;
const releaseUrl = new URL('release.json', offlineScope).href;
const offlineShell = [
  'index.html', 'mobile.js', 'diagnostics.js', 'shader-warmup.js', 'loader.js',
  'manifest.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png',
  'install-guide/safari-share.webp', 'install-guide/safari-home.webp', 'install-guide/confirm.webp',
  'install-guide/chrome-share.webp', 'install-guide/chrome-home.webp',
];

async function installedRelease() {
  try {
    const marker = await caches.match(offlineMarker, { cacheName: offlineIndex });
    if (!marker) return;
    const { version } = await marker.json();
    if (!/^[a-f0-9]{32}$/.test(version)) return;
    const cached = await caches.match(releaseUrl, { cacheName: offlineCachePrefix + version });
    if (!cached) return;
    const descriptor = await cached.json();
    if (descriptor.version === version) return descriptor;
  } catch { /* Storage can be unavailable or cleared by the phone. */ }
}

async function fetchRelease(cache = 'no-store') {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 10000);
  try {
    const response = await fetch(releaseUrl, { cache, signal: abort.signal });
    if (!response.ok) throw new Error('The release could not be downloaded.');
    return await response.json();
  } finally { clearTimeout(timer); }
}

// Tells the game whether a newer release has been published since this page was opened. The server only refuses pages
// with another match protocol, and an old page cannot load anything it has not loaded yet: a match would never start.
function watchRelease(version, offline) {
  let checking = false, newer = false, checkedAt = -Infinity, shown = false;
  return {
    get checking() { return checking; },
    get newer() { return newer; },
    found() { newer = true; },
    // Not knowing never keeps anyone from playing, so a failed check changes nothing.
    check(maxAge) {
      if (offline || checking || newer || performance.now() - checkedAt < maxAge) return;
      checking = true;
      // An unchanged file costs no download: the browser asks whether its copy is still the newest.
      fetchRelease('no-cache').then(published => {
        if (/^[a-f0-9]{32}$/.test(published?.version) && published.version !== version) newer = true;
      }).catch(() => {}).finally(() => { checking = false; checkedAt = performance.now(); });
    },
    speak(title, detail, button) {
      updateTexts = { title, detail, button };
      const panel = document.querySelector('#release-recovery.release-update');
      if (!panel) return;
      panel.querySelector('h2').textContent = title;
      panel.querySelector('p').textContent = detail;
      panel.querySelector('button').textContent = button;
    },
    // Only takes away what it showed itself. A box about a file that failed to load stays.
    show(on) {
      if (on === shown) return;
      shown = on;
      if (!on) document.querySelector('#release-recovery[data-lobby]')?.remove();
      else if (!document.getElementById('release-recovery')) {
        showRecovery(true, false);
        document.getElementById('release-recovery').dataset.lobby = '';
      }
    },
  };
}

async function readRelease() {
  return retry(async () => {
    if (!navigator.onLine) {
      const saved = await installedRelease();
      if (saved) return { ...saved, offline: true };
    }
    try { return await fetchRelease(); }
    catch (error) {
      const saved = await installedRelease();
      if (saved) return { ...saved, offline: true };
      throw error;
    }
  });
}

// Save the authenticated ciphertext parts, rather than Unity's decoded runtime
// responses. A version becomes launchable only after its entire install is ready.
async function downloadOfflineRelease(descriptor, release, key, progress) {
  const { version, manifest } = descriptor;
  async function checkPublished() {
    const published = await fetchRelease();
    if (published.version !== version || published.manifest !== manifest) {
      throw new Error('The release changed during offline installation.');
    }
  }
  await checkPublished();
  const cache = await caches.open(offlineCachePrefix + version);
  const parts = release.offlineAssets.flatMap(path => {
    const info = release.split[path];
    const count = info?.parts ?? 1;
    const multipart = count > 1 || info?.chunkBytes;
    return Array.from({ length: count }, (_, part) => ({
      path, suffix: multipart ? '.' + part : '', name: multipart ? `${path}#${part}/${count}` : path,
    }));
  });
  let complete = 0;
  const total = parts.length + offlineShell.length + 1;
  function advance() { progress(Math.floor(++complete * 100 / total)); }

  for (const { path, suffix, name } of parts) {
    const asset = new URL('encrypted/' + path.split('/').map(encodeURIComponent).join('/') + '.enc' + suffix, offlineScope);
    asset.searchParams.set('v', version);
    const previous = await cache.match(asset);
    if (previous) {
      previous.body?.cancel().catch(() => {});
    } else {
      const sealed = await retry(async () => {
        const abort = new AbortController();
        const timer = setTimeout(() => abort.abort(), 120000);
        try {
          const response = await fetch(asset, { cache: 'no-store', signal: abort.signal });
          if (!response.ok) throw new Error('An offline asset could not be downloaded.');
          return new Uint8Array(await response.arrayBuffer());
        } finally { clearTimeout(timer); }
      });
      // Verify each part before storing it. A deployment can replace a file at
      // its public URL even while an older version is still running.
      await crypto.subtle.decrypt({ name: 'AES-GCM', iv: sealed.subarray(0, 12),
        additionalData: new TextEncoder().encode(name) }, key, sealed.subarray(12));
      await cache.put(asset, new Response(sealed));
    }
    advance();
  }
  // Fetch fresh app-shell files, including on a resumed install, and check that
  // the release did not change while fetching them.
  for (const path of offlineShell) {
    const url = new URL(path, offlineScope);
    const response = await fetch(url, { cache: 'no-store' });
    if (!response.ok) throw new Error('An offline app file could not be downloaded.');
    await cache.put(url, response);
    advance();
  }
  await checkPublished();
  await cache.put(releaseUrl, new Response(JSON.stringify({ version, manifest }), {
    headers: { 'Content-Type': 'application/json' },
  }));
  const index = await caches.open(offlineIndex);
  await index.put(offlineMarker, new Response(JSON.stringify({ version })));
  advance();
  // An unsuccessful update never reaches this point, so the previous complete
  // version remains available for an offline launch.
  // Without cross-tab locking, another tab could be installing a different
  // version into one of these caches. Preserve its work in that case.
  if (navigator.locks) {
    try {
      const previous = (await caches.keys()).filter(name => name.startsWith(offlineCachePrefix) &&
        /^[a-f0-9]{32}$/.test(name.slice(offlineCachePrefix.length)) && name !== offlineCachePrefix + version);
      await Promise.allSettled(previous.map(name => caches.delete(name)));
    } catch { /* The complete install is usable even if cleanup fails. */ }
  }
}

async function configureOfflineInstall(descriptor, release, key, offlineLaunch) {
  if (!window.caches || !Array.isArray(release.offlineAssets) || !release.offlineAssets.length) return;
  const saved = await installedRelease();
  let status = saved?.version === descriptor.version ? 1 : 0;
  let downloading = false;
  window.soccerOfflineStatus = () => status;
  window.soccerOfflineDownload = async () => {
    if (downloading || status === 1 || offlineLaunch) return;
    downloading = true;
    status = 100;
    try {
      try { await navigator.storage?.persist?.(); } catch { /* Best-effort storage is still usable. */ }
      const install = async () => {
        if ((await installedRelease())?.version === descriptor.version) return;
        await downloadOfflineRelease(descriptor, release, key, percent => { status = 100 + percent; });
      };
      // Serialize installs from multiple open tabs when the browser supports Web Locks.
      if (navigator.locks) await navigator.locks.request(offlineIndex, install);
      else await install();
      status = 1;
    } catch (error) {
      console.warn('Offline download failed:', error?.message);
      status = 2;
    } finally { downloading = false; }
  };
  // Only users who explicitly installed offline files get subsequent automatic updates.
  return !offlineLaunch && saved && saved.version !== descriptor.version ? window.soccerOfflineDownload : undefined;
}

function waitFor(target, event, ready) {
  if (ready()) return Promise.resolve();
  let check;
  return within(new Promise(resolve => {
    check = () => { if (ready()) resolve(); };
    target.addEventListener(event, check);
  }), 12000, 'The game worker did not start.').finally(() => target.removeEventListener(event, check));
}

async function activeWorker(offlineLaunch) {
  const workers = navigator.serviceWorker;
  let registration = await within(workers.getRegistration(), 12000, 'The game worker could not be found.');
  if (!registration || registration.scope !== new URL('./', location.href).href) {
    registration = await retry(() => within(workers.register('./worker.js'), 12000, 'The game worker could not be installed.'));
  }
  // A worker already installed by a previous visit can still be used when the
  // update request fails. Its release-key acknowledgement verifies the protocol.
  try { if (!offlineLaunch) await within(registration.update(), 12000, 'The game worker could not be updated.'); }
  catch (error) { if (!registration.active && !registration.installing && !registration.waiting) throw error; }
  const latest = registration.installing ?? registration.waiting;
  if (latest) {
    try { await waitFor(latest, 'statechange', () => latest.state === 'activated' || latest.state === 'redundant'); }
    catch (error) { if (!workers.controller) throw error; }
  }
  await waitFor(workers, 'controllerchange', () => Boolean(workers.controller));
  return workers.controller;
}

async function seedRelease(worker, access) {
  const channel = new MessageChannel();
  try {
    await within(new Promise((resolve, reject) => {
      channel.port1.onmessage = event => {
        if (event.data?.ready === true) resolve();
        else reject(new Error('The game worker could not read the release.'));
      };
      channel.port1.onmessageerror = () => reject(new Error('The game worker could not read the release.'));
      worker.postMessage({ releaseAccess: access }, [channel.port2]);
    }), 12000, 'The game worker did not accept the release.');
  } finally { channel.port1.close(); }
}

async function loadSoccer() {
  const url = new URL(location.href);
  const fragment = new URLSearchParams(url.hash.slice(1));
  const variant = url.searchParams.get('variant');
  let password;
  try { password = fragment.get('unlock') ?? url.searchParams.get('password') ?? (variant && passwordFromVariant(variant)); }
  catch { return; }
  if (!password) return;

  const { version, manifest, offline: offlineLaunch = false } = await readRelease();
  const text = new TextEncoder();
  let keyBytes, key, release;
  try {
    const salt = Uint8Array.from(version.match(/../g), pair => parseInt(pair, 16));
    const material = await crypto.subtle.importKey('raw', text.encode(password), 'PBKDF2', false, ['deriveBits']);
    keyBytes = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 600000 }, material, 256);
    key = await crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['decrypt']);
    const sealed = Uint8Array.from(atob(manifest), char => char.charCodeAt(0));
    const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: sealed.subarray(0, 12), additionalData: text.encode('manifest') }, key, sealed.subarray(12));
    release = JSON.parse(new TextDecoder().decode(decrypted));
  } catch { return; }
  // The manifest is authenticated; invalid links and failed unlocks never start reporting.
  const diagnostics = window.soccerDiagnostics;
  const access = { version, keyBytes, split: release.split };
  let outdated = false, startupFailed = false;
  const updates = window.soccerRelease = watchRelease(version, offlineLaunch);
  window.soccerShowRecovery = () => {
    startupFailed = true;
    window.soccerLoadingPresented?.();
    showRecovery(outdated);
  };

  // The release key stays in the fragment. Unity reads the release backend from the page rather than
  // the address, so an address never pins a stale server. `?backend=` remains a manual override.
  url.searchParams.delete('password');
  url.searchParams.delete('variant');
  const backendOverride = url.searchParams.get('backend');
  const previousProductionBackend = 'https://implausible-olympia-electromyographic.ngrok-free.dev';
  const usesPreviousProductionBackend = backendOverride === previousProductionBackend
    || backendOverride === previousProductionBackend + '/';
  // Older releases wrote the backend into every address and shared it in invite links, so drop those copies too.
  if (backendOverride === release.backend || backendOverride === release.backend.replace(/\/$/, '')
    || (release.backend === 'https://prod.misoarena.com/' && usesPreviousProductionBackend)) {
    url.searchParams.delete('backend');
  }
  window.soccerReleaseBackend = release.backend;
  window.soccerReleaseCommit = release.commitSha;
  window.soccerOfflineLaunch = offlineLaunch;
  url.hash = new URLSearchParams({ unlock: password }).toString();
  history.replaceState(null, '', url);
  try { diagnostics?.start(url.searchParams.get('backend') ?? release.backend, release.commitSha ?? version, version); }
  catch { /* Diagnostics must not block the game. */ }

  let splash;
  const engineBytes = new Map();
  diagnostics?.stage('service-worker');
  navigator.serviceWorker.addEventListener('message', ({ data, ports }) => {
    try {
      diagnostics?.workerVersion(data?.workerVersion ?? data?.diagnosticWorkerVersion);
      if (data?.assetDiagnostic) diagnostics?.assetFailure(data.assetDiagnostic);
    } catch { /* Diagnostics must not interrupt a key exchange. */ }
    if (data?.downloadProgress) {
      engineBytes.set(data.downloadProgress.path, data.downloadProgress.received);
      splash?.received([...engineBytes.values()].reduce((sum, bytes) => sum + bytes, 0), release.engineBytes);
      return;
    }
    const published = data?.assetDiagnostic?.publishedVersion;
    if (data?.assetDiagnostic?.releaseVersion === version && published && published !== version) {
      outdated = true;
      updates.found();
      // A match goes on without its next song, so nothing covers it. The lobby shows the box by itself.
      if (startupFailed || !data.assetDiagnostic.assetPath?.startsWith('StreamingAssets/Soccer/music/')) showRecovery(true, startupFailed);
    }
    if (data?.releaseKey === version && ports[0]) {
      // Safari cannot clone a CryptoKey from a page to its service worker.
      // Byte buffers clone normally; the worker imports its own non-extractable key.
      try { ports[0].postMessage(access); }
      catch (error) {
        try { diagnostics?.assetFailure({ failure: 'key-transfer', assetPath: data.assetPath,
          releaseVersion: version, workerVersion: data.workerVersion, sourceFile: 'loader.js' }, error); } catch {}
        throw error;
      }
    } else if (data?.releaseKey && ports[0]) {
      try { diagnostics?.assetFailure({ failure: 'release-mismatch', assetPath: data.assetPath,
        releaseVersion: data.releaseKey, workerVersion: data.workerVersion, sourceFile: 'loader.js' }); } catch {}
      try { ports[0].postMessage(null); } catch {}
    }
  });
  const worker = await activeWorker(offlineLaunch);
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    const controller = navigator.serviceWorker.controller;
    if (controller) seedRelease(controller, access).catch(() => {});
  });
  await seedRelease(worker, access);
  try { worker.postMessage({ diagnosticWorkerVersion: true }); }
  catch { /* Older workers identify themselves during the key exchange when supported. */ }
  const updateOffline = await configureOfflineInstall({ version, manifest }, release, key, offlineLaunch);

  caches.delete('UnityCache_GameLab_Miso Ball').catch(() => {});
  document.title = 'Miso Ball';
  const screen = document.querySelector('#game');
  const assetRoot = './runtime/' + version + '/';
  // The encrypted manifest lists only universally needed, small core packs.
  // The service worker fetches their ciphertext while Unity downloads its engine.
  if (!offlineLaunch && release.startupPrefetch?.length) {
    try {
      navigator.serviceWorker.controller.postMessage({ startupPrefetch: {
        version, paths: release.startupPrefetch
      } });
    } catch { /* Unity will request the assets normally. */ }
  }
  let shaderWarmup;
  splash = showLoading(screen, assetRoot, () => shaderWarmup?.finish());
  function createCanvas() {
    const canvas = document.createElement('canvas');
    canvas.id = 'unity-canvas';
    canvas.width = 960;
    canvas.height = 600;
    canvas.tabIndex = -1;
    canvas.addEventListener('webglcontextlost', () => {
      try { shaderWarmup?.cancel(); } catch { }
      diagnostics?.failUnity('webgl-context-lost', new Error('WebGL context lost'));
    });
    screen.prepend(canvas);
    return canvas;
  }
  diagnostics?.stage('runtime-download');
  let stopCanvasWatch, canvas;
  if (release.shaderRecipe) {
    try {
      shaderWarmup = beginStartupShaderWarmup(assetRoot + release.shaderRecipe);
      if (shaderWarmup) {
        canvas = createCanvas();
        shaderWarmup.attach(canvas);
      }
    } catch { try { shaderWarmup?.cancel(); } catch { } }
  }
  const loader = document.createElement('script');
  loader.src = assetRoot + release.build['loader.js'];
  try {
    const loaded = new Promise((resolve, reject) => {
      loader.onload = resolve;
      loader.onerror = () => reject(new Error('The game loader could not be loaded.'));
      document.head.append(loader);
    });
    await Promise.all([loaded, splash.ready]);
    canvas ??= createCanvas();
    let engineStopped = false;
    const config = {
      dataUrl: assetRoot + release.build.data,
      frameworkUrl: assetRoot + release.build['framework.js'],
      codeUrl: assetRoot + release.build.wasm,
      streamingAssetsUrl: assetRoot + 'StreamingAssets',
      companyName: 'GameLab',
      productName: 'Miso Ball',
      productVersion: '1.0',
      // Unity's own cache can't revalidate these files, so it stored a full copy of every release without reusing it.
      cacheControl: () => 'no-store',
      // An engine that has stopped cannot say so itself. Unity would show a stack trace in a browser alert and leave
      // the last picture on the screen, often the loading page of a phone that ran out of memory.
      errorHandler: message => {
        if (!/\babort(ed)?\(|\bOOM\b|out of memory|memory access out of bounds|unreachable/i.test(message)) return false;
        if (engineStopped) return true;
        engineStopped = true;
        try { shaderWarmup?.cancel(); } catch { }
        stopCanvasWatch?.();
        splash.close();
        showRecovery(false, true, /\bOOM\b|out of memory/i.test(message)
          ? 'This device ran out of memory. Close other tabs and apps, then reload the game.' : 'Reload the game to try again.');
        return true;
      },
    };
    stopCanvasWatch = configureSoccerCanvas(canvas, config);
    let wasmStarted = false;
    await createUnityInstance(canvas, config, progress => {
      // Unity's loader reserves the final 10% of progress for runtime initialization.
      if (!wasmStarted && progress >= 0.9) {
        wasmStarted = true;
        diagnostics?.stage('wasm-initialization');
      }
    });
    diagnostics?.stage('game-assets');
    if (updateOffline) setTimeout(updateOffline, 5000);
  } catch (error) {
    diagnostics?.failUnity(undefined, error);
    try { shaderWarmup?.cancel(); } catch { }
    stopCanvasWatch?.();
    splash.close();
    window.soccerShowRecovery();
  }
}

// A browser announces a controller once, at its first button press. Unity only starts listening late in the
// load, so a press on the loading screen left the controller dead until the page was reloaded.
function keepEarlyGamepads() {
  const early = new Set(), listen = window.addEventListener.bind(window);
  listen('gamepadconnected', event => early.add(event.gamepad.index));
  listen('gamepaddisconnected', event => early.delete(event.gamepad.index));
  window.addEventListener = (type, listener, options) => {
    listen(type, listener, options);
    if (type !== 'gamepadconnected') return;
    const missed = [...early];
    setTimeout(() => {
      for (const index of missed) {
        const gamepad = navigator.getGamepads?.()[index];
        if (gamepad) listener.call(window, Object.defineProperty(new Event(type), 'gamepad', { value: gamepad }));
      }
    });
  };
}
keepEarlyGamepads();

// Invalid links keep the same 404 surface as the previous release.
loadSoccer().catch(error => {
  window.soccerDiagnostics?.failUnity(undefined, error);
  if (window.soccerShowRecovery) window.soccerShowRecovery();
  else showRecovery();
}).finally(() => {
  const opening = document.getElementById('opening');
  if (!opening) return;
  opening.outerHTML = '<div><h1>404</h1><p>Page not found</p></div>';
  document.title = '404 · Page not found';
});
