// Eigene Partien-Sammlung aus den Lichess-Übertragungen (database.lichess.org, Lizenz CC BY-SA 4.0), aufbereitet mit
// tools/build_games_index.py. Ergänzt die Lichess-Meisterdatenbank, die neue Partien nur selten nachträgt:
// ältere Jahre kommen von Lichess, ab GAMES_FROM aus dieser Sammlung.
import { CONFIG } from '../config.js';

export const GAMES_FROM = 2026; // ab diesem Jahr aus der eigenen Sammlung, davor aus der Lichess-Meisterdatenbank
const BASE = () => (CONFIG.gamesUrl || 'data/games').replace(/\/$/, '');

/** FNV-1a 64 Bit, wie in tools/build_games_index.py */
function fnv64(s) {
  let h = 0xcbf29ce484222325n;
  for (const b of new TextEncoder().encode(s)) {
    h ^= BigInt(b);
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return h.toString(16).padStart(16, '0');
}

/** Stellungsschlüssel: Brett, Zugrecht, Rochaderechte (ohne En-passant und Zugzähler). */
const keyOf = fen => fen.split(' ').slice(0, 3).join(' ');

const files = new Map();
function getJson(path) {
  if (!files.has(path)) {
    const p = fetch(`${BASE()}/${path}`).then(r => {
      if (r.status === 404) return null;
      if (!r.ok) throw new Error('Partien ' + r.status);
      return r.json();
    });
    files.set(path, p);
    p.catch(() => files.delete(path));
  }
  return files.get(path);
}

const SPEED = { k: 'klassisch', s: 'Schnellschach', b: 'Blitz' };

/** Partien der Sammlung mit dieser Stellung -> { total, games: [...] } (bei vielen Partien eine Auswahl). */
export async function collectionGames(fen) {
  const h = fnv64(keyOf(fen));
  const [shard, meta] = await Promise.all([getJson(`pos/${h.slice(0, 3)}.json`), getJson('meta.json')]);
  const e = shard && shard[h.slice(3)];
  if (!e || !meta) return { total: 0, games: [] };
  const games = [];
  for (let i = 4; i < e.length; i += 2) {
    const g = e[i];
    const d = meta.d[g];
    games.push({
      src: 'bc',
      id: 'bc' + g,
      gid: g,
      white: { name: meta.players[meta.w[g]], rating: meta.we[g] },
      black: { name: meta.players[meta.b[g]], rating: meta.be[g] },
      winner: [ 'white', null, 'black' ][meta.r[g]],
      date: d ? String(d) : '',
      year: d ? Math.floor(d / 10000) : 0,
      event: meta.events[meta.e[g]],
      speed: SPEED[meta.tc[g]] || '',
      san: e[i + 1] || '',
    });
  }
  return { total: e[0], games };
}

/** Zahl der Partien der Sammlung mit dieser Stellung (0, wenn keine). */
export async function collectionCount(fen) {
  const h = fnv64(keyOf(fen));
  const shard = await getJson(`pos/${h.slice(0, 3)}.json`);
  const e = shard && shard[h.slice(3)];
  return e ? e[0] : 0;
}

/** PGN einer Partie der Sammlung. */
export async function collectionPgn(game) {
  const chunk = await getJson(`moves/${Math.floor(game.gid / 200)}.json`);
  const moves = chunk && chunk[game.gid % 200];
  if (!moves) throw new Error('Partie nicht gefunden');
  const d = game.date;
  const res = game.winner === 'white' ? '1-0' : game.winner === 'black' ? '0-1' : '1/2-1/2';
  const head = [
    ['Event', game.event],
    ['Date', d ? `${d.slice(0, 4)}.${d.slice(4, 6)}.${d.slice(6, 8)}` : '????.??.??'],
    ['White', game.white.name],
    ['Black', game.black.name],
    ['Result', res],
    ['WhiteElo', game.white.rating],
    ['BlackElo', game.black.rating],
    ['Annotator', 'Lichess-Übertragung (CC BY-SA 4.0)'],
  ];
  const sans = moves.split(' ');
  const body = sans.map((s, i) => (i % 2 ? s : `${i / 2 + 1}. ${s}`)).join(' ');
  return head.map(([k, v]) => `[${k} "${String(v).replace(/"/g, "'")}"]`).join('\n') + `\n\n${body} ${res}\n`;
}
