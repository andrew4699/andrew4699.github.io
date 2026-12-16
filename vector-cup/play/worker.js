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

async function releaseKey(clientId, version) {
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

// The packager splits files too large for the Pages repository into numbered parts.
async function download(asset) {
  const whole = await fetch(asset);
  if (whole.status !== 404) return whole;
  const parts = [];
  for (;;) {
    const url = new URL(asset);
    url.pathname += '.' + parts.length;
    const part = await fetch(url);
    if (part.status === 404 && parts.length) return new Response(new Blob(parts));
    if (!part.ok) return part;
    parts.push(await part.blob());
  }
}

async function serve(clientId, requestPath) {
  const match = /^([a-f0-9]{32})\/((?:Build|StreamingAssets)\/.+)$/.exec(requestPath);
  if (!match) return new Response(null, { status: 404 });
  const [, version, encodedPath] = match;
  const path = decodeURIComponent(encodedPath);
  const key = await releaseKey(clientId, version);
  if (!key) return new Response(null, { status: 404 });

  const asset = new URL('encrypted/' + encodedPath + '.enc', self.registration.scope);
  asset.searchParams.set('v', version);
  const response = await download(asset);
  if (!response.ok) return new Response(null, { status: response.status });
  const sealed = new Uint8Array(await response.arrayBuffer());
  const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: sealed.subarray(0, 12), additionalData: new TextEncoder().encode(path) }, key, sealed.subarray(12));
  const body = new Blob([decrypted]).stream().pipeThrough(new DecompressionStream('gzip'));
  const contentType = contentTypes[path.split('.').at(-1)] ?? 'application/octet-stream';
  return new Response(body, { headers: { 'Content-Type': contentType, 'Cache-Control': 'no-store' } });
}

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (url.origin === self.location.origin && url.pathname.startsWith(prefix)) {
    event.respondWith(serve(event.clientId, url.pathname.slice(prefix.length))
      .catch(() => new Response(null, { status: 404 })));
  }
});
