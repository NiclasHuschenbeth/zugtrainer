import { html, useEffect, useMemo, useReducer, useRef, useState } from 'preact';
import { de } from '../lib/repertoire.js';
import { chessgroundDests } from 'chessops/compat.js';
import { makeSan } from 'chessops/san.js';
import { parseSquare } from 'chessops/util.js';
import { derived, epdOf, moveLabel, moveText, posFromFen, turnOf, whiteLabel } from '../lib/repertoire.js';
import { buildTasks, scopeOf } from '../lib/srs.js';
import { sounds } from '../lib/sound.js';
import { Board } from './board.js';

/**
 * Ablauf einer Sitzung. Pro Aufgabe (Variante):
 *  learn:  Durchgang "teach" (neue Züge werden mit Pfeil gezeigt und nachgespielt),
 *          danach Durchgang "quiz" (dieselben Züge ohne Hilfe).
 *  review / practice: nur "quiz".
 * Gegnerzüge und nicht abgefragte eigene Züge werden automatisch gespielt.
 */
/** Faktor für alle automatischen Pausen (Einstellung „Tempo der vorgespielten Züge“). */
export const TEMPO = { slow: 2.5, normal: 1, fast: 0.5 };

/** Erklärungstexte beim Training: anhalten bis „Weiter“ (Standard), kurz zeigen (Lesezeit nach Länge) oder aus. */
export const explainOf = s => (s.explain === 'short' || s.explain === 'off' ? s.explain : 'pause');

class Engine {
  constructor(o) {
    Object.assign(this, o);
    this.timers = new Set();
    this.taskNo = 0;
    this.stats = { ok: 0, bad: 0 };
    this.missed = new Map(); // Schlüssel -> { line, i } der verpassten Züge
    this.phase = 'idle';
    this.message = null;
    this.shown = 0;
    this.waiting = false;
    this.peek = null; // Rückblick: Index des angezeigten früheren Zugs (-1 = Ausgangsstellung), sonst null
  }

  later(fn, ms) {
    const tempo = TEMPO[this.opts().tempo] || 1; // Tempo der vorgespielten Züge
    const t = setTimeout(() => {
      this.timers.delete(t);
      if (!this.dead) fn();
    }, ms * tempo);
    this.timers.add(t);
  }

  destroy() {
    this.dead = true;
    this.timers.forEach(clearTimeout);
  }

  get line() {
    return this.tasks[this.taskNo].line;
  }

  fenBefore(i) {
    return i === 0 ? this.line.startFen : this.line.nodes[i - 1].fen;
  }

  start() {
    if (!this.tasks.length) {
      this.phase = 'finished';
      this.onChange();
      return;
    }
    this.startTask();
  }

  startTask() {
    const t = this.tasks[this.taskNo];
    this.ask = new Set(t.ask);
    this.first = Math.min(...t.ask);
    this.last = Math.max(...t.ask);
    this.graded = false;
    this.message = null;
    this.startPass(this.mode === 'learn' && this.opts().teach ? 'teach' : 'quiz');
  }

  sound(name) {
    if (this.opts().sound) sounds[name]();
  }

  startPass(kind) {
    this.phase = kind;
    this.errors = new Set();
    this.waiting = false;
    this.paused = false;
    this.peek = null;
    const start = kind === 'teach' ? 0 : Math.max(0, this.first - 1);
    this.i = start;
    this.shown = start;
    this.showPosition(start, false);
    this.cg.setAutoShapes([]);
    this.onChange();
    this.later(() => this.step(), 600);
  }

  /** Stellung vor Zug i anzeigen. */
  showPosition(i, movable) {
    const fen = this.fenBefore(i);
    const prev = i > 0 ? this.line.nodes[i - 1] : null;
    const pos = posFromFen(fen);
    this.cg.set({
      fen,
      turnColor: turnOf(fen),
      lastMove: prev ? [prev.from, prev.to] : undefined,
      check: pos.isCheck(),
      movable: { color: movable ? this.rep.color : undefined, dests: movable ? chessgroundDests(pos) : new Map() },
    });
  }

