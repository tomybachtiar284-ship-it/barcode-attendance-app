const CACHE_NAME = 'aman-s-v14-inactive-dup-guard';
const ASSETS_TO_CACHE = [
    './',
    './index.html',
    './scan.html',
    './styles.css',
    './scan-styles.css',
    './app.js',
    './scan_logic.js',
    './config.local.js',
    './manifest.json',
    './js/db.js',
    './js/report.js',
    './js/safety.js',
    './js/translation.js',
    './js/utils.js',
    './mobile-stats.js',
    './assets/AMAN-S-Logo.jpg',
    './assets/no-photo.svg'
];

self.addEventListener('install', (e) => {
    console.log('[SW] Installing', CACHE_NAME);
    self.skipWaiting();
    e.waitUntil(
        caches.open(CACHE_NAME).then((cache) => {
            return Promise.allSettled(ASSETS_TO_CACHE.map(url => cache.add(url)));
        })
    );
});

self.addEventListener('activate', (e) => {
    console.log('[SW] Activated', CACHE_NAME, '— cleaning old caches');
    e.waitUntil(
        caches.keys().then((keys) => Promise.all(
            keys.map((key) => (key !== CACHE_NAME ? caches.delete(key) : Promise.resolve()))
        ))
    );
    self.clients.claim();
});

self.addEventListener('fetch', (e) => {
    if (e.request.method !== 'GET') return;

    const url = new URL(e.request.url);

    // Selalu bypass Supabase API & external CDN auth/API agar data selalu real-time dari server
    if (url.hostname.includes('supabase')) return;

    const isCoreAppAsset =
        e.request.mode === 'navigate' ||
        /\.(html|js|css)(\?.*)?$/i.test(url.pathname) ||
        url.pathname === '/' ||
        url.pathname.endsWith('/');

    if (isCoreAppAsset) {
        // Network-First untuk HTML/JS/CSS agar update GitHub langsung aktif, fallback cache saat offline
        e.respondWith(
            fetch(e.request).then((networkResponse) => {
                if (networkResponse && networkResponse.ok && url.origin === self.location.origin) {
                    const copy = networkResponse.clone();
                    caches.open(CACHE_NAME).then((cache) => cache.put(e.request, copy));
                }
                return networkResponse;
            }).catch(() => caches.match(e.request))
        );
        return;
    }

    // Stale-While-Revalidate untuk aset statis (gambar, font, ikon)
    e.respondWith(
        caches.match(e.request).then((cached) => {
            const fetchPromise = fetch(e.request).then((networkResponse) => {
                if (networkResponse && networkResponse.ok && url.origin === self.location.origin) {
                    const copy = networkResponse.clone();
                    caches.open(CACHE_NAME).then((cache) => cache.put(e.request, copy));
                }
                return networkResponse;
            }).catch(() => cached);
            return cached || fetchPromise;
        })
    );
});
