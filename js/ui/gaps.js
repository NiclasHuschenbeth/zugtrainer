// „Lücken finden“: Wo fehlt meinem Repertoire etwas?
// Reiter 1 – aus den eigenen Partien (Abweichungen, fehlende Gegnerzüge, Eröffnungsstatistik).
// Reiter 2 – aus der Datenbank (häufige Gegnerzüge, die im Repertoire fehlen).
import { html, useMemo, useState } from 'preact';
import { compare } from '../lib/analysis.js';
import { CompareView } from './compare.js';
import { CoveragePanel } from './editor.js';

export function GapsView({ db, defaultRepId, go, train, setSettings, update, openRep, editAt }) {
  const reps = db.repertoires.filter(r => !r.lock && !r.locked && r.chapters && r.chapters.length);
  // Vorauswahl: zuletzt hier gewählt (gemerkt, mit dem Konto abgeglichen) > passt zu den meisten eigenen Partien
  // > zuletzt benutztes Repertoire > erstes.
  const saved = db.settings.gapsRep;
  const best = useMemo(() => (reps.some(r => r.id === saved) ? null : bestMatch(reps, db.games)), []);
  const [repId, setRepId] = useState(() => [saved, best, defaultRepId].find(id => id && reps.some(r => r.id === id)) || (reps[0] ? reps[0].id : null));
  const [auto, setAuto] = useState(() => !reps.some(r => r.id === saved) && !!best && best === repId0(saved, best, defaultRepId, reps));
  const [tab, setTab] = useState('games');
  const rep = reps.find(r => r.id === repId) || reps[0] || null;
  const pick = id => {
    setRepId(id);
    setAuto(false);
    const r = reps.find(x => x.id === id);
    // gemerkt für das nächste Mal (gapsRep) und für die Auswertung der Partien je Farbe (compare)
    if (r) setSettings({ gapsRep: r.id, compare: { ...(db.settings.compare || {}), [r.color]: r.id } });
  };
  const group = color => reps.filter(r => r.color === color);

  return html`<div class="stack gaps">
    <div>
      <h1>Lücken finden</h1>
      <p class="muted">Hier prüfst du dein Repertoire an der Praxis:</p>
      <ul class="muted gaps-intro">
        <li><b>Aus meinen Partien:</b> Lade deine Partien von Lichess oder Chess.com. Du siehst, wo <b>du</b> von deinem Repertoire abgewichen bist, wo dein <b>Gegner</b> etwas gespielt hat, das dein Repertoire nicht behandelt, und wie du in deinen Eröffnungen abschneidest.</li>
        <li><b>Aus der Datenbank:</b> Welche Züge, die in vielen Partien vorkommen, fehlen deinem Repertoire noch?</li>
      </ul>
    </div>
    ${rep && html`<div class="card gaps-rep">
      <label for="gaps-rep-sel"><b>Verglichen wird mit:</b></label>
      <select id="gaps-rep-sel" value=${rep.id} onChange=${e => pick(e.target.value)}>
        ${['white', 'black'].map(c => group(c).length > 0 && html`<optgroup label=${c === 'white' ? 'Mit Weiß' : 'Mit Schwarz'}>
          ${group(c).map(r => html`<option value=${r.id}>${r.name}</option>`)}
        </optgroup>`)}
      </select>
      <div class="muted small">${auto
        ? 'Automatisch gewählt: Dieses Repertoire passt zu den meisten deiner Partien. Spielst du ein anderes, wähle es hier aus – der Trainer merkt es sich.'
        : 'Spielst du ein anderes Repertoire, wähle es hier aus. Der Trainer merkt sich deine Wahl.'}</div>
    </div>`}
    <div class="tabs">
      <button class=${tab === 'games' ? 'on' : ''} onClick=${() => setTab('games')}>Aus meinen Partien</button>
      <button class=${tab === 'db' ? 'on' : ''} disabled=${!rep} onClick=${() => setTab('db')}>Aus der Datenbank</button>
    </div>
    ${tab === 'games'
      ? html`<${CompareView} db=${db} go=${go} train=${train} setSettings=${setSettings} update=${update} openRep=${openRep} fixedRep=${rep} noTitle=${true} />`
      : rep && html`<${CoveragePanel} key=${rep.id} rep=${rep} settings=${db.settings} setSettings=${setSettings} onJump=${(ci, path) => editAt(rep.id, { ci, path })} />`}
  </div>`;
}

function repId0(saved, best, def, reps) {
  return [saved, best, def].find(id => id && reps.some(r => r.id === id)) || null;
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