  playNode(i) {
    const n = this.line.nodes[i];
    this.cg.set({
      fen: n.fen,
      turnColor: turnOf(n.fen),
      lastMove: [n.from, n.to],
      check: posFromFen(n.fen).isCheck(),
      movable: { color: undefined, dests: new Map() },
    });
    this.cg.setAutoShapes(this.phase === 'teach' ? n.shapes || [] : []);
    this.shown = i + 1;
  }

  hintShape() {
    const n = this.line.nodes[this.i];
    return [{ orig: n.from, dest: n.to, brush: 'green' }];
  }

  /** Darf der Kommentar zu Zug idx jetzt gezeigt werden? Nicht, wenn direkt danach abgefragt wird (er könnte die Antwort verraten). */
  commentVisible(idx) {
    const n = this.line.nodes[idx];
    if (!n || !n.comment || explainOf(this.opts()) === 'off') return false;
    return !(this.phase === 'quiz' && idx + 1 === this.i && this.ask.has(this.i));
  }

  /**
   * Kommentar zum Gegnerzug, der vor einer Abfrage verborgen blieb (er könnte die Antwort verraten).
   * Nach dem abgefragten Zug idx wird er nachgereicht.
   */
  hiddenBefore(idx) {
    if (this.phase !== 'quiz' || !this.ask.has(idx) || idx < 1 || explainOf(this.opts()) === 'off') return '';
    return this.line.nodes[idx - 1].comment || '';
  }

  /** Nach einem gezeigten Zug weitermachen: bei Erklärungstext länger warten oder anhalten. */
  continueAfter(idx, base) {
    const extra = this.hiddenBefore(idx);
    if (!this.commentVisible(idx) && !extra) return this.later(() => this.step(), base);
    if (explainOf(this.opts()) === 'pause') {
      this.paused = true;
      this.onChange();
      return;
    }
    const len = (this.commentVisible(idx) ? this.line.nodes[idx].comment.length : 0) + extra.length;
    this.later(() => this.step(), Math.max(base, Math.min(10000, 1500 + 45 * len)));
  }

  /** Nach dem Anhalten bei einem Erklärungstext weiter. */
  resume() {
    if (!this.paused) return;
    if (this.peek !== null) this.leavePeek();
    this.paused = false;
    this.onChange();
    this.later(() => this.step(), 150);
  }

  /** Rückblick möglich? Nur wenn der Trainer gerade wartet (Abfrage, Erklärung, Variante fertig). */
  canBack() {
    const idle = this.waiting || this.paused || this.phase === 'lineDone';
    const top = this.peek === null ? this.shown - 1 : this.peek;
    return idle && top >= 0;
  }

  /** Einen Zug zurück: frühere Stellung mit ihrem Kommentar ansehen (ohne Bewertung, nur zum Nachlesen). */
  back() {
    if (!this.canBack()) return;
    this.peek = (this.peek === null ? this.shown - 1 : this.peek) - 1;
    const n = this.peek >= 0 ? this.line.nodes[this.peek] : null;
    const fen = n ? n.fen : this.line.startFen;
    this.cg.set({
      fen,
      turnColor: turnOf(fen),
      lastMove: n ? [n.from, n.to] : undefined,
      check: posFromFen(fen).isCheck(),
      movable: { color: undefined, dests: new Map() },
    });
    this.cg.setAutoShapes(n && n.shapes ? n.shapes : []);
    this.onChange();
  }

