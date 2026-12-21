// Match the 30 frame holds and atlas gutters used by the in-game yarn loader.
const yarnFrameMs = [
  400, 130, 130, 170, 130, 130, 130, 130,
  130, 130, 130, 130, 130, 170, 130, 400,
  130, 170, 130, 130, 130, 130, 130, 130,
  130, 130, 130, 170, 130, 130,
];
// On a long wait the yarn runs out, shot for shot as in SoccerLoadingScreen. After two rounds of play the ball
// unwinds, Miso looks at whoever is waiting, leaves, and comes back with another.
const yarnRounds = 2, yarnStepMs = 150, yarnAway = 160;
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
  return { ready, close };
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

function reloadButton() {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = 'Reload game';
  button.addEventListener('click', () => location.reload());
  return button;
}

function showRecovery(outdated = false, startup = true) {
  const existing = document.getElementById('release-recovery');
  if (existing && !startup) return;
  existing?.remove();
  document.title = 'Miso Ball';
  const panel = document.createElement(startup ? 'section' : 'aside');
  panel.id = 'release-recovery';
  panel.className = startup ? 'release-recovery' : 'release-recovery release-update';
  panel.setAttribute('role', startup ? 'alert' : 'status');
  const title = document.createElement('h2');
  title.textContent = outdated ? 'A new version is available' : 'Miso Ball could not load';
  const detail = document.createElement('p');
  detail.textContent = outdated ? 'Reload the game to get the latest version.' : 'Check your connection and reload the game.';
  panel.append(title, detail, reloadButton());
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

async function readRelease() {
  return retry(async () => {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 10000);
    try {
      const response = await fetch('./release.json', { cache: 'no-store', signal: abort.signal });
      if (!response.ok) throw new Error('The release could not be downloaded.');
      return await response.json();
    } finally { clearTimeout(timer); }
  });
}

function waitFor(target, event, ready) {
  if (ready()) return Promise.resolve();
  let check;
  return within(new Promise(resolve => {
    check = () => { if (ready()) resolve(); };
    target.addEventListener(event, check);
  }), 12000, 'The game worker did not start.').finally(() => target.removeEventListener(event, check));
}

async function activeWorker() {
  const workers = navigator.serviceWorker;
  let registration = await within(workers.getRegistration(), 12000, 'The game worker could not be found.');
  if (!registration || registration.scope !== new URL('./', location.href).href) {
    registration = await retry(() => within(workers.register('./worker.js'), 12000, 'The game worker could not be installed.'));
  }
  // A worker already installed by a previous visit can still be used when the
  // update request fails. Its release-key acknowledgement verifies the protocol.
  try { await within(registration.update(), 12000, 'The game worker could not be updated.'); }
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

  const { version, manifest } = await readRelease();
  const text = new TextEncoder();
  let keyBytes, release;
  try {
    const salt = Uint8Array.from(version.match(/../g), pair => parseInt(pair, 16));
    const material = await crypto.subtle.importKey('raw', text.encode(password), 'PBKDF2', false, ['deriveBits']);
    keyBytes = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 600000 }, material, 256);
    const key = await crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['decrypt']);
    const sealed = Uint8Array.from(atob(manifest), char => char.charCodeAt(0));
    const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: sealed.subarray(0, 12), additionalData: text.encode('manifest') }, key, sealed.subarray(12));
    release = JSON.parse(new TextDecoder().decode(decrypted));
  } catch { return; }
  // The manifest is authenticated; invalid links and failed unlocks never start reporting.
  const diagnostics = window.soccerDiagnostics;
  const access = { version, keyBytes, split: release.split };
  let outdated = false, startupFailed = false;
  window.soccerShowRecovery = () => {
    startupFailed = true;
    window.soccerLoadingPresented?.();
    showRecovery(outdated);
  };

  // The release key stays in the fragment. Unity reads the release backend from the page rather than
  // the address, so links stay short and never pin a stale server. `?backend=` remains a manual override.
  url.searchParams.delete('password');
  url.searchParams.delete('variant');
  const backendOverride = url.searchParams.get('backend');
  const previousProductionBackend = 'https://implausible-olympia-electromyographic.ngrok-free.dev';
  const usesPreviousProductionBackend = backendOverride === previousProductionBackend
    || backendOverride === previousProductionBackend + '/';
  // Older releases wrote the backend into every address and invite, so drop those copies too.
  if (backendOverride === release.backend || backendOverride === release.backend.replace(/\/$/, '')
    || (release.backend === 'https://prod.misoarena.com/' && usesPreviousProductionBackend)) {
    url.searchParams.delete('backend');
  }
  window.soccerReleaseBackend = release.backend;
  window.soccerReleaseCommit = release.commitSha;
  url.hash = new URLSearchParams({ unlock: password }).toString();
  history.replaceState(null, '', url);
  try { diagnostics?.start(url.searchParams.get('backend') ?? release.backend, release.commitSha ?? version, version); }
  catch { /* Diagnostics must not block the game. */ }

  diagnostics?.stage('service-worker');
  navigator.serviceWorker.addEventListener('message', ({ data, ports }) => {
    try {
      diagnostics?.workerVersion(data?.workerVersion ?? data?.diagnosticWorkerVersion);
      if (data?.assetDiagnostic) diagnostics?.assetFailure(data.assetDiagnostic);
    } catch { /* Diagnostics must not interrupt a key exchange. */ }
    const published = data?.assetDiagnostic?.publishedVersion;
    if (data?.assetDiagnostic?.releaseVersion === version && published && published !== version) {
      outdated = true;
      showRecovery(true, startupFailed);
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
  const worker = await activeWorker();
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    const controller = navigator.serviceWorker.controller;
    if (controller) seedRelease(controller, access).catch(() => {});
  });
  await seedRelease(worker, access);
  try { worker.postMessage({ diagnosticWorkerVersion: true }); }
  catch { /* Older workers identify themselves during the key exchange when supported. */ }

  caches.delete('UnityCache_GameLab_Miso Ball').catch(() => {});
  document.title = 'Miso Ball';
  const screen = document.querySelector('#game');
  const assetRoot = './runtime/' + version + '/';
  // The encrypted manifest lists only universally needed, small core packs.
  // The service worker fetches their ciphertext while Unity downloads its engine.
  if (release.startupPrefetch?.length) {
    try {
      navigator.serviceWorker.controller.postMessage({ startupPrefetch: {
        version, paths: release.startupPrefetch
      } });
    } catch { /* Unity will request the assets normally. */ }
  }
  let shaderWarmup;
  const splash = showLoading(screen, assetRoot, () => shaderWarmup?.finish());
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
  } catch (error) {
    diagnostics?.failUnity(undefined, error);
    try { shaderWarmup?.cancel(); } catch { }
    stopCanvasWatch?.();
    splash.close();
    window.soccerShowRecovery();
  }
}

// Invalid links keep the same 404 surface as the previous release.
loadSoccer().catch(error => {
  window.soccerDiagnostics?.failUnity(undefined, error);
  if (window.soccerShowRecovery) window.soccerShowRecovery();
  else showRecovery();
});
