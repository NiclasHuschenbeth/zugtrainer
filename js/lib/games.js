// Import eigener Partien über die öffentlichen APIs von Lichess und Chess.com.
import { parsePgn } from 'chessops/pgn.js';

export async function fetchLichess(user, max, onProgress) {
  const name = user.trim();
  const url =
    `https://lichess.org/api/games/user/${encodeURIComponent(name)}` +
    `?max=${max}&perfType=ultraBullet,bullet,blitz,rapid,classical,correspondence`;
  const res = await fetch(url, { headers: { Accept: 'application/x-ndjson' } });
  if (res.status === 404) throw new Error('Lichess-Nutzer nicht gefunden.');
  if (res.status === 429) throw new Error('Lichess-Limit erreicht – bitte eine Minute warten.');
  if (!res.ok) throw new Error(`Lichess antwortet mit Fehler ${res.status}.`);

  const games = [];
  games.skipped = 0;
  const add = line => {
    if (!line.trim()) return;
    const g = fromLichess(JSON.parse(line), name.toLowerCase());
    if (g) games.push(g);
    else games.skipped++;
    if (onProgress) onProgress(games.length);
  };
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      add(buf.slice(0, nl));
      buf = buf.slice(nl + 1);
    }
  }
  add(buf);
  return games;
}

function fromLichess(j, userId) {
  if (j.variant !== 'standard' || !j.moves) return null;
  const side = c => j.players && j.players[c] ? j.players[c] : {};
  const nameOf = p => (p.user ? p.user.name : p.aiLevel ? `Stockfish Stufe ${p.aiLevel}` : 'Anonym');
  const w = side('white');
  const b = side('black');
  const userColor =
    w.user && w.user.id === userId ? 'white' : b.user && b.user.id === userId ? 'black' : null;
  if (!userColor) return null;
  return {
    id: `lichess:${j.id}`,
    source: 'lichess',
    url: `https://lichess.org/${j.id}`,
    white: nameOf(w),
    black: nameOf(b),
    whiteElo: w.rating || null,
    blackElo: b.rating || null,
    result: j.winner === 'white' ? '1-0' : j.winner === 'black' ? '0-1' : '1/2-1/2',
    date: j.createdAt,
    speed: j.speed,
    userColor,
    moves: j.moves.split(' '),
  };
}

export async function fetchChessCom(user, max, onProgress) {
  const u = user.trim().toLowerCase();
  const res = await fetch(`https://api.chess.com/pub/player/${encodeURIComponent(u)}/games/archives`);
  if (res.status === 404) throw new Error('Chess.com-Nutzer nicht gefunden.');
  if (!res.ok) throw new Error(`Chess.com antwortet mit Fehler ${res.status}.`);
  const { archives = [] } = await res.json();

  const games = [];
  for (let i = archives.length - 1; i >= 0 && games.length < max; i--) {
    const r = await fetch(archives[i]);
    if (!r.ok) continue;
    const month = (await r.json()).games || [];
    for (let k = month.length - 1; k >= 0 && games.length < max; k--) {
      const g = fromChessCom(month[k], u);
      if (g) games.push(g);
    }
    if (onProgress) onProgress(games.length);
  }
  return games;
}

function fromChessCom(g, u) {
  if (g.rules !== 'chess' || !g.pgn) return null;
  const isW = g.white && g.white.username.toLowerCase() === u;
  const isB = g.black && g.black.username.toLowerCase() === u;
  if (!isW && !isB) return null;
  const parsed = parsePgn(g.pgn)[0];
  if (!parsed) return null;
  if (parsed.headers.get('FEN')) return null; // keine Standard-Grundstellung
  const moves = [...parsed.moves.mainline()].map(d => d.san);
  if (!moves.length) return null;
  const result = g.white.result === 'win' ? '1-0' : g.black.result === 'win' ? '0-1' : '1/2-1/2';
  return {
    id: `chesscom:${g.uuid || g.url}`,
    source: 'chesscom',
    url: g.url,
    white: g.white.username,
    black: g.black.username,
    whiteElo: g.white.rating || null,
    blackElo: g.black.rating || null,
    result,
    date: (g.end_time || 0) * 1000,
    speed: g.time_class,
    userColor: isW ? 'white' : 'black',
    moves,
  };
}