  /** Rückblick beenden: zurück zur aktuellen Stellung. */
  leavePeek() {
    if (this.peek === null) return;
    this.peek = null;
    if (this.waiting) {
      this.showPosition(this.i, true);
      this.cg.setAutoShapes(this.phase === 'teach' ? this.hintShape() : this.hinted ? this.pieceShape() : []);
    } else if (this.shown > 0) {
      const n = this.line.nodes[this.shown - 1];
      this.cg.set({ fen: n.fen, turnColor: turnOf(n.fen), lastMove: [n.from, n.to], check: posFromFen(n.fen).isCheck(), movable: { color: undefined, dests: new Map() } });
      this.cg.setAutoShapes([]);
    } else {
      this.showPosition(0, false);
    }
    this.onChange();
  }

  /** Nur die Figur markieren, die zieht. */
  pieceShape() {
    return [{ orig: this.line.nodes[this.i].from, brush: 'green' }];
  }

  step() {
    if (this.i > this.last) return this.passDone();
    if (this.ask.has(this.i)) {
      this.waiting = true;
      this.hinted = false;
      this.showPosition(this.i, true);
      this.cg.setAutoShapes(this.phase === 'teach' ? this.hintShape() : []);
      this.onChange();
    } else {
      this.playNode(this.i);
      this.i++;
      this.onChange();
      this.continueAfter(this.i - 1, this.phase === 'teach' ? 700 : 500);
    }
  }

  onUserMove(orig, dest) {
    if (!this.waiting || this.peek !== null) return;
    const i = this.i;
    const node = this.line.nodes[i];
    const fen = this.fenBefore(i);
    const pos = posFromFen(fen);
    const move = { from: parseSquare(orig), to: parseSquare(dest) };
    const piece = pos.board.get(move.from);
    if (piece && piece.role === 'pawn' && (move.to >> 3 === 0 || move.to >> 3 === 7)) {
      move.promotion = node.promotion && node.from === orig && node.to === dest ? node.promotion : 'queen';
    }
    const san = makeSan(pos, move);
    this.waiting = false;

    if (san === node.san) {
      if (this.phase === 'quiz' && !this.errors.has(i)) this.stats.ok++;
      this.message = { kind: 'ok', text: `${moveText(fen, san)} – richtig!` };
      this.sound('ok');
      this.playNode(i);
      this.i++;
      this.onChange();
      this.continueAfter(i, 450);
      return;
    }

    const known = this.index.get(epdOf(fen));
    const alt = known && known.has(san);
    if (alt) {
      this.message = { kind: 'info', text: `${moveText(fen, san)} steht auch im Repertoire – hier ist aber ein anderer Zug gesucht.` };
    } else {
      this.message = { kind: 'bad', text: `${moveText(fen, san)} ist nicht der Repertoirezug.` };
      this.sound('bad');
      if (this.phase === 'quiz') this.markError();
    }
    this.onChange();
    this.later(() => {
      this.showPosition(i, true);
      this.cg.setAutoShapes(this.phase === 'teach' ? this.hintShape() : this.hinted ? this.pieceShape() : []);
      this.waiting = true;
      this.onChange();
    }, 400);
  }

  markError() {
    if (!this.errors.has(this.i)) {
      this.errors.add(this.i);
      this.stats.bad++;
      const key = this.line.keys[this.i];
      if (key && !this.missed.has(key)) this.missed.set(key, { line: this.line, i: this.i });
    }
  }

  hint() {
    if (!this.waiting || this.phase !== 'quiz' || this.peek !== null) return;
    this.markError();
    this.hinted = true;
    this.message = { kind: 'info', text: 'Tipp: Die markierte Figur zieht.' };
    this.cg.setAutoShapes(this.pieceShape());
    this.onChange();
  }

  /** Lösung: der Zug wird vorgespielt (zählt als Fehler). */
  solve() {
    if (!this.waiting || this.phase !== 'quiz' || this.peek !== null) return;
    this.markError();
    this.waiting = false;
    const n = this.line.nodes[this.i];
    this.message = { kind: 'info', text: `Lösung: ${moveText(this.fenBefore(this.i), n.san)}` };
    this.playNode(this.i);
    this.cg.setAutoShapes(n.shapes || []);
    this.i++;
    this.onChange();
    this.continueAfter(this.i - 1, 1400);
  }

