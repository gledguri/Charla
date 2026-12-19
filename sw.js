/* Charla service worker: makes the site work without internet.

   - The page, the dictionary, the verb tables and every transcript are saved on
     first visit (SHELL cache) and refreshed from the network whenever online.
   - Videos and audio are only saved when you press Download (MEDIA cache, filled
     by js/app.js). They are served from here with Range support, so you can
     seek in a downloaded video while offline.
*/
const SHELL = "charla-shell-v1";
const MEDIA = "charla-media";
const NETWORK_TIMEOUT = 4000;

const CORE = [
  "./",
  "index.html",
  "css/app.css",
  "js/app.js",
  "manifest.webmanifest",
  "icons/icon.svg",
  "icons/icon-180.png",
  "icons/icon-192.png",
  "data/conversations.json",
  "data/lexicon.json",
  "data/verbs.json",
];

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL);
    await cache.addAll(CORE.map((u) => new Request(u, { cache: "reload" })));
    // transcripts and translations are small: save all of them
    try {
      const convs = await (await fetch("data/conversations.json", { cache: "reload" })).json();
      await cache.addAll(convs.flatMap((c) => [c.timing, c.translation].filter(Boolean)));
    } catch (e) { /* they'll be cached when opened */ }
    self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith("charla-shell-") && key !== SHELL) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (/\.(mp4|mp3)$/i.test(url.pathname)) {
    event.respondWith(media(req));
  } else {
    event.respondWith(shell(req));
  }
});

// Network first (so updates arrive), falling back to the saved copy when offline or slow.
async function shell(req) {
  const cache = await caches.open(SHELL);
  const key = req.mode === "navigate" ? "./" : req;
  const network = fetch(req).then((res) => {
    if (res.ok && res.type === "basic") {
      cache.put(key, res.clone()).catch(() => {});
    }
    return res;
  });
  network.catch(() => {});
  const timeout = new Promise((resolve) => setTimeout(resolve, NETWORK_TIMEOUT));
  try {
    const res = await Promise.race([network, timeout]);
    if (res) return res;
  } catch (e) { /* offline */ }
  const cached = await cache.match(key, { ignoreSearch: true });
  if (cached) return cached;
  return network; // nothing saved: wait for the network after all
}

// Downloaded media from the cache, with byte ranges for seeking; otherwise straight from the network.
async function media(req) {
  const url = req.url.split("#")[0];
  const cached = await caches.open(MEDIA).then((c) => c.match(url, { ignoreSearch: true }));
  if (!cached) return fetch(req);
  const range = req.headers.get("range");
  const blob = await cached.blob();
  const type = cached.headers.get("content-type") || (url.endsWith(".mp3") ? "audio/mpeg" : "video/mp4");
  const size = blob.size;
  if (!range) {
    return new Response(blob, { status: 200, headers: { "Content-Type": type, "Content-Length": size, "Accept-Ranges": "bytes" } });
  }
  const m = /bytes=(\d*)-(\d*)/.exec(range);
  let start = m && m[1] ? parseInt(m[1], 10) : 0;
  let end = m && m[2] ? parseInt(m[2], 10) : size - 1;
  if (m && !m[1] && m[2]) { start = Math.max(0, size - parseInt(m[2], 10)); end = size - 1; }
  end = Math.min(end, size - 1);
  if (start >= size || start > end) {
    return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
  }
  return new Response(blob.slice(start, end + 1), {
    status: 206,
    headers: {
      "Content-Type": type,
      "Content-Length": end - start + 1,
      "Content-Range": `bytes ${start}-${end}/${size}`,
      "Accept-Ranges": "bytes",
    },
  });
}
