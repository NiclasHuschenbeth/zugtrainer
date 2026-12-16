// Lichess-Anmeldung (OAuth mit PKCE, ohne Server) und Eröffnungsdatenbank.
const CLIENT_ID = 'zugtrainer';
const redirectUri = () => location.origin + location.pathname;
const b64url = buf =>
  btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** Kennung einer Studie aus ihrer Adresse (https://lichess.org/study/AbCd1234[/Kapitel]) oder der Kennung selbst. -> '' wenn nichts passt */
export function studyIdOf(text) {
  const t = String(text || '').trim();
  const m = t.match(/lichess\.org\/study\/(?:embed\/)?([A-Za-z0-9]{8})(?![A-Za-z0-9])/) || t.match(/^([A-Za-z0-9]{8})$/);
  return m ? m[1] : '';
}

/**
 * Holt eine Studie als PGN. Öffentliche Studien gehen ohne Anmeldung; private und nicht gelistete brauchen
 * ein Token mit der Erlaubnis study:read. -> { pgn, name, color }
 * Fehler mit .auth = true: Anmeldung (mit dieser Erlaubnis) nötig.
 */
export async function fetchStudy(id, token) {
  const url = `https://lichess.org/api/study/${id}.pgn?orientation=true&clocks=false`;
  const get = async auth => {
    try {
      return await fetch(url, auth ? { headers: { Authorization: `Bearer ${token}` } } : {});
    } catch {
      throw new Error('Lichess ist gerade nicht erreichbar. Bist du online?');
    }
  };
  let res = await get(false);
  if (!res.ok && token && res.status !== 429) res = await get(true);
  if (res.status === 429) throw new Error('Zu viele Anfragen an Lichess – bitte eine Minute warten.');
  if (!res.ok) {
    throw Object.assign(
      new Error(
        token
          ? 'Lichess gibt diese Studie nicht heraus. Entweder fehlt die Erlaubnis für private Studien (dann bitte neu bei Lichess anmelden), die Adresse stimmt nicht, oder der Besitzer hat das Teilen ausgeschaltet.'
          : 'Diese Studie ist privat oder nicht gelistet – oder die Adresse stimmt nicht.',
      ),
      { auth: true },
    );
  }
  const pgn = await res.text();
  const name = (pgn.match(/\[StudyName "((?:[^"\\]|\\.)*)"\]/) || [])[1] || '';
  const black = (pgn.match(/\[Orientation "black"\]/g) || []).length;
  const white = (pgn.match(/\[Orientation "white"\]/g) || []).length;
  return { pgn, name: name.replace(/\\(.)/g, '$1'), color: black > white ? 'black' : 'white' };
}

/** Leitet zu Lichess weiter. returnTo wird nach der Rückkehr wiederhergestellt. scope: z. B. 'study:read' für private Studien. */
export async function startLogin(returnTo, scope = '') {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(48)));
  const state = b64url(crypto.getRandomValues(new Uint8Array(12)));
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  sessionStorage.setItem('zt-oauth', JSON.stringify({ verifier, state, returnTo }));
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: CLIENT_ID,
    redirect_uri: redirectUri(),
    code_challenge_method: 'S256',
    code_challenge: challenge,
    state,
  });
  if (scope) q.set('scope', scope);
  location.href = `https://lichess.org/oauth?${q}`;
}

/** Beim Laden der Seite aufrufen: tauscht ?code=… gegen ein Token. -> { token, returnTo } | null */
export async function finishLogin() {
  const p = new URLSearchParams(location.search);
  if (!p.get('code') && !p.get('error')) return null;
  const saved = JSON.parse(sessionStorage.getItem('zt-oauth') || 'null');
  sessionStorage.removeItem('zt-oauth');
  history.replaceState(null, '', redirectUri());
  if (!p.get('code') || !saved || saved.state !== p.get('state')) return null;
  try {
    const res = await fetch('https://lichess.org/api/token', {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: p.get('code'),
        code_verifier: saved.verifier,
        redirect_uri: redirectUri(),
        client_id: CLIENT_ID,
      }),
    });
    if (!res.ok) return null;
    return { token: (await res.json()).access_token, returnTo: saved.returnTo };
  } catch {
    return null;
  }
}

export const PRESETS = {
  all: { label: 'Lichess – alle Spielstärken', db: 'lichess', ratings: [400, 1000, 1200, 1400, 1600, 1800, 2000, 2200, 2500] },
  low: { label: 'Lichess – bis 1400', db: 'lichess', ratings: [400, 1000, 1200] },
  mid: { label: 'Lichess – 1400 bis 1800', db: 'lichess', ratings: [1400, 1600] },
  high: { label: 'Lichess – 1800 bis 2200', db: 'lichess', ratings: [1800, 2000] },
  top: { label: 'Lichess – ab 2200', db: 'lichess', ratings: [2200, 2500] },
  masters: { label: 'Meisterpartien (Turnierschach)', db: 'masters' },
};