  passDone() {
    if (this.phase === 'teach') {
      this.message = { kind: 'info', text: 'Gut! Jetzt dieselben Züge aus dem Gedächtnis.' };
      this.onChange();
      this.later(() => this.startPass('quiz'), 1200);
      return;
    }
    if (!this.graded) {
      this.graded = true;
      for (const idx of this.ask) this.onGrade(this.line.keys[idx], !this.errors.has(idx));
    }
    this.lineOk = this.errors.size === 0;
    if (this.lineOk) this.sound('done');
    this.phase = 'lineDone';
    this.message = null;
    this.onChange();
  }

  repeat() {
    this.peek = null;
    this.message = null;
    this.startPass('quiz');
  }

  next() {
    this.peek = null;
    if (this.taskNo + 1 < this.tasks.length) {
      this.taskNo++;
      this.startTask();
    } else {
      this.phase = 'finished';
      this.onChange();
    }
  }
}

const MODE_TITLE = { learn: 'Lernen', review: 'Wiederholen', practice: 'Üben' };

export function Trainer({ rep, progress, mode, chapter, focusKey, visits, settings, setSettings, onGrade, onExit, onMore, onDone, onPractice, redo }) {
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const d = derived(rep);
  const tasks = useMemo(() => buildTasks(rep, progress, mode, { chapter, key: focusKey, visits, depth: settings.depth || 0, from: settings.from || 1, ranges: (settings.ranges || {})[rep.id] || null, alts: !!settings.alts, scope: scopeOf(settings, rep) }), []);
  const [, force] = useReducer(x => x + 1, 0);
  const eng = useRef(null);
  // Umschalten von „Neue Züge erst vorspielen“ wirkt erst ab der nächsten Variante: kurz sagen (bis dahin sichtbar)
  const [teachNote, setTeachNote] = useState(null); // Variantennummer beim Umschalten
  const [gear, setGear] = useState(false); // Rädchen: Erklärungen + Tempo
  const gradeRef = useRef(onGrade);
  gradeRef.current = onGrade;

  const onReady = cg => {
    const e = new Engine({
      cg,
      rep,
      tasks,
      mode,
      index: d.index,
      opts: () => settingsRef.current,
      onChange: force,
      onGrade: (key, ok) => mode !== 'practice' && gradeRef.current(key, ok),
    });
    eng.current = e;
    e.start();
  };

  useEffect(() => () => eng.current && eng.current.destroy(), []);
  const reported = useRef(false);
  useEffect(() => {
    if (!reported.current && eng.current && eng.current.phase === 'finished') {
      reported.current = true;
      if (onDone) onDone(eng.current.stats);
    }
  });
  useEffect(() => {
    const h = ev => {
      const e = eng.current;
      if (!e || (ev.key !== 'Enter' && ev.key !== ' ') || /^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test((ev.target && ev.target.tagName) || '')) return;
      if (e.peek !== null && !e.paused) {
        ev.preventDefault();
        e.leavePeek();
      } else if (e.paused) {
        ev.preventDefault();
        e.resume();
      } else if (e.phase === 'lineDone') {
        ev.preventDefault();
        e.next();
      }
    };
    window.addEventListener('keydown', h);
    // Pfeil nach links: einen Zug zurückblicken
    const arrows = ev => {
      const e = eng.current;
      if (!e || ev.key !== 'ArrowLeft' || /^(INPUT|SELECT|TEXTAREA)$/.test((ev.target && ev.target.tagName) || '')) return;
      ev.preventDefault();
      e.back();
    };
    window.addEventListener('keydown', arrows);
    return () => {
      window.removeEventListener('keydown', h);
      window.removeEventListener('keydown', arrows);
    };
  }, []);

  if (!tasks.length) {
    return html`<div class="card center">
      <h2>${MODE_TITLE[mode]}: ${rep.name}</h2>
      <p>${mode === 'learn' ? settings.depth || (settings.from || 1) > 1 ? 'Im gewählten Zugbereich ist hier alles gelernt. Erweitere den Bereich, um weiterzumachen.' : 'Hier gibt es keine neuen Züge mehr – alles gelernt!' : mode === 'review' ? 'Im Moment ist nichts fällig.' : 'Diese Variante wurde im Repertoire nicht gefunden.'}</p>
      <button class="btn primary" onClick=${onExit}>Zurück zur Übersicht</button>
    </div>`;
  }

  const e = eng.current;
  const finished = e && e.phase === 'finished';
  const line = e && !finished ? e.line : tasks[0].line;
  const taskNo = e ? e.taskNo : 0;
  const done = finished ? tasks.length : taskNo + (e && e.phase === 'lineDone' ? 1 : 0);

  return html`<div class="trainer">
    <div class="trainer-board">
      <${Board} orientation=${rep.color} onReady=${onReady} onMove=${(o, t) => eng.current && eng.current.onUserMove(o, t)} />
    </div>
    <div class="trainer-side card">
      <div class="trainer-head">
        <div>
          <div class="eyebrow">${MODE_TITLE[mode]} · ${rep.name}</div>
          <h2>${rep.chapters[line.chapter].name}</h2>
          ${rep.videos && rep.videos[rep.chapters[line.chapter].name] && html`<a class="btn ghost small" href=${rep.videos[rep.chapters[line.chapter].name]} target="_blank" rel="noopener">▶ Video zum Kapitel</a>`}
        </div>
        <button class="btn ghost small" onClick=${onExit}>Beenden</button>
      </div>
      <div class="progress"><div style=${{ width: `${(done / tasks.length) * 100}%` }}></div></div>
      <div class="muted small">
        ${Array.isArray(focusKey) ? 'Stellung' : 'Variante'} ${Math.min(taskNo + 1, tasks.length)} von ${tasks.length}
        ${mode === 'learn' && visits && visits.size > 0 && ' · häufigste Varianten aus deinen Partien zuerst'}
        ${Array.isArray(focusKey) && (redo ? ' · deine Fehler aus der letzten Sitzung' : ' · hier bist du in deinen Partien abgewichen')}
      </div>

      ${finished
        ? html`<div class="finish">
            <h3>Sitzung beendet</h3>
            <${Result} e=${e} />
            <div class="row">
              ${e.missed.size > 0 && onPractice && html`<button class="btn accent" onClick=${() => onPractice([...e.missed.keys()])}>Fehler nochmal üben (${e.missed.size})</button>`}
              ${mode === 'learn' && html`<button class="btn primary" onClick=${onMore}>Weiter lernen</button>`}
              <button class="btn" onClick=${onExit}>Zurück zur Übersicht</button>
            </div>
          </div>`
        : html`<${Status} e=${e} rep=${rep} />
            <${MoveList} e=${e} line=${line} />
            <div class="row trainer-actions">
              ${e && html`<button class="btn small" disabled=${!e.canBack()} onClick=${() => e.back()} title="Einen Zug zurück, um Stellung und Erklärung nachzulesen (Pfeiltaste links)">← Zurück</button>`}
              ${e && e.peek !== null && html`<button class="btn small primary" onClick=${() => e.leavePeek()}>Zur aktuellen Stellung ⏎</button>`}
              ${e && e.phase === 'quiz' && e.peek === null && html`
                <button class="btn small" disabled=${!e.waiting} onClick=${() => e.hint()}>💡 Tipp</button>
                <button class="btn small" disabled=${!e.waiting} onClick=${() => e.solve()}>Lösung zeigen</button>`}
              ${e && e.phase === 'lineDone' && html`
                <button class="btn primary" onClick=${() => e.next()}>Weiter ⏎</button>
                <button class="btn" onClick=${() => e.repeat()}>Variante nochmal</button>`}
            </div>`}
      <div class="row toggles">
        ${mode === 'learn' && html`<label class="check" title="Aus: Du wirst sofort abgefragt und nutzt Tipp oder Lösung, wenn du einen Zug nicht kennst. Gilt ab der nächsten Variante.">
          <input type="checkbox" checked=${settings.teach} onChange=${ev => { setSettings({ teach: ev.target.checked }); setTeachNote(e ? e.taskNo : 0); }} /> Neue Züge erst vorspielen
        </label>`}
        ${mode === 'learn' && teachNote !== null && e && e.taskNo === teachNote && !finished && html`<span class="msg info small teach-note">${settings.teach ? 'Vorspielen ist an' : 'Vorspielen ist aus'} – gilt ab der nächsten Variante.</span>`}
        <label class="check"><input type="checkbox" checked=${settings.sound} onChange=${ev => setSettings({ sound: ev.target.checked })} /> Ton</label>
        <button class=${`btn ghost small gear-btn ${gear ? 'on' : ''}`} aria-expanded=${gear} title="Erklärungen und Tempo" onClick=${() => setGear(!gear)}>⚙ Ablauf</button>
      </div>
      ${gear && html`<${PlaySettings} settings=${settings} setSettings=${setSettings} />`}
    </div>
  </div>`;
}

