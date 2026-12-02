// „Lücken finden“: Wo fehlt meinem Repertoire etwas?
// Reiter 1 – aus den eigenen Partien (Abweichungen, fehlende Gegnerzüge, Eröffnungsstatistik).
// Reiter 2 – aus der Datenbank (häufige Gegnerzüge, die im Repertoire fehlen).
// Je Farbe ein Repertoire: die Weißpartien werden mit dem Weiß-, die Schwarzpartien mit dem Schwarz-Repertoire verglichen.
import { html, useMemo, useState } from 'preact';
import { compare } from '../lib/analysis.js';
import { CompareView } from './compare.js';
import { CoveragePanel } from './editor.js';

const COLORS = ['white', 'black'];
const COLOR_NAME = { white: 'Weiß', black: 'Schwarz' };

export function GapsView({ db, defaultRepId, go, train, setSettings, update, openRep, editAt }) {
  const reps = db.repertoires.filter(r => !r.lock && !r.locked && r.chapters && r.chapters.length);
  const group = color => reps.filter(r => r.color === color);
  const valid = (color, id) => !!id && group(color).some(r => r.id === id);

  // Vorauswahl je Farbe: eigene Wahl (gemerkt, mit dem Konto abgeglichen) > Repertoire, dem die eigenen
  // Partien am weitesten folgen > zuletzt benutztes Repertoire > erstes dieser Farbe.
  const savedOf = color => {
    const c = (db.settings.compare || {})[color];
    if (valid(color, c)) return c;
    return valid(color, db.settings.gapsRep) ? db.settings.gapsRep : null; // frühere Einzel-Auswahl
  };
  const best = useMemo(() => {
    const out = {};
    for (const color of COLORS) out[color] = savedOf(color) ? null : bestMatch(group(color), db.games);
    return out;
  }, []);
  const [chosen, setChosen] = useState(() => {
    const out = {};
    for (const color of COLORS) {
      out[color] = [savedOf(color), best[color], defaultRepId].find(id => valid(color, id)) || (group(color)[0] ? group(color)[0].id : null);
    }
    return out;
  });
  const [auto, setAuto] = useState(() => ({ white: !savedOf('white') && chosen.white === best.white && !!best.white, black: !savedOf('black') && chosen.black === best.black && !!best.black }));
  const gamesAs = color => db.games.filter(g => g.userColor === color).length;
  const [side, setSide] = useState(() => {
    const has = COLORS.filter(c => chosen[c]);
    if (has.length < 2) return has[0] || 'white';
    const def = reps.find(r => r.id === defaultRepId);
    if (!db.games.length && def) return def.color;
    return gamesAs('black') > gamesAs('white') ? 'black' : 'white';
  });
  const [tab, setTab] = useState('games');

  const pick = (color, id) => {
    setChosen({ ...chosen, [color]: id });
    setAuto({ ...auto, [color]: false });
    setSide(color);
    setSettings({ compare: { ...(db.settings.compare || {}), [color]: id } });
  };
  const rep = reps.find(r => r.id === chosen[side]) || null;
  const anyAuto = COLORS.some(c => auto[c]);

  const row = color => {
    const list = group(color);
    return html`<div class=${`gaps-side ${side === color ? 'on' : ''}`} onClick=${() => setSide(color)}>
      <button class=${`pill ${color} side-btn`} aria-pressed=${side === color} title=${`${COLOR_NAME[color]}-Partien anzeigen`}>${COLOR_NAME[color]}</button>
      ${list.length
        ? html`<select aria-label=${`Repertoire für deine ${COLOR_NAME[color]}partien`} value=${chosen[color]} onChange=${e => pick(color, e.target.value)}>
            ${list.map(r => html`<option value=${r.id}>${r.name}</option>`)}
          </select>`
        : html`<span class="muted small">Noch kein ${COLOR_NAME[color]}-Repertoire.</span>`}
      <span class="muted small">${gamesAs(color)} Partien${auto[color] ? ' · automatisch gewählt' : ''}</span>
    </div>`;
  };

  return html`<div class="stack gaps">
    <div>
      <h1>Lücken finden</h1>
      <p class="muted">Hier prüfst du dein Repertoire an der Praxis:</p>
      <ul class="muted gaps-intro">
        <li><b>Aus meinen Partien:</b> Lade deine Partien von Lichess oder Chess.com oder Partien am Brett als PGN-Datei. Du siehst, wo <b>du</b> von deinem Repertoire abgewichen bist, wo dein <b>Gegner</b> etwas gespielt hat, das dein Repertoire nicht behandelt, und wie du in deinen Eröffnungen abschneidest.</li>
        <li><b>Aus der Datenbank:</b> Welche Züge, die in vielen Partien vorkommen, fehlen deinem Repertoire noch?</li>
      </ul>
    </div>
    ${reps.length > 0 && html`<div class="card gaps-rep">
      <b>Verglichen wird mit:</b>
      ${row('white')}
      ${row('black')}
      <div class="muted small">Deine Weißpartien werden mit dem Weiß-Repertoire verglichen, deine Schwarzpartien mit dem Schwarz-Repertoire. Tippe auf eine Farbe, um ihre Auswertung zu sehen.${anyAuto ? ' „Automatisch gewählt“ heißt: Dieses Repertoire passt zu den meisten deiner Partien.' : ''} Der Trainer merkt sich deine Wahl.</div>
    </div>`}
    <div class="tabs">
      <button class=${tab === 'games' ? 'on' : ''} onClick=${() => setTab('games')}>Aus meinen Partien</button>
      <button class=${tab === 'db' ? 'on' : ''} disabled=${!rep} onClick=${() => setTab('db')}>Aus der Datenbank</button>
    </div>
    ${tab === 'games'
      ? html`<${CompareView} key=${side} db=${db} go=${go} train=${train} setSettings=${setSettings} update=${update} openRep=${openRep} fixedRep=${rep} fixedColor=${side} noTitle=${true} />`
      : rep
        ? html`<${CoveragePanel} key=${rep.id} rep=${rep} settings=${db.settings} setSettings=${setSettings} onJump=${(ci, path) => editAt(rep.id, { ci, path })} />`
        : html`<div class="card center muted">Für ${COLOR_NAME[side]} ist noch kein Repertoire vorhanden.</div>`}
  </div>`;
}

/** Repertoire, dem die eigenen Partien am weitesten folgen (Summe der Halbzüge im Repertoire). */
function bestMatch(reps, games) {
  if (!games || !games.length) return null;
  let top = null;
  let topScore = 0;
  for (const r of reps) {
    let score = 0;
    try {
      for (const row of compare(r, games).rows) score += row.res.ply || 0;
    } catch {
      continue;
    }
    if (score > topScore) {
      topScore = score;
      top = r.id;
    }
  }
  return top;
}
