const prefix = new URL('runtime/', self.registration.scope).pathname;
const contentTypes = {
  js: 'application/javascript',
  wasm: 'application/wasm',
  json: 'application/json',
  png: 'image/png',
  jpg: 'image/jpeg',
  wav: 'audio/wav',
};

self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

// The page holds the release key and the list of files the packager split into parts.
async function releaseAccess(clientId, version) {
  const client = await self.clients.get(clientId);
  if (!client) return null;
  const channel = new MessageChannel();
  try {
    return await new Promise(resolve => {
      const timeout = setTimeout(() => resolve(null), 3000);
      channel.port1.onmessage = event => {
        clearTimeout(timeout);
        resolve(event.data);
      };
      client.postMessage({ releaseKey: version }, [channel.port2]);
    });
  } finally {
    channel.port1.close();
  }
}

// GitHub Pages occasionally answers 503 or drops a transfer. Any failed request stops the game from starting,
// so try each again for up to half a minute.
const retryDelays = [500, 1000, 2000, 4000, 8000, 15000];

async function download(url) {
  for (let attempt = 0; ; attempt++) {
    let status = 503;
    try {
      const response = await fetch(url);
      if (response.ok) return await response.arrayBuffer();
      status = response.status;
    } catch { } // A dropped connection.
    const temporary = status >= 500 || status === 429 || status === 408;
    if (!temporary || attempt === retryDelays.length) throw Object.assign(new Error('Download failed'), { status });
    await new Promise(resolve => setTimeout(resolve, retryDelays[attempt] * (.75 + Math.random() / 2)));
  }
}

async function serve(clientId, requestPath) {
  const match = /^([a-f0-9]{32})\/((?:Build|StreamingAssets)\/.+)$/.exec(requestPath);
  if (!match) return new Response(null, { status: 404 });
  const [, version, encodedPath] = match;
  const path = decodeURIComponent(encodedPath);
  const access = await releaseAccess(clientId, version);
  if (!access) return new Response(null, { status: 404 });

  const { parts = 1, bytes } = access.split[path] ?? {};
  async function open(part) {
    const asset = new URL('encrypted/' + encodedPath + '.enc' + (parts > 1 ? '.' + part : ''), self.registration.scope);
    asset.searchParams.set('v', version);
    const sealed = new Uint8Array(await download(asset));
    const name = parts > 1 ? `${path}#${part}/${parts}` : path;
    return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: sealed.subarray(0, 12), additionalData: new TextEncoder().encode(name) },
      access.key, sealed.subarray(12)));
  }

  // Hold one or two parts in memory, never the whole file.
  let next = 1;
  const first = await open(0);
  const packed = new ReadableStream({
    start(controller) {
      controller.enqueue(first);
      if (parts === 1) controller.close();
    },
    async pull(controller) {
      controller.enqueue(await open(next++));
      if (next === parts) controller.close();
    },
  });
  const headers = { 'Content-Type': contentTypes[path.split('.').at(-1)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' };
  // Unity reads into one buffer of this size. Without it, Unity collects pieces and then copies them all.
  if (bytes) headers['Content-Length'] = bytes;
  return new Response(packed.pipeThrough(new DecompressionStream('gzip')), { headers });
}

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (url.origin === self.location.origin && url.pathname.startsWith(prefix)) {
    event.respondWith(serve(event.clientId, url.pathname.slice(prefix.length))
      .catch(error => new Response(null, { status: error.status ?? 404 })));
  }
});