/** Erklärungstexte und Tempo, aufklappbar unter dem Rädchen im Training (gleiche Einstellungen wie unter „Brett“). */
export function PlaySettings({ settings, setSettings }) {
  return html`<div class="play-settings stack tight">
    <label class="field">Erklärungstexte
      <select value=${explainOf(settings)} onChange=${ev => setSettings({ explain: ev.target.value })}>
        <option value="pause">Anhalten, bis ich „Weiter“ drücke</option>
        <option value="short">Kurz zeigen (Zeit je nach Länge)</option>
        <option value="off">Nicht zeigen</option>
      </select>
    </label>
    <label class="field">Tempo der vorgespielten Züge
      <select value=${settings.tempo || 'normal'} onChange=${ev => setSettings({ tempo: ev.target.value })}>
        <option value="slow">Langsam</option>
        <option value="normal">Normal</option>
        <option value="fast">Schnell</option>
      </select>
    </label>
    <div class="muted small">Gilt beim Lernen, Wiederholen und Üben. Alle Erklärungen findest du auch im Repertoire beim Durchklicken der Varianten.</div>
  </div>`;
}

function Result({ e }) {
  const { ok, bad } = e.stats;
  const total = ok + bad;
  const pct = total ? Math.round((ok / total) * 100) : 0;
  const missed = [...e.missed.values()];
  return html`<div class="result">
    <div class="result-nums">
      <div><b class="ok">${ok}</b><span>richtig</span></div>
      <div><b class="bad">${bad}</b><span>${bad === 1 ? 'falsch' : 'falsch'}</span></div>
      ${total > 0 && html`<div><b>${pct} %</b><span>von ${total} Abfragen</span></div>`}
    </div>
    ${missed.length > 0 && html`<div>
      <div class="small muted">Das hast du verpasst:</div>
      <ul class="missed">
        ${missed.map(m => {
          const before = m.i ? m.line.nodes[m.i - 1].fen : m.line.startFen;
          return html`<li><b>${moveText(before, m.line.nodes[m.i].san)}</b></li>`;
        })}
      </ul>
    </div>`}
  </div>`;
}

