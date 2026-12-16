// Service Worker: macht den Zugtrainer offline nutzbar.
// VERSION und FILES werden vor dem Hochladen automatisch gesetzt (siehe README, "Vor dem Hochladen").
const VERSION = 'f329f72abe';
const FILES = [
  "./",
  ".gitignore",
  "Briefing-Verkaufsseite-Trainer.md",
  "css/style.css",
  "icons/icon-180.png",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/icon.svg",
  "icons/logo-icon.png",
  "icons/logo-wordmark-trainer.png",
  "icons/logo-wordmark.png",
  "index.html",
  "js/app.js",
  "js/config.js",
  "js/lib/analysis.js",
  "js/lib/catalog-data.js",
  "js/lib/chessdb.js",
  "js/lib/cloud.js",
  "js/lib/collection.js",
  "js/lib/combo.js",
  "js/lib/coverage.js",
  "js/lib/engine.js",
  "js/lib/games.js",
  "js/lib/lichess.js",
  "js/lib/maia.js",
  "js/lib/openings-data.js",
  "js/lib/openings-de.js",
  "js/lib/openings.js",
  "js/lib/pgnexport.js",
  "js/lib/recommend.js",
  "js/lib/reference.js",
  "js/lib/repertoire.js",
  "js/lib/sample.js",
  "js/lib/sound.js",
  "js/lib/srs.js",
  "js/lib/storage.js",
  "js/lib/sync.js",
  "js/lib/theme.js",
  "js/ui/account.js",
  "js/ui/board.js",
  "js/ui/boardsettings.js",
  "js/ui/combo.js",
  "js/ui/compare.js",
  "js/ui/coursechoice.js",
  "js/ui/editor.js",
  "js/ui/feedback.js",
  "js/ui/games.js",
  "js/ui/gaps.js",
  "js/ui/gate.js",
  "js/ui/keypos.js",
  "js/ui/maiatest.js",
  "js/ui/menu.js",
  "js/ui/onboarding.js",
  "js/ui/rangeslider.js",
  "js/ui/reco.js",
  "js/ui/repertoires.js",
  "js/ui/scrim.js",
  "js/ui/stats.js",
  "js/ui/trainer.js",
  "manifest.webmanifest",
  "vendor/badrap/result.mjs",
  "vendor/chessground/chessground.base.css",
  "vendor/chessground/chessground.brown.css",
  "vendor/chessground/chessground.cburnett.css",
  "vendor/chessground/chessground.min.js",
  "vendor/chessops/attacks.js",
  "vendor/chessops/board.js",
  "vendor/chessops/chess.js",
  "vendor/chessops/compat.js",
  "vendor/chessops/fen.js",
  "vendor/chessops/pgn.js",
  "vendor/chessops/san.js",
  "vendor/chessops/setup.js",
  "vendor/chessops/squareSet.js",
  "vendor/chessops/transform.js",
  "vendor/chessops/types.js",
  "vendor/chessops/util.js",
  "vendor/chessops/variant.js",
  "vendor/fonts/raleway/raleway-latin-ext.woff2",
  "vendor/fonts/raleway/raleway-latin.woff2",
  "vendor/preact/standalone.module.js",
  "vendor/stockfish/stockfish-19-lite-single.js",
  "vendor/stockfish/stockfish-19-lite-single.wasm",
  "vendor/stockfish/stockfish-19-lite.js",
  "vendor/stockfish/stockfish-19-lite.wasm",
  "vendor/supabase/supabase.js"
];
const CACHE = `zugtrainer-${VERSION}`;
// Große Dateien (Maia): erst bei Gebrauch geladen und über neue Versionen hinweg behalten.
// Bei einem neuen Modell oder Rechenprogramm die Nummer erhöhen.
const BIG = 'zugtrainer-gross-1';
const isBig = path => path.includes('/vendor/ort/') || path.includes('/vendor/maia/');

self.addEventListener('install', event => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then(cache => cache.addAll(FILES))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches
      .keys()
      .then(keys => Promise.all(keys.filter(k => k.startsWith('zugtrainer-') && k !== CACHE && k !== BIG).map(k => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;
  const url = new URL(req.url);
  // Fremde Dienste (Lichess, Chess.com, ChessDB) laufen immer direkt übers Netz.
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;

  if (isBig(url.pathname)) {
    event.respondWith(caches.match(req, { ignoreSearch: true }).then(hit => hit || fetchAndStore(req, BIG)));
    return;
  }

  // Bibliotheken und Stockfish ändern sich nur mit neuer Version: zuerst aus dem Speicher.
  if (url.pathname.includes('/vendor/') || url.pathname.includes('/icons/')) {
    event.respondWith(caches.match(req, { ignoreSearch: true }).then(hit => hit || fetchAndStore(req)));
    return;
  }

  // Alles andere: frisch aus dem Netz, ohne Verbindung aus dem Speicher.
  event.respondWith(
    fetchAndStore(req).catch(() =>
      caches.match(req, { ignoreSearch: true }).then(hit => hit || (req.mode === 'navigate' ? caches.match('./') : Response.error())),
    ),
  );
});

async function fetchAndStore(req, name = CACHE) {
  const res = await fetch(req);
  if (res.ok) {
    const cache = await caches.open(name);
    cache.put(req, res.clone());
  }
  return res;
}
