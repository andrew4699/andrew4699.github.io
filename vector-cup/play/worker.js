const prefix = new URL('runtime/', self.registration.scope).pathname;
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

async function download(url, signal) {
  for (let attempt = 0; ; attempt++) {
    if (signal?.aborted) throw signal.reason;
    let status = 503;
    try {
      const response = await fetch(url, { signal });
      if (response.ok) return await response.arrayBuffer();
      status = response.status;
    } catch { } // A dropped connection.
    if (signal?.aborted) throw signal.reason;
    const temporary = status >= 500 || status === 429 || status === 408;
    if (!temporary || attempt === retryDelays.length) throw Object.assign(new Error('Download failed'), { status });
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

async function takeStartupPrefetch(clientId, asset, signal) {
  const key = prefetchKey(clientId, asset);
  const entry = startupPrefetch.get(key);
  if (!entry) return download(asset, signal);
  startupPrefetch.delete(key);
  clearTimeout(entry.expiry);
  const cancel = () => entry.abort.abort(signal.reason);
  if (signal?.aborted) cancel();
  else signal?.addEventListener('abort', cancel, { once: true });
  try {
    return await entry.task;
  } catch {
    return await download(asset, signal);
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
}

self.addEventListener('message', event => {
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

async function serveMedia(request, headers, bytes, chunkBytes, open) {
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
        if (!cancelled) controller.error(error);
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

async function serve(clientId, requestPath, request) {
  const match = /^([a-f0-9]{32})\/((?:Build|StreamingAssets)\/.+)$/.exec(requestPath);
  if (!match) return new Response(null, { status: 404 });
  const [, version, encodedPath] = match;
  const path = decodeURIComponent(encodedPath);
  const access = await releaseAccess(clientId, version);
  if (!access) return new Response(null, { status: 404 });

  const { parts = 1, bytes, chunkBytes } = access.split[path] ?? {};
  const multipart = chunkBytes || parts > 1;
  async function open(part, signal) {
    const asset = new URL('encrypted/' + encodedPath + '.enc' + (multipart ? '.' + part : ''), self.registration.scope);
    asset.searchParams.set('v', version);
    const sealed = new Uint8Array(await (chunkBytes || multipart
      ? download(asset, signal)
      : takeStartupPrefetch(clientId, asset, signal)));
    const name = multipart ? `${path}#${part}/${parts}` : path;
    return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: sealed.subarray(0, 12), additionalData: new TextEncoder().encode(name) },
      access.key, sealed.subarray(12)));
  }

  const headers = { 'Content-Type': contentTypes[path.split('.').at(-1)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' };
  if (chunkBytes) return serveMedia(request, headers, bytes, chunkBytes, open);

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
  // Unity reads into one buffer of this size. Without it, Unity collects pieces and then copies them all.
  if (bytes) headers['Content-Length'] = bytes;
  return new Response(packed.pipeThrough(new DecompressionStream('gzip')), { headers });
}

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (url.origin === self.location.origin && url.pathname.startsWith(prefix)) {
    event.respondWith(serve(event.clientId, url.pathname.slice(prefix.length), event.request)
      .catch(error => new Response(null, { status: error.status ?? 404 })));
  }
});