const EXPLORER = 'https://explorer.lichess.ovh';

async function explorerGet(path, token) {
  const res = await fetch(`${EXPLORER}/${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (res.status === 401) throw Object.assign(new Error('Anmeldung bei Lichess nötig.'), { auth: true });
  if (res.status === 429) throw Object.assign(new Error('Zu viele Anfragen – bitte kurz warten.'), { rate: true });
  if (!res.ok) throw new Error(`Lichess-Datenbank antwortet mit Fehler ${res.status}.`);
  return res;
}

const gamesCache = new Map();

/** Bekannteste Meisterpartien mit dieser Stellung -> [{ id, winner, white: { name, rating }, black, year }] */
export async function masterGames(fen, token) {
  if (gamesCache.has(fen)) return gamesCache.get(fen);
  const q = new URLSearchParams({ fen, moves: '0', topGames: '12' });
  const data = await (await explorerGet(`masters?${q}`, token)).json();
  const games = data.topGames || [];
  gamesCache.set(fen, games);
  return games;
}

/**
 * Meisterpartien bis zum Jahr `until` für die Partienliste: die bekanntesten insgesamt und die stärksten der letzten
 * Jahre (Lichess liefert je Abfrage höchstens 15). -> [{ id, uci, winner, white, black, year, month }]
 */
export async function masterGamesList(fen, token, until, years = 4) {
  const key = `list|${until}|${fen}`;
  if (gamesCache.has(key)) return gamesCache.get(key);
  const ask = async (since, to) => {
    const q = new URLSearchParams({ fen, moves: '0', topGames: '15', until: String(to) });
    if (since) q.set('since', String(since));
    return (await (await explorerGet(`masters?${q}`, token)).json()).topGames || [];
  };
  const out = new Map();
  for (const g of await ask(null, until)) out.set(g.id, g);
  for (let y = until; y > until - years; y--) for (const g of await ask(y, y)) out.set(g.id, g);
  const list = [...out.values()];
  gamesCache.set(key, list);
  return list;
}

/** Züge der Meisterdatenbank in einem Zeitraum (für den Trend) -> { white, draws, black, moves: [{ san, white, draws, black }] } */
export async function masterMoves(fen, token, since, until) {
  const key = `moves|${since}|${until}|${fen}`;
  if (gamesCache.has(key)) return gamesCache.get(key);
  const q = new URLSearchParams({ fen, moves: '15', topGames: '0', since: String(since), until: String(until) });
  const p = explorerGet(`masters?${q}`, token).then(res => res.json());
  gamesCache.set(key, p);
  p.catch(() => gamesCache.delete(key));
  return p;
}

/** PGN einer Meisterpartie. */
export async function masterPgn(id, token) {
  return (await explorerGet(`masters/pgn/${encodeURIComponent(id)}`, token)).text();
}

/** Bedenkzeiten der Lichess-Datenbank (Einstellung dbSpeeds). Standard: ohne Bullet. */
export const SPEEDS = {
  nobullet: { label: 'Blitz, Schnell, Klassisch', speeds: 'blitz,rapid,classical' },
  all: { label: 'Alle Bedenkzeiten', speeds: 'ultraBullet,bullet,blitz,rapid,classical,correspondence' },
  bullet: { label: 'Nur Bullet', speeds: 'ultraBullet,bullet' },
  blitz: { label: 'Nur Blitz', speeds: 'blitz' },
  slow: { label: 'Schnell und Klassisch', speeds: 'rapid,classical,correspondence' },
};
export const speedKey = k => (SPEEDS[k] ? k : 'nobullet');

const cache = new Map();

/** -> { white, draws, black, moves: [{ san, uci, white, draws, black, averageRating }], opening } */
export async function explore(fen, presetKey, token, speeds) {
  const sp = speedKey(speeds);
  const key = `${presetKey}|${sp}|${fen}`;
  if (cache.has(key)) return cache.get(key);
  const preset = PRESETS[presetKey] || PRESETS.all;
  const q = new URLSearchParams({ fen, moves: '12', topGames: '0', recentGames: '0' });
  if (preset.db === 'lichess') {
    q.set('variant', 'standard');
    q.set('speeds', SPEEDS[sp].speeds);
    q.set('ratings', preset.ratings.join(','));
  }
  const p = explorerGet(`${preset.db}?${q}`, token).then(res => res.json());
  cache.set(key, p);
  p.catch(() => cache.delete(key));
  return p;
}
