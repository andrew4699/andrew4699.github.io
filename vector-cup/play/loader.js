async function loadSoccer() {
  const url = new URL(location.href);
  const fragment = new URLSearchParams(url.hash.slice(1));
  const password = fragment.get('unlock') ?? url.searchParams.get('password');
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
  screen.textContent = 'Loading Miso Ball…';
  const assetRoot = './runtime/' + version + '/';
  const loader = document.createElement('script');
  loader.src = assetRoot + release.build['loader.js'];
  try {
    await new Promise((resolve, reject) => {
      loader.onload = resolve;
      loader.onerror = () => reject(new Error('The game loader could not be loaded.'));
      document.head.append(loader);
    });
    const canvas = document.createElement('canvas');
    canvas.id = 'unity-canvas';
    canvas.width = 960;
    canvas.height = 600;
    canvas.tabIndex = -1;
    screen.replaceChildren(canvas);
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
    screen.textContent = error.message || 'Miso Ball could not start.';
  }
}

// Invalid links keep the same 404 surface as the previous release.
loadSoccer().catch(() => {});
