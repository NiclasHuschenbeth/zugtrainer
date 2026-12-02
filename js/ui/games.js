import { html, useState } from 'preact';
import { dateLabel, fetchChessCom, fetchLichess, mergeGames, nameKey, outcomeFor, pgnGamesFor, pgnNames, readPgnGames } from '../lib/games.js';

const SOURCE_NAME = { lichess: 'Lichess', chesscom: 'Chess.com', pgn: 'PGN' };

/** Link zur Partie: online bei Lichess/Chess.com, eigene PGN-Partien im Analyse-Brett. */
export function GameLink({ game, ply = 0, children }) {
  if (game.source === 'pgn' || !game.url) {
    const open = ev => {
      ev.preventDefault();
      window.dispatchEvent(new CustomEvent('zt-open-game', { detail: { game, ply } }));
    };
    return html`<a href="#/analyse" onClick=${open} title="Im Analyse-Brett öffnen">${children}</a>`;
  }
  const url = game.source === 'lichess' ? `${game.url}${game.userColor === 'black' ? '/black' : ''}${ply ? '#' + ply : ''}` : game.url;
  return html`<a href=${url} target="_blank" rel="noopener">${children} ↗</a>`;
}

const SOURCES = {
  lichess: { title: 'Lichess', fetch: fetchLichess, placeholder: 'Lichess-Benutzername' },
  chesscom: { title: 'Chess.com', fetch: fetchChessCom, placeholder: 'Chess.com-Benutzername' },
};

export function GamesView({ db, update, embedded }) {
  const n = src => db.games.filter(g => g.source === src).length;
  return html`<div class="stack">
    ${!embedded && html`<h1>Meine Partien</h1>`}
    <p class="muted">Gib deinen Benutzernamen ein – die Partien werden über die öffentlichen Schnittstellen von Lichess und Chess.com geladen. Ein Passwort ist nicht nötig, und alles bleibt in deinem Browser. Partien am Brett (Turniere, Verein) kannst du als PGN-Datei hochladen.</p>
    <div class="grid2">
      ${Object.keys(SOURCES).map(src => html`<${Importer} key=${src} src=${src} db=${db} update=${update} />`)}
      <${PgnImporter} db=${db} update=${update} />
    </div>
    <div class="card">
      <div class="row between">
        <h2>${db.games.length} Partien gespeichert</h2>
        ${db.games.length > 0 && html`<button class="link danger" onClick=${() => confirm('Alle importierten Partien löschen?') && update({ games: [] })}>Alle löschen</button>`}
      </div>
      <div class="muted small">${n('lichess')} von Lichess · ${n('chesscom')} von Chess.com${n('pgn') ? ` · ${n('pgn')} aus PGN-Dateien` : ''}</div>
      ${db.games.length > 0 && html`<table class="table">
        <thead><tr><th>Datum</th><th>Weiß</th><th>Schwarz</th><th>Ergebnis</th><th>Art</th><th></th></tr></thead>
        <tbody>
          ${db.games.slice(0, 15).map(g => html`<tr>
            <td>${dateLabel(g) || '–'}</td>
            <td class=${g.userColor === 'white' ? 'me' : ''}>${g.white}${g.whiteElo ? ` (${g.whiteElo})` : ''}</td>
            <td class=${g.userColor === 'black' ? 'me' : ''}>${g.black}${g.blackElo ? ` (${g.blackElo})` : ''}</td>
            <td><span class=${`res ${outcomeFor(g)}`}>${g.result.replace('1/2-1/2', '½-½')}</span></td>
            <td>${g.speed}</td>
            <td class="right"><${GameLink} game=${g}>${SOURCE_NAME[g.source] || 'Partie'}</${GameLink}></td>
          </tr>`)}
        </tbody>
      </table>`}
      ${db.games.length > 15 && html`<div class="muted small">… und ${db.games.length - 15} weitere</div>`}
    </div>
  </div>`;
}