// --- Eigene PGN-Datei (z. B. Turnierpartien am Brett, aus ChessBase exportiert) ---

/** Namen vergleichbar machen: „Tunkel, Stefan“ = „Stefan Tunkel“ = „tunkel stefan“. */
export const nameKey = n =>
  String(n || '')
    .toLowerCase()
    .replace(/[.,;_]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .sort()
    .join(' ');

const BAD_NAMES = new Set(['', '?', '??', 'nn', 'n n']);

/** PGN-Text lesen: alle Partien aus der Grundstellung mit mindestens einem Zug. */
export function readPgnGames(text) {
  const out = [];
  let skipped = 0;
  for (const p of parsePgn(String(text || '').replace(/^﻿/, ''))) {
    const h = k => (p.headers.get(k) || '').trim();
    const variant = h('Variant').toLowerCase();
    const moves = [...p.moves.mainline()].map(d => d.san);
    if ((h('FEN') && h('SetUp') !== '0') || (variant && variant !== 'standard') || !moves.length) {
      skipped++;
      continue;
    }
    const dm = h('Date').match(/^(\d{4})\.(\d\d|\?\?)\.(\d\d|\?\?)/);
    const date = dm ? Date.UTC(+dm[1], dm[2] === '??' ? 0 : +dm[2] - 1, dm[3] === '??' ? 1 : +dm[3]) : 0;
    // Nur Jahr (oder Monat) bekannt: so anzeigen statt eines erfundenen Tages
    const dateText = dm && dm[2] === '??' ? dm[1] : dm && dm[3] === '??' ? `${+dm[2]}.${dm[1]}` : null;
    const res = h('Result');
    out.push({
      white: h('White') || '?',
      black: h('Black') || '?',
      whiteElo: +h('WhiteElo') || null,
      blackElo: +h('BlackElo') || null,
      result: res === '1-0' || res === '0-1' ? res : '1/2-1/2',
      date,
      dateText,
      event: h('Event').replace(/^\?$/, ''),
      moves,
    });
  }
  out.skipped = skipped;
  return out;
}

/** Spielernamen nach Häufigkeit (für den Vorschlag „Das bist du“). */
export function pgnNames(raw) {
  const count = new Map();
  for (const g of raw) {
    for (const n of [g.white, g.black]) {
      const k = nameKey(n);
      if (BAD_NAMES.has(k)) continue;
      const e = count.get(k) || { name: n, n: 0 };
      e.n++;
      count.set(k, e);
    }
  }
  return [...count.values()].sort((a, b) => b.n - a.n);
}

const hash = s => {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
};

/** Gelesene PGN-Partien für einen Spieler übernehmen (nur Partien, in denen er mitspielt). */
export function pgnGamesFor(raw, name) {
  const me = nameKey(name);
  const games = [];
  games.skipped = raw.skipped || 0;
  games.notMine = 0;
  for (const g of raw) {
    const userColor = nameKey(g.white) === me ? 'white' : nameKey(g.black) === me ? 'black' : null;
    if (!userColor) {
      games.notMine++;
      continue;
    }
    games.push({
      id: `pgn:${hash([g.white, g.black, g.date, g.result, g.moves.join(' ')].join('|'))}`,
      source: 'pgn',
      url: null,
      white: g.white,
      black: g.black,
      whiteElo: g.whiteElo,
      blackElo: g.blackElo,
      result: g.result,
      date: g.date,
      ...(g.dateText ? { dateText: g.dateText } : {}),
      speed: g.event || 'Brett',
      userColor,
      moves: g.moves,
    });
  }
  return games;
}

/** Neue Partien zu den gespeicherten hinzufügen (ohne Duplikate, neueste zuerst). */
export function mergeGames(existing, incoming) {
  const byId = new Map(existing.map(g => [g.id, g]));
  let added = 0;
  for (const g of incoming) {
    if (!byId.has(g.id)) added++;
    byId.set(g.id, g);
  }
  return { games: [...byId.values()].sort((a, b) => b.date - a.date), added };
}

/** Datum zum Anzeigen ('' wenn unbekannt). */
export const dateLabel = g => g.dateText || (g.date ? new Date(g.date).toLocaleDateString('de-DE') : '');

export function outcomeFor(game) {
  if (game.result === '1/2-1/2') return 'd';
  return (game.result === '1-0') === (game.userColor === 'white') ? 'w' : 'l';
}