function Status({ e, rep }) {
  if (!e) return null;
  let prompt;
  if (e.peek !== null) {
    prompt = html`<div class="msg info">Rückblick: Hier kannst du frühere Züge und Erklärungen nachlesen. Danach geht es an derselben Stelle weiter.</div>`;
    return html`<div class="status">${prompt}</div>`;
  }
  if (e.phase === 'lineDone') {
    prompt = e.lineOk
      ? html`<div class="msg ok">Variante fehlerfrei gespielt.</div>`
      : html`<div class="msg bad">Variante mit Fehlern – sie kommt bald wieder dran.</div>`;
  } else if (e.paused) {
    prompt = html`<div class="msg info explain-wait">
      <span>Lies die Erklärung in Ruhe.</span>
      <button class="btn primary small" onClick=${() => e.resume()}>Weiter ⏎</button>
    </div>`;
  } else if (e.waiting && e.phase === 'teach') {
    const n = e.line.nodes[e.i];
    prompt = html`<div class="msg teach">
      <div>Neuer Zug: spiele <b>${moveText(e.fenBefore(e.i), n.san)}${n.glyph || ''}</b></div>
      ${n.comment && explainOf(e.opts()) !== 'off' && html`<p>${n.comment}</p>`}
    </div>`;
  } else if (e.waiting) {
    prompt = html`<div class="msg ask">Du bist am Zug (${rep.color === 'white' ? 'Weiß' : 'Schwarz'}). Was ist der Repertoirezug?</div>`;
  } else {
    prompt = html`<div class="msg idle">…</div>`;
  }
  return html`<div class="status">
    ${prompt}
    ${e.message && e.phase !== 'lineDone' && html`<div class=${`msg ${e.message.kind}`}>${e.message.text}</div>`}
  </div>`;
}