/** Eigene PGN-Datei hochladen oder PGN-Text einfügen (Partien am Brett). */
function PgnImporter({ db, update }) {
  const [raw, setRaw] = useState(null); // gelesene Partien
  const [file, setFile] = useState('');
  const [paste, setPaste] = useState(false);
  const [text, setText] = useState('');
  const [name, setName] = useState(db.accounts.pgn || '');
  const [state, setState] = useState({ text: '', kind: '' });
  const names = raw ? pgnNames(raw) : [];

  const read = (t, label) => {
    let games = [];
    try {
      games = readPgnGames(t);
    } catch (e) {
      games = [];
    }
    if (!games.length) {
      setRaw(null);
      setState({ text: 'In dieser Datei wurde keine Partie gefunden. Ist es eine PGN-Datei?', kind: 'bad' });
      return;
    }
    setRaw(games);
    setFile(label);
    // Namen vorschlagen: der gespeicherte, falls er vorkommt, sonst der häufigste
    const list = pgnNames(games);
    const known = list.find(x => nameKey(x.name) === nameKey(db.accounts.pgn || ''));
    setName(known ? known.name : list.length ? list[0].name : '');
    setState({ text: '', kind: '' });
  };

  const onFile = ev => {
    const f = ev.target.files && ev.target.files[0];
    if (!f) return;
    const r = new FileReader();
    r.onload = () => read(String(r.result || ''), f.name);
    r.onerror = () => setState({ text: 'Die Datei konnte nicht gelesen werden.', kind: 'bad' });
    r.readAsText(f);
    ev.target.value = '';
  };

  const run = ev => {
    ev.preventDefault();
    if (!raw || !name.trim()) return;
    const incoming = pgnGamesFor(raw, name);
    if (!incoming.length) {
      setState({ text: `In keiner Partie spielt „${name.trim()}“ mit. Prüfe die Schreibweise des Namens.`, kind: 'bad' });
      return;
    }
    let added = 0;
    let total = 0;
    update(cur => {
      const m = mergeGames(cur.games, incoming);
      added = m.added;
      total = m.games.length;
      return { games: m.games, accounts: { ...cur.accounts, pgn: name.trim() } };
    });
    const extra = [incoming.notMine ? `${incoming.notMine} ohne „${name.trim()}“` : '', incoming.skipped ? `${incoming.skipped} aus einer anderen Startstellung oder ohne Züge` : '']
      .filter(Boolean)
      .join(', ');
    setState({ text: `${incoming.length} Partien übernommen, davon ${added} neu.${extra ? ` Übersprungen: ${extra}.` : ''} Insgesamt gespeichert: ${total}.`, kind: 'ok' });
    setRaw(null);
    setText('');
    setPaste(false);
  };

  return html`<form class="card pgn-import" onSubmit=${run}>
    <h2>PGN-Datei</h2>
    <p class="muted small">Für Partien am Brett, z. B. aus ChessBase exportiert. Eine Datei kann viele Partien enthalten.</p>
    <div class="row">
      <label class="btn">Datei auswählen<input type="file" accept=".pgn,.txt,application/x-chess-pgn,text/plain" onChange=${onFile} hidden /></label>
      <button type="button" class="link" onClick=${() => setPaste(!paste)}>${paste ? 'Kein Text' : 'oder Text einfügen'}</button>
    </div>
    ${paste && html`<textarea rows="5" placeholder="PGN hier einfügen" value=${text} onInput=${e => setText(e.target.value)} spellcheck=${false}></textarea>
      <button type="button" class="btn small" disabled=${!text.trim()} onClick=${() => read(text, 'eingefügter Text')}>Text lesen</button>`}
    ${raw && html`<div class="muted small">${file}: ${raw.length} Partien gefunden</div>
      <label>Dein Name in den Partien
        <input type="text" list="pgn-names" value=${name} onInput=${e => setName(e.target.value)} autocomplete="off" spellcheck=${false} />
        <datalist id="pgn-names">${names.slice(0, 20).map(x => html`<option value=${x.name}>${x.n} Partien</option>`)}</datalist>
      </label>
      <button class="btn primary" type="submit" disabled=${!name.trim()}>Partien übernehmen</button>`}
    ${state.text && html`<div class=${`msg ${state.kind}`}>${state.text}</div>`}
  </form>`;
}

function Importer({ src, db, update }) {
  const cfg = SOURCES[src];
  const [user, setUser] = useState(db.accounts[src] || '');
  const [max, setMax] = useState(100);
  const [state, setState] = useState({ busy: false, text: '', kind: '' });

  const run = async ev => {
    ev.preventDefault();
    if (!user.trim()) return;
    setState({ busy: true, text: 'Lade Partien …', kind: 'info' });
    try {
      const incoming = await cfg.fetch(user, max, count => setState({ busy: true, text: `${count} Partien geladen …`, kind: 'info' }));
      let added = 0;
      let total = 0;
      update(cur => {
        const m = mergeGames(cur.games, incoming);
        added = m.added;
        total = m.games.length;
        return { games: m.games, accounts: { ...cur.accounts, [src]: user.trim() } };
      });
      const skipped = incoming.skipped ? ` ${incoming.skipped} übersprungen (Schachvarianten wie Chess960 oder ohne Züge).` : '';
      setState({ busy: false, text: `${incoming.length} Partien geladen, davon ${added} neu.${skipped} Insgesamt gespeichert: ${total} (aus allen bisherigen Importen).`, kind: 'ok' });
    } catch (err) {
      const text = err instanceof TypeError ? 'Verbindung fehlgeschlagen – bitte Internetverbindung prüfen.' : err.message;
      setState({ busy: false, text, kind: 'bad' });
    }
  };

  return html`<form class="card" onSubmit=${run}>
    <h2>${cfg.title}</h2>
    <label>Benutzername
      <input type="text" value=${user} onInput=${e => setUser(e.target.value)} placeholder=${cfg.placeholder} autocomplete="off" spellcheck=${false} />
    </label>
    <label>Anzahl der letzten Partien
      <select value=${max} onChange=${e => setMax(+e.target.value)}>
        ${[50, 100, 200, 500, 1000, 100000].map(v => html`<option value=${v}>${v === 100000 ? 'Alle' : v}</option>`)}
      </select>
    </label>
    <button class="btn primary" type="submit" disabled=${state.busy || !user.trim()}>${state.busy ? 'Lädt …' : 'Partien importieren'}</button>
    ${state.text && html`<div class=${`msg ${state.kind}`}>${state.text}</div>`}
  </form>`;
}
