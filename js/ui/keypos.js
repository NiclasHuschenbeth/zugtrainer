import { html, useEffect, useMemo, useRef, useState } from 'preact';
import { chessgroundDests } from 'chessops/compat.js';
import { makeSan } from 'chessops/san.js';
import { parseSquare } from 'chessops/util.js';
import { moveText, posFromFen, turnOf } from '../lib/repertoire.js';
import { buildKeyTasks, keyScopeOf } from '../lib/srs.js';
import { Board } from './board.js';

/**
 * Schlüsselstellungen üben: Stellung zeigen, Nutzer spielt den richtigen Zug.
 * Falscher Zug: noch einmal versuchen (zählt als Fehler). Richtig: Erklärung zur Stellung.
 * Wiederholungsplan wie bei den Varianten, aber als eigene Karten (Schlüssel "K:…").
 * Am Ende: verpasste Stellungen gezielt nochmal üben (ohne neue Bewertung).
 */
export function KeyTrainer({ rep, progress, settings, setSettings, onGrade, onExit, onMore, only, next: nextRep }) {
  const first = useMemo(
    () => buildKeyTasks(rep, progress, { scope: keyScopeOf(settings, rep), size: 0, shuffle: settings.keyShuffle !== false, only }),
    [],
  );
  const cgRef = useRef(null);
  const [tasks, setTasks] = useState(first);
  const [retry, setRetry] = useState(false); // Fehler-Wiederholung: keine neue Bewertung
  const [i, setI] = useState(0);
  const [state, setState] = useState({ phase: 'ask', hinted: false, failed: false, msg: null });
  const [stats, setStats] = useState({ ok: 0, bad: 0 });
  const [missed, setMissed] = useState([]);
  const finished = i >= tasks.length;
  const task = tasks[Math.min(i, tasks.length - 1)];
  const graded = useRef(false);
  const lesson = task && rep.chapters[task.chapter].lesson;

  const show = (t, movable) => {
    const cg = cgRef.current;
    if (!cg) return;
    const pos = posFromFen(t.fen);
    cg.set({
      fen: t.fen,
      turnColor: turnOf(t.fen),
      lastMove: [t.lastFrom, t.lastTo],
      check: pos.isCheck(),
      movable: { color: movable ? rep.color : undefined, dests: movable ? chessgroundDests(pos) : new Map() },
    });
    cg.setAutoShapes([]);
  };

  const onReady = cg => {
    cgRef.current = cg;
    if (tasks.length) show(tasks[0], true);
  };

  const grade = ok => {
    if (graded.current) return;
    graded.current = true;
    if (!retry) onGrade(task.id, ok);
    setStats(s => ({ ok: s.ok + (ok ? 1 : 0), bad: s.bad + (ok ? 0 : 1) }));
    if (!ok && !retry) setMissed(m => [...m, task]);
  };

  // Erklärung: Lösungstext aus dem Kurs, sonst der Kommentar zum richtigen Zug.
  // Der Kommentar zur Stellung selbst kann den Zug verraten, deshalb erst nach der Antwort davor zeigen.
  const explain = () => [task.text, task.solution || task.correct.comment].filter(Boolean).join(' ');

  const reveal = (ok, msg) => {
    const cg = cgRef.current;
    const c = task.correct;
    cg.set({ fen: c.fen, turnColor: turnOf(c.fen), lastMove: [c.from, c.to], movable: { color: undefined, dests: new Map() } });
    cg.setAutoShapes(ok ? [] : [{ orig: c.from, dest: c.to, brush: 'green' }]);
    setState(s => ({ ...s, phase: ok ? 'right' : 'wrong', msg }));
  };

  const onMove = (orig, dest) => {
    if (state.phase !== 'ask' || finished) return;
    const pos = posFromFen(task.fen);
    const move = { from: parseSquare(orig), to: parseSquare(dest) };
    const piece = pos.board.get(move.from);
    if (piece && piece.role === 'pawn' && (move.to >> 3 === 0 || move.to >> 3 === 7)) {
      const c = task.correct;
      move.promotion = c.promotion && c.from === orig && c.to === dest ? c.promotion : 'queen';
    }
    const san = makeSan(pos, move);
    const label = moveText(task.fen, san);
    if (san === task.correct.san) {
      grade(!state.hinted && !state.failed);
      reveal(true, { kind: 'ok', head: `${label} – richtig!`, text: explain() });
      return;
    }
    const alt = task.alts.find(a => a.san === san);
    if (alt) {
      setState(s => ({ ...s, msg: { kind: 'info', head: `${label} steht auch im Repertoire – hier ist aber ein anderer Zug gesucht.`, text: '' } }));
    } else {
      // falsch: Fehler zählen, aber noch einmal versuchen lassen
      setState(s => ({
        ...s,
        failed: true,
        msg: { kind: 'bad', head: `${label} ist nicht der gesuchte Zug.`, text: alt && alt.comment ? alt.comment : '' },
      }));
    }
    setTimeout(() => show(task, true), 450);
  };

  const hint = () => {
    if (state.phase !== 'ask') return;
    setState(s => ({ ...s, hinted: true, msg: { kind: 'info', head: 'Tipp: Die markierte Figur zieht.', text: '' } }));
    cgRef.current.setAutoShapes([{ orig: task.correct.from, brush: 'green' }]);
  };

  const solve = () => {
    if (state.phase !== 'ask') return;
    grade(false);
    reveal(false, { kind: 'info', head: `Lösung: ${moveText(task.fen, task.correct.san)}`, text: explain() });
  };

  const next = () => {
    graded.current = false;
    const n = i + 1;
    setI(n);
    setState({ phase: 'ask', hinted: false, failed: false, msg: null });
    if (n < tasks.length) show(tasks[n], true);
  };

  // Automatisch weiter: nach einer auf Anhieb richtigen Lösung kurz zeigen, dann die nächste Stellung
  useEffect(() => {
    if (!settings.keyAuto || state.phase !== 'right' || state.hinted || state.failed || finished) return;
    const t = setTimeout(next, 900);
    return () => clearTimeout(t);
  }, [state.phase, i, settings.keyAuto]);

  const redoMissed = () => {
    graded.current = false;
    setTasks(missed);
    setRetry(true);
    setMissed([]);
    setStats({ ok: 0, bad: 0 });
    setI(0);
    setState({ phase: 'ask', hinted: false, failed: false, msg: null });
    setTimeout(() => show(missed[0], true), 50);
  };

  if (!tasks.length) {
    return html`<div class="card center">
      <h2>Schlüsselstellungen: ${rep.name}</h2>
      <p>Im Moment ist hier nichts fällig und nichts Neues in der gewählten Auswahl.</p>
      <button class="btn primary" onClick=${onExit}>Zurück zur Übersicht</button>
    </div>`;
  }

  const pct = ((finished ? tasks.length : i + (state.phase === 'ask' ? 0 : 1)) / tasks.length) * 100;
  const total = stats.ok + stats.bad;

  return html`<div class="trainer">
    <div class="trainer-board">
      <${Board} orientation=${rep.color} onReady=${onReady} onMove=${onMove} />
    </div>
    <div class="trainer-side card">
      <div class="trainer-head">
        <div>
          <div class="eyebrow">Schlüsselstellungen${retry ? ' · Fehler nochmal' : ''} · ${rep.name}</div>
          <h2>${finished ? 'Geschafft' : lesson || rep.chapters[task.chapter].name}</h2>
          ${!finished && lesson && html`<div class="muted small">${rep.chapters[task.chapter].name}</div>`}
        </div>
        <button class="btn ghost small" onClick=${onExit}>Beenden</button>
      </div>
      <div class="progress"><div style=${{ width: `${pct}%` }}></div></div>
      <div class="muted small">Stellung ${Math.min(i + 1, tasks.length)} von ${tasks.length}</div>

      ${finished
        ? html`<div class="finish">
            <h3>Sitzung beendet</h3>
            <div class="result">
              <div class="result-nums">
                <div><b class="ok">${stats.ok}</b><span>richtig</span></div>
                <div><b class="bad">${stats.bad}</b><span>falsch</span></div>
                ${total > 0 && html`<div><b>${Math.round((stats.ok / total) * 100)} %</b><span>von ${total} Stellungen</span></div>`}
              </div>
              ${missed.length > 0 && html`<div class="small muted">Das hast du verpasst: ${missed.map(m => moveText(m.fen, m.correct.san)).join(' · ')}</div>`}
            </div>
            <div class="row">
              ${missed.length > 0 && html`<button class="btn accent" onClick=${redoMissed}>Fehler nochmal üben (${missed.length})</button>`}
              ${nextRep && html`<button class="btn primary" onClick=${nextRep.go}>Weiter mit „${nextRep.name}“ (${nextRep.due} fällig)</button>`}
              <button class=${`btn ${nextRep ? '' : 'primary'}`} onClick=${onMore}>Weitere Stellungen</button>
              <button class="btn" onClick=${onExit}>Zurück zur Übersicht</button>
            </div>
          </div>`
        : html`<div class="status">
              ${state.phase === 'ask' && html`<div class="msg ask">Schlüsselstellung: Du bist am Zug (${rep.color === 'white' ? 'Weiß' : 'Schwarz'}). Was spielst du?</div>`}
              ${state.msg && html`<div class=${`msg ${state.msg.kind}`}>
                <div><b>${state.msg.head}</b></div>
                ${state.msg.text && html`<p>${state.msg.text}</p>`}
              </div>`}
            </div>
            <div class="row trainer-actions">
              ${state.phase === 'ask' && html`
                <button class="btn small" onClick=${hint}>💡 Tipp</button>
                <button class="btn small" onClick=${solve}>Lösung zeigen</button>`}
              ${state.phase !== 'ask' && html`<button class="btn primary" onClick=${next}>${i + 1 < tasks.length ? 'Weiter' : 'Fertig'}</button>`}
            </div>`}
      <div class="row toggles">
        <label class="check" title="An: Die Stellungen kommen in zufälliger Reihenfolge. Aus: in der Reihenfolge des Kurses."><input type="checkbox" checked=${settings.keyShuffle !== false} onChange=${ev => setSettings({ keyShuffle: ev.target.checked })} /> Zufällige Reihenfolge</label>
        <label class="check" title="Nach einer auf Anhieb richtigen Lösung geht es nach einem Moment von selbst weiter."><input type="checkbox" checked=${!!settings.keyAuto} onChange=${ev => setSettings({ keyAuto: ev.target.checked })} /> Automatisch weiter</label>
      </div>
      <div class="muted small">
        Zufällige Reihenfolge: gemischt statt in der Reihenfolge des Kurses (gilt ab der nächsten Sitzung).
        Automatisch weiter: Nach einer richtigen Lösung kommt gleich die nächste Stellung, die Erklärung siehst du dann nur kurz.
      </div>
    </div>
  </div>`;
}