/**
 * Nur der zuletzt gespielte Zug mit seinem Kommentar (keine ganze Zugliste: Kommentare weiter vorn könnten
 * spätere Züge verraten). Folgt auf den Gegnerzug direkt eine Abfrage, bleibt sein Kommentar verborgen
 * (er kann den gesuchten Zug nennen).
 */
function MoveList({ e, line }) {
  if (e && e.peek !== null) {
    if (e.peek < 0) return html`<div class="movelist last-only"><div class="small muted">Rückblick</div><span class="muted">Ausgangsstellung</span></div>`;
    const p = line.nodes[e.peek];
    const pb = e.peek ? line.nodes[e.peek - 1].fen : line.startFen;
    return html`<div class="movelist last-only">
      <div class="small muted">Rückblick</div>
      <b class="mv-last">${moveText(pb, p.san)}${p.glyph || ''}</b>
      ${e.commentVisible(e.peek) && html`<p class="cm">${p.comment}</p>`}
    </div>`;
  }
  const shown = e ? e.shown : 0;
  if (!shown) return html`<div class="movelist last-only"><span class="muted">Grundstellung</span></div>`;
  const i = shown - 1;
  const n = line.nodes[i];
  const before = i ? line.nodes[i - 1].fen : line.startFen;
  // Kommentar nur, wenn er nichts verrät: wird gleich danach abgefragt, gar nicht erst zeigen (sonst flackert er kurz auf)
  const show = e ? e.commentVisible(i) : !!n.comment;
  // Nach einer Abfrage: den vorher verborgenen Kommentar zum Gegnerzug nachreichen
  const extra = e && i > 0 && !e.waiting ? e.hiddenBefore(i) : '';
  return html`<div class="movelist last-only">
    ${extra && html`<div class="small muted">Zu ${moveText(i > 1 ? line.nodes[i - 2].fen : line.startFen, line.nodes[i - 1].san)}</div>
      <p class=${`cm ${e && e.paused ? 'cm-hl' : ''}`}>${extra}</p>`}
    <div class="small muted">Letzter Zug</div>
    <b class="mv-last">${moveText(before, n.san)}${n.glyph || ''}</b>
    ${show && html`<p class=${`cm ${e && e.paused ? 'cm-hl' : ''}`}>${n.comment}</p>`}
  </div>`;
}
