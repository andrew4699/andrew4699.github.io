const prefix = new URL('runtime/', self.registration.scope).pathname;
// The packager stamps the exact worker source, independently of the page's release.
const workerStamp = '9bafdf9f5153245517b50a37dc5f89fc';
const isVersion = value => typeof value === 'string' && /^[a-f0-9]{32}(?![\s\S])/.test(value);
const workerVersion = isVersion(workerStamp) ? workerStamp : undefined;

function safeAssetPath(path) {
  return typeof path === 'string' && path.length <= 192 &&
    /^(?:Build|StreamingAssets)\/[A-Za-z0-9_. -]+(?:\/[A-Za-z0-9_. -]+)*(?![\s\S])/.test(path) &&
    !path.split('/').some(part => part === '.' || part === '..') ? path : undefined;
}

let publishedLookup, publishedLookupAt = 0;
function publishedVersion() {
  const now = Date.now();
  if (publishedLookup && now - publishedLookupAt < 5000) return publishedLookup;
  publishedLookupAt = now;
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
  ]).finally(() => clearTimeout(timer));
  return publishedLookup;
}

// Report only fixed technical fields. Never include exception text, full URLs or the key.
function assetReporter(event, releaseVersion, assetPath) {
  let pending;
  return (failure, { httpStatus, retryCount, part } = {}) => {
    if (pending || event.request.signal?.aborted) return pending;
    const occurredAt = Date.now();
    pending = (async () => {
      const client = await self.clients.get(event.clientId);
      if (!client) return;
      client.postMessage({ assetDiagnostic: {
        occurredAt, releaseVersion, publishedVersion: await publishedVersion(), workerVersion,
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
async function releaseAccess(clientId, version, assetPath) {
  const client = await self.clients.get(clientId);
  if (!client) throw assetError('client-unavailable');
  const channel = new MessageChannel();
  let timeout;
  try {
    return await new Promise((resolve, reject) => {
      timeout = setTimeout(() => reject(assetError('key-timeout')), 3000);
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

// GitHub Pages occasionally answers 503 or drops a transfer. Any failed request stops the game from starting,
// so try each again for up to half a minute.
const retryDelays = [500, 1000, 2000, 4000, 8000, 15000];

async function download(url, signal) {
  for (let attempt = 0; ; attempt++) {
    if (signal?.aborted) throw signal.reason;
    let status = 503, httpStatus = 0, failure = 'download-network';
    try {
      const response = await fetch(url, { signal });
      httpStatus = response.status;
      if (response.ok) return { bytes: await response.arrayBuffer(), httpStatus, retryCount: attempt };
      status = response.status;
      failure = 'download-http';
    } catch { } // A dropped connection, including a failure while reading a successful response.
    if (signal?.aborted) throw signal.reason;
    const temporary = status >= 500 || status === 429 || status === 408;
    if (!temporary || attempt === retryDelays.length) throw assetError(failure, { status, httpStatus, retryCount: attempt });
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
function observeDecompression(stream, report) {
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
      try { await reader.cancel(reason); } finally { reader.releaseLock(); }
    },
  }, { highWaterMark: 0 });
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
    const access = await releaseAccess(clientId, version, safeAssetPath(path));
    const { parts = 1, bytes, chunkBytes } = access.split[path] ?? {};
    const multipart = chunkBytes || parts > 1;
    let singlePartDownload;
    async function open(part, signal) {
      let httpStatus, retryCount;
      try {
        const asset = new URL('encrypted/' + encodedPath + '.enc' + (multipart ? '.' + part : ''), self.registration.scope);
        asset.searchParams.set('v', version);
        const downloaded = chunkBytes || multipart
          ? await download(asset, signal) : await takeStartupPrefetch(clientId, asset, signal);
        ({ httpStatus, retryCount } = downloaded);
        if (!multipart) singlePartDownload = { httpStatus, retryCount, part };
        const sealed = new Uint8Array(downloaded.bytes);
        const name = multipart ? `${path}#${part}/${parts}` : path;
        try {
          return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: sealed.subarray(0, 12), additionalData: new TextEncoder().encode(name) },
            access.key, sealed.subarray(12)));
        } catch { throw assetError('decrypt', { httpStatus, retryCount }); }
      } catch (error) {
        if (!signal?.aborted) report(error?.failure ?? 'unknown', { httpStatus: error?.httpStatus, retryCount: error?.retryCount, part });
        throw error;
      }
    }

    const headers = { 'Content-Type': contentTypes[path.split('.').at(-1)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' };
    if (chunkBytes) return await serveMedia(request, headers, bytes, chunkBytes, open, report);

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
    let decoded;
    try { decoded = packed.pipeThrough(new DecompressionStream('gzip')); }
    catch (error) { report('decompress', singlePartDownload); throw error; }
    return new Response(observeDecompression(decoded, failure => report(failure, singlePartDownload)), { headers });
  } catch (error) {
    report(error?.failure ?? 'unknown', { httpStatus: error?.httpStatus, retryCount: error?.retryCount });
    return new Response(null, { status: error?.status ?? 404 });
  }
}

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (url.origin === self.location.origin && url.pathname.startsWith(prefix)) {
    event.respondWith(serve(event, url.pathname.slice(prefix.length)));
  }
});
