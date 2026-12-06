// Service worker: makes Control Tower installable and playable offline.
//
// The page, its code, the engine, the game folder, the airport bundles, the maps, the fonts and the
// icons are kept when the worker installs, and fetched from the network first afterwards, so a new
// deploy shows up on the next load (and the copy is used when offline); images and fonts are
// served from the cache. Only caches whose names start with this game's prefix are ever deleted.
// Other sites (Overpass, for the free airport) and non-GET requests are never touched. The Pages
// workflow stamps __BUILD__ with the commit; the Wavedash and itch.io builds have no service worker.

const BUILD = '__BUILD__';            // replaced with the commit id when deploying
const PREFIX = 'control-tower-';
const CACHE = `${PREFIX}${BUILD}`;
const ENGINE = ['aircraft.js', 'airport.js', 'bot.js', 'bundle.js', 'fingerprint.js', 'game.js', 'geo.js', 'glassbox.js', 'i18n.js', 'index.js', 'movement.js', 'network.js', 'osm.js', 'panel.js', 'params.js', 'rng.js', 'schedule.js', 'script.js', 'sim.js', 'toml.js'].map((f) => `vendor/opentower/src/${f}`);
const GAME = ['game.toml', 'params.toml', 'places.toml', 'career.toml', 'disturbances.sbx', 'career.sbx', 'i18n/it.toml', 'i18n/en.toml', 'i18n/fr.toml', 'i18n/de.toml', 'i18n/nl.toml',
  'profiles/bari.toml', 'profiles/berlin.toml', 'profiles/bologna.toml', 'profiles/brussels.toml', 'profiles/fiumicino.toml', 'profiles/frankfurt.toml', 'profiles/linate.toml', 'profiles/malpensa.toml', 'profiles/paris-cdg.toml'].map((f) => `game/${f}`);
const AIRPORTS = ['index', 'bologna', 'bari', 'linate', 'brussels', 'berlin', 'malpensa', 'fiumicino', 'frankfurt', 'paris-cdg'].map((s) => `airports/${s}.json`);
const ACHIEVEMENTS = ['capo-sala', 'emergenza', 'hub', 'nebbia', 'nessuna-riattaccata', 'neve', 'primo-turno', 'promosso', 'sandbox', 'separazioni', 'slot', 'tre-stelle', 'tutto-a-mano', 'vento'].map((a) => `icons/achievements/${a}.png`);
const CORE = [
  './', 'index.html', 'style.css', 'manifest.webmanifest', 'achievements.json',
  'js/main.js', 'js/announcer.js', 'js/achievements.js', 'js/install.js', 'js/wavedash.js', 'js/sound.js', 'js/daylight.js',
  'fonts/barlow-condensed-500.woff2', 'fonts/barlow-condensed-600.woff2', 'fonts/barlow-condensed-700.woff2',
  'data/world/world-110m.json', 'data/world/europe-50m.json',
  'vendor/openachievements/openachievements.js', 'vendor/openachievements/openachievements.wasm',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png', 'icons/favicon-32.png',
  ...ENGINE, ...GAME, ...ACHIEVEMENTS,
];
const STATIC = /\.(png|woff2?|wasm)$/;

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(CORE);
    // The airports: kept if they are there (each is fetched again on the way if it is not).
    await Promise.all(AIRPORTS.map((u) => cache.add(u).catch(() => {})));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith(PREFIX) && key !== CACHE) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

const inScope = (url) => {
  const scope = new URL(self.registration.scope);
  return url.origin === scope.origin && url.pathname.startsWith(scope.pathname);
};

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || !inScope(url)) return;
  event.respondWith(STATIC.test(url.pathname) ? cacheFirst(req) : networkFirst(req));
});

async function cacheFirst(req) {
  const hit = await caches.match(req);
  return hit || refresh(req);
}

async function networkFirst(req) {
  try {
    return await refresh(req);
  } catch (err) {
    const hit = await caches.match(req, { ignoreSearch: req.mode === 'navigate' });
    if (hit) return hit;
    throw err;
  }
}

async function refresh(req) {
  const res = await fetch(req);
  if (res.ok && res.type === 'basic') {
    const copy = res.clone();
    caches.open(CACHE).then((c) => c.put(req, copy));
  }
  return res;
}
