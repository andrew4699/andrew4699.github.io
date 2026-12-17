// Match the 30 frame holds and atlas gutters used by the in-game yarn loader.
const yarnFrameMs = [
  400, 130, 130, 170, 130, 130, 130, 130,
  130, 130, 130, 130, 130, 170, 130, 400,
  130, 170, 130, 130, 130, 130, 130, 130,
  130, 130, 130, 170, 130, 130,
];

function showLoading(screen, assetRoot) {
  const splash = document.createElement('div');
  splash.id = 'soccer-loading';
  splash.setAttribute('role', 'status');
  const art = new Image();
  art.className = 'loading-art';
  art.alt = '';
  const status = document.createElement('div');
  status.className = 'loading-status';
  const label = document.createElement('span');
  label.textContent = 'LOADING';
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

  const mobile = document.documentElement.classList.contains('soccer-mobile');
  let portrait;
  function resize() {
    const vertical = !mobile && splash.clientWidth <= splash.clientHeight * 1.15;
    if (vertical !== portrait) {
      portrait = vertical;
      art.src = assetRoot + (portrait ? 'Build/Loading/PawSavePortrait.png' : 'Build/Loading/PawSave.png');
      // Keep the wordmark visible on tablets and wide phones. Match SoccerLoadingScreen.
      art.style.objectPosition = portrait ? '50% 38%' : '12% 44%';
    }
    const scale = Math.sqrt(splash.clientWidth / 1920 * (splash.clientHeight / 1280));
    splash.style.setProperty('--loading-pixel', `${scale}px`);
  }
  resize();
  const observer = new ResizeObserver(resize);
  observer.observe(splash);

  const duration = yarnFrameMs.reduce((total, hold) => total + hold, 0);
  let elapsed = 0;
  const frames = yarnFrameMs.map((hold, frame) => {
    const x = -(frame % 6 * 132 + 2) / 792 * 100;
    const y = -(Math.floor(frame / 6) * 132 + 2) / 660 * 100;
    const keyframe = { offset: elapsed / duration, transform: `translate(${x}%, ${y}%)`, easing: 'steps(1, end)' };
    elapsed += hold;
    return keyframe;
  });
  frames.push({ ...frames[0], offset: 1 });
  atlas.style.transform = frames[0].transform;

  const ready = Promise.allSettled([art.decode(), atlas.decode()]).then(() => {
    if (!splash.isConnected) return;
    // Transform animation can continue on the compositor during WebAssembly startup.
    atlas.animate(frames, { duration, iterations: Infinity });
    return new Promise(resolve => {
      const fallback = setTimeout(resolve, 100);
      requestAnimationFrame(() => {
        clearTimeout(fallback);
        setTimeout(resolve, 0);
      });
    });
  });
  function close() {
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

async function loadSoccer() {
  const url = new URL(location.href);
  const fragment = new URLSearchParams(url.hash.slice(1));
  const variant = url.searchParams.get('variant');
  const password = fragment.get('unlock') ?? url.searchParams.get('password') ?? (variant && passwordFromVariant(variant));
  if (!password) return;

  const response = await fetch('./release.json', { cache: 'no-store' });
  if (!response.ok) return;
  const { version, manifest } = await response.json();
  const text = new TextEncoder();
  const salt = Uint8Array.from(version.match(/../g), pair => parseInt(pair, 16));
  const material = await crypto.subtle.importKey('raw', text.encode(password), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 600000 }, material,
    { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  const sealed = Uint8Array.from(atob(manifest), char => char.charCodeAt(0));
  const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: sealed.subarray(0, 12), additionalData: text.encode('manifest') }, key, sealed.subarray(12));
  const release = JSON.parse(new TextDecoder().decode(decrypted));

  // Unity reads its backend options from the page URL. The release key stays in the fragment.
  url.searchParams.delete('password');
  url.searchParams.delete('variant');
  const backendOverride = url.searchParams.get('backend');
  const previousProductionBackend = 'https://implausible-olympia-electromyographic.ngrok-free.dev';
  const usesPreviousProductionBackend = backendOverride === previousProductionBackend
    || backendOverride === previousProductionBackend + '/';
  if (backendOverride === null || (release.backend === 'https://prod.misoarena.com/' && usesPreviousProductionBackend)) {
    url.searchParams.set('backend', release.backend);
  }
  url.hash = new URLSearchParams({ unlock: password }).toString();
  history.replaceState(null, '', url);

  navigator.serviceWorker.addEventListener('message', ({ data, ports }) => {
    if (data?.releaseKey === version && ports[0]) ports[0].postMessage(key);
  });
  const registration = await navigator.serviceWorker.register('./worker.js');
  // A returning player's previous worker may not read this package, so wait for any replacement.
  await registration.update();
  const latest = registration.installing ?? registration.waiting ?? registration.active;
  while (latest && latest.state !== 'activated' && latest.state !== 'redundant') {
    await new Promise(resolve => latest.addEventListener('statechange', resolve, { once: true }));
  }
  await navigator.serviceWorker.ready;
  if (!navigator.serviceWorker.controller) {
    await new Promise(resolve => navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true }));
  }

  document.title = 'Miso Ball';
  const screen = document.querySelector('#game');
  const assetRoot = './runtime/' + version + '/';
  const splash = showLoading(screen, assetRoot);
  const loader = document.createElement('script');
  loader.src = assetRoot + release.build['loader.js'];
  try {
    const loaded = new Promise((resolve, reject) => {
      loader.onload = resolve;
      loader.onerror = () => reject(new Error('The game loader could not be loaded.'));
      document.head.append(loader);
    });
    await Promise.all([loaded, splash.ready]);
    const canvas = document.createElement('canvas');
    canvas.id = 'unity-canvas';
    canvas.width = 960;
    canvas.height = 600;
    canvas.tabIndex = -1;
    screen.prepend(canvas);
    await createUnityInstance(canvas, {
      dataUrl: assetRoot + release.build.data,
      frameworkUrl: assetRoot + release.build['framework.js'],
      codeUrl: assetRoot + release.build.wasm,
      streamingAssetsUrl: assetRoot + 'StreamingAssets',
      companyName: 'GameLab',
      productName: 'Miso Ball',
      productVersion: '1.0',
    });
  } catch (error) {
    splash.close();
    screen.textContent = error.message || 'Miso Ball could not start.';
  }
}

// Invalid links keep the same 404 surface as the previous release.
loadSoccer().catch(() => {});
