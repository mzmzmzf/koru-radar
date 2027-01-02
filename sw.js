const CACHE_NAME = "quant-terminal-v173";
const ASSETS = [
    "./",
    "./index.html",
    "./styles/main.css",
    "./js/storage.js",
    "./js/market-feed.js",
    "./js/indicators.js",
    "./js/pyramid-math.js",
    "./js/macro-calendar.js",
    "./js/macro-intel.js",
    "./js/daily-brief.js",
    "./js/orderbook-wall.js",
    "./js/oi-subchart.js",
    "./js/capital-radar.js",
    "./js/options-expiry.js",
    "./js/chart-verdict.js",
    "./js/kospi-flow.js",
    "./js/btc-turn-radar.js",
    "./js/crypto-data-hub.js",
    "./js/crypto-order-guard.js",
    "./js/pyramid-blueprint.js",
    "./js/main-chart-cvd-oi.js",
    "./js/news-radar.js",
    "./js/action-verdict.js",
    "./js/key-levels.js",
    "./js/pyramid-hub.js",
    "./js/rolling-nav-15m.js",
    "./js/reversal-123.js",
    "./js/wyckoff-stages.js",
    "./js/discipline-journal.js",
    "./js/whale-radar.js",
    "./js/chart-pro-tools.js",
    "./js/dual-chart-split.js",
    "./js/classic-indicators.js",
    "./js/pro-workspace-p1.js",
    "./js/bar-replay.js",
    "./js/live-ws-feed.js",
    "./js/mtf-matrix.js",
    "./js/alert-center.js",
    "./js/perp-resonance.js"
];

self.addEventListener("install", (event) => {
    event.waitUntil(
        caches.open(CACHE_NAME)
            .then((cache) => cache.addAll(ASSETS))
            .then(() => self.skipWaiting())
    );
});

self.addEventListener("activate", (event) => {
    event.waitUntil(
        caches.keys()
            .then((keys) => Promise.all(
                keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
            ))
            .then(() => self.clients.claim())
    );
});

self.addEventListener("fetch", (event) => {
    if (event.request.method !== "GET") return;
    let url;
    try {
        url = new URL(event.request.url);
    } catch (e) {
        return;
    }
    if (url.origin !== self.location.origin) return;

    // Network-First：优先获取最新静态资源，离线或弱网时回退本地缓存
    event.respondWith(
        fetch(event.request)
            .then((networkRes) => {
                if (networkRes && networkRes.ok) {
                    const resClone = networkRes.clone();
                    caches.open(CACHE_NAME).then((cache) => cache.put(event.request, resClone));
                }
                return networkRes;
            })
            .catch(() => caches.match(event.request))
    );
});
