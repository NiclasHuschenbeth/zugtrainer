import { html, useEffect, useReducer, useRef, useState } from 'preact';
import { de } from '../lib/repertoire.js';
import { chessgroundDests } from 'chessops/compat.js';
import { INITIAL_FEN, makeFen } from 'chessops/fen.js';
import { makeSan, makeSanAndPlay, parseSan } from 'chessops/san.js';
import { normalizeMove } from 'chessops/chess.js';
import { makeUci, parseSquare, parseUci } from 'chessops/util.js';
import { moveKeys, moveLabel, moveText, posFromFen, turnOf, whiteLabel } from '../lib/repertoire.js';
import { downloadPgn, toPgn } from '../lib/pgnexport.js';
import { StockfishEngine, formatScore } from '../lib/engine.js';
import { PRESETS, SPEEDS, explore, masterGamesList, masterMoves, masterPgn, speedKey, startLogin } from '../lib/lichess.js';
import { GAMES_FROM, collectionCount, collectionGames, collectionPgn } from '../lib/collection.js';
import { cdbMoves, cdbQueue, formatCloud } from '../lib/chessdb.js';
import { lineText, scanCoverage } from '../lib/coverage.js';
import { parsePgn, startingPosition } from 'chessops/pgn.js';
import { epdOf, isKeyComment, parseRepertoirePgn } from '../lib/repertoire.js';
import { Board } from './board.js';
import { authorOf, lastKnown, refsAt } from '../lib/reference.js';

const GLYPHS = ['!', '?', '!!', '??', '!?', '?!'];
const POS = [['=', 'ausgeglichen'], ['∞', 'unklar'], ['⩲', 'Weiß steht etwas besser'], ['⩱', 'Schwarz steht etwas besser'], ['±', 'Weiß steht besser'], ['∓', 'Schwarz steht besser'], ['+−', 'Weiß steht auf Gewinn'], ['−+', 'Schwarz steht auf Gewinn']];
const annotated = n => !!(n.comment || (n.shapes && n.shapes.length));

const NARROW = '(max-width: 820px)';
/** Schmaler Bildschirm (Handy)? Dort ist die Zugliste ein eigener Reiter. */
function useNarrow() {
  const [narrow, setNarrow] = useState(() => matchMedia(NARROW).matches);
  useEffect(() => {
    const mq = matchMedia(NARROW);
    const on = () => setNarrow(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return narrow;
}

export function Editor({ rep, at, focus, settings, setSettings, saveRep, onExit, free, onPos, refs = [], ownReps = [], onSaveAs, onOpenRep, onScrim }) {
  const work = useRef(null);
  if (!work.current) work.current = structuredClone(rep);
  const w = work.current;
  const [, force] = useReducer(x => x + 1, 0);
  const [ci, setCi] = useState(at && w.chapters[at.ci] ? at.ci : 0);
  const [path, setPath] = useState(at ? at.path : []);
  const [flipped, setFlipped] = useState(false);
  const orient = flipped ? (w.color === 'white' ? 'black' : 'white') : w.color;
  const [ready, setReady] = useState(false);
  const [best, setBest] = useState(null);
  const [cloudEval, setCloudEval] = useState(null);
  const [promo, setPromo] = useState(null); // Bauernumwandlung: { from, to } wartet auf Figurenwahl
  const [addOpen, setAddOpen] = useState(false);
  const [more, setMore] = useState(false);
  const [fenOpen, setFenOpen] = useState(false);
  const [editNote, setEditNote] = useState(null); // Zug, dessen Kommentar gerade bearbeitet wird (Pfad als Text)
  const narrow = useNarrow();
  const [tab, setTab] = useState(() => (matchMedia(NARROW).matches ? 'moves' : 'overview')); // moves (nur schmal) | overview | engine | cloud | db | refs | games
  const arrows = settings.varArrows !== false;
  const cg = useRef(null);
  const timer = useRef(null);
  const dirty = useRef(false); // nur speichern, wenn wirklich etwas geändert wurde (wichtig für Kurse: "bearbeitet" oder nicht)

  // Änderungen am Arbeitsstand speichern (leicht verzögert, damit Tippen flüssig bleibt)
  const commit = () => {
    force();
    dirty.current = true;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      saveRep({ ...w });
    }, 400);
  };
  useEffect(() => {
    // Seite wird neu geladen oder geschlossen: noch nicht gespeicherte Änderung sofort sichern
    const flush = () => {
      if (!timer.current) return;
      clearTimeout(timer.current);
      timer.current = null;
      saveRep({ ...w });
    };
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      clearTimeout(timer.current);
      if (dirty.current) saveRep({ ...w });
    };
  }, []);

  const chapter = w.chapters[ci];
  const trail = [];
  {
    let kids = chapter.children;
    for (const i of path) {
      if (!kids[i]) break;
      trail.push(kids[i]);
      kids = kids[i].children;
    }
  }
  const node = trail[trail.length - 1] || null;
  const fen = node ? node.fen : chapter.startFen;
  const kids = node ? node.children : chapter.children;
  const siblings = trail.length > 1 ? trail[trail.length - 2].children : chapter.children;

  useEffect(() => {
    const c = cg.current;
    if (!c) return;
    const pos = posFromFen(fen);
    c.set({
      fen,
      orientation: orient,
      turnColor: turnOf(fen),
      lastMove: node ? [node.from, node.to] : undefined,
      check: pos.isCheck(),
      movable: { color: turnOf(fen), dests: chessgroundDests(pos) },
    });
    c.setShapes(node && node.shapes ? node.shapes.map(s => ({ ...s })) : []);
  }, [fen, ready, orient, ci, promo]);

  useEffect(() => {
    if (!cg.current) return;
    const shapes = [];
    if (arrows) kids.forEach((k, i) => shapes.push({ orig: k.from, dest: k.to, brush: i ? 'paleGrey' : 'paleGreen' }));
    if (best && best.fen === fen) shapes.push({ orig: best.from, dest: best.to, brush: 'paleBlue' });
    cg.current.setAutoShapes(shapes);
  }, [best, fen, ready, arrows, kids.length, ci]);

  const playMove = move => {
    const pos = posFromFen(fen);
    if (!move || !pos.isLegal(move)) return;
    const [from, to] = moveKeys(pos, move);
    const next = pos.clone();
    const san = makeSanAndPlay(next, move);
    let idx = kids.findIndex(k => k.san === san);
    if (idx < 0) {
      const n = { san, from, to, fen: makeFen(next.toSetup()), children: [] };
      if (move.promotion) n.promotion = move.promotion;
      kids.push(n);
      idx = kids.length - 1;
      commit();
    }
    setPath([...path.slice(0, trail.length), idx]);
  };

  /** Mehrere Züge hintereinander (Variante der Engine) ab der aktuellen Stellung in die Notation übernehmen. */
  const playLine = ucis => {
    const pos = posFromFen(fen);
    const p = path.slice(0, trail.length);
    let list = kids;
    let changed = false;
    for (const uci of ucis) {
      const move = parseUci(uci);
      if (!move || !pos.isLegal(move)) break;
      const [from, to] = moveKeys(pos, move);
      const san = makeSanAndPlay(pos, move);
      let idx = list.findIndex(k => k.san === san);
      if (idx < 0) {
        const n = { san, from, to, fen: makeFen(pos.toSetup()), children: [] };
        if (move.promotion) n.promotion = move.promotion;
        list.push(n);
        idx = list.length - 1;
        changed = true;
      }
      p.push(idx);
      list = list[idx].children;
    }
    if (changed) commit();
    setPath(p);
  };

  const onBoardMove = (orig, dest) => {
    const pos = posFromFen(fen);
    const move = { from: parseSquare(orig), to: parseSquare(dest) };
    const piece = pos.board.get(move.from);
    if (piece && piece.role === 'pawn' && (move.to >> 3 === 0 || move.to >> 3 === 7)) return setPromo(move);
    playMove(move);
  };
  const choosePromo = role => {
    const move = { ...promo, promotion: role };
    setPromo(null);
    playMove(move);
  };

  const onShapes = shapes => {
    if (!node) return;
    const clean = shapes.map(s => (s.dest ? { orig: s.orig, dest: s.dest, brush: s.brush } : { orig: s.orig, brush: s.brush }));
    if (clean.length) node.shapes = clean;
    else delete node.shapes;
    commit();
  };

  const back = () => setPath(path.slice(0, Math.max(0, trail.length - 1)));
  const forward = () => kids.length && setPath([...path.slice(0, trail.length), 0]);
  const toEnd = () => {
    const p = path.slice(0, trail.length);
    let k = kids;
    while (k.length) {
      p.push(0);
      k = k[0].children;
    }
    setPath(p);
  };

  const keyRef = useRef(null);
  keyRef.current = ev => {
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(ev.target.tagName)) return;
    if (ev.key === 'ArrowLeft') back();
    else if (ev.key === 'ArrowRight') forward();
    else if (ev.key === 'ArrowUp') setPath([]);
    else if (ev.key === 'ArrowDown') toEnd();
    else if (ev.key === 'f' && !ev.ctrlKey && !ev.metaKey) setFlipped(v => !v);
    else return;
    ev.preventDefault();
  };
  useEffect(() => {
    const h = ev => keyRef.current(ev);
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);

  const removeNode = () => {
    if (!node) return;
    siblings.splice(path[trail.length - 1], 1);
    setPath(path.slice(0, trail.length - 1));
    commit();
  };
  const promote = () => {
    const i = path[trail.length - 1];
    if (!node || i === 0) return;
    siblings.splice(i, 1);
    siblings.unshift(node);
    setPath([...path.slice(0, trail.length - 1), 0]);
    commit();
  };
  const setGlyph = g => {
    if (node.glyph === g) delete node.glyph;
    else node.glyph = g;
    commit();
  };
  const setPos = g => {
    if (node.pos === g) delete node.pos;
    else node.pos = g;
    commit();
  };
  const setComment = text => {
    if (text) node.comment = text;
    else delete node.comment;
    commit();
  };
  // Schlüsselstellung: nach einem Gegnerzug, wenn man selbst am Zug ist; Lösung = eigener Hauptzug danach
  const keyAble = node && !free && turnOf(node.fen) === w.color;
  const isKey = node && isKeyComment(node.comment);
  const toggleKey = () => {
    if (isKey) setComment(node.comment.replace(/(^|[.!?]\s+)Schl[üu]e?sselstellung\b\s*[.:!]?\s*/gi, '$1').trim());
    else setComment(node.comment ? `Schlüsselstellung. ${node.comment}` : 'Schlüsselstellung.');
  };

  const addChapters = list => {
    w.chapters.push(...list);
    setCi(w.chapters.length - list.length);
    setPath([]);
    setAddOpen(false);
    commit();
  };

  const engineEval = best && best.fen === fen && (best.cp != null || best.mate != null) ? best : null;
  const ev = engineEval || (cloudEval && cloudEval.fen === fen ? cloudEval : null);
  // Stellung per FEN: im Analyse-Brett ersetzt sie das Brett, im Repertoire wird daraus ein neues Kapitel
  const loadFen = text => {
    const pos = posFromFen(text.trim()); // wirft bei ungültiger FEN
    const startFen = makeFen(pos.toSetup());
    if (free) {
      w.chapters = [{ name: 'Analyse', startFen, children: [] }];
      setCi(0);
      setPath([]);
      commit();
    } else addChapters([{ name: `Kapitel ${w.chapters.length + 1} (FEN)`, startFen, children: [] }]);
  };

  // Analyse-Brett: zuletzt angesehene Stellung merken
  useEffect(() => {
    if (onPos) onPos({ ci, path });
  }, [ci, path]);
  /** PGN-Text ins Analyse-Brett laden (ersetzt die bisherigen Züge). */
  const loadPgnText = text => {
    let chapters = [];
    try {
      chapters = parseRepertoirePgn(text);
    } catch (e) {
      chapters = [];
    }
    if (!chapters.length) return 'In diesem Text wurde keine gültige PGN gefunden.';
    if (w.chapters.some(c => c.children.length) && !confirm('Die PGN ersetzt die Züge, die gerade im Analyse-Brett stehen. Fortfahren?')) return '';
    w.chapters = chapters;
    setCi(0);
    setPath([]);
    commit();
    setMore(false);
    return '';
  };

  const clearAnalysis = () => {
    if (chapter.children.length && !confirm('Alle Züge dieser Analyse löschen und mit der Grundstellung neu beginnen?')) return;
    w.chapters = [{ name: 'Analyse', startFen: INITIAL_FEN, children: [] }];
    setCi(0);
    setPath([]);
    commit();
  };

  const removeChapter = () => {
    if (w.chapters.length < 2 || !confirm(`Kapitel „${chapter.name}“ löschen?`)) return;
    w.chapters.splice(ci, 1);
    setCi(0);
    setPath([]);
    commit();
  };

  // Am Computer wie bei Lichess: Stockfish oben, darunter die Notation, darunter Übersicht & Co. Auf dem Handy ist Stockfish ein Reiter.
  const infoTab = !narrow && (tab === 'moves' || tab === 'engine') ? 'overview' : tab;
  // Am Computer wie bei Lichess: Notation in voller Höhe, Leiste unten; ein Knopf klappt das Fenster auf (nochmal: zu). Zustand wird gemerkt.
  const panelOpen = narrow || settings.edPanel !== false;
  const pickTab = k => {
    if (narrow) return setTab(k);
    if (panelOpen && infoTab === k) return setSettings({ edPanel: false });
    setTab(k);
    if (!panelOpen) setSettings({ edPanel: true });
  };
  const TABS = [['moves', 'Züge'], ['overview', 'Übersicht'], ...(narrow ? [['engine', 'Stockfish']] : []), ['cloud', 'Cloud'], ['db', 'Datenbank'], ...(refs.length ? [['refs', 'Repertoires']] : []), ['games', 'Partien']];
  const enginePanel = html`<${EnginePanel} fen=${fen} enabled=${settings.engine} setEnabled=${v => setSettings({ engine: v })} lines=${Math.min(5, Math.max(1, settings.engineLines || 3))} setLines=${n => setSettings({ engineLines: n })} onPlayLine=${playLine} onBest=${setBest} orientation=${orient} />`;

  // Referenz: Züge aus den anderen Repertoires (Kurse, hochgeladene, eigene) in dieser Stellung
  const refOff = settings.refOff || {};
  const refReps = refs.filter(r => !refOff[r.id]);
  const hits = refsAt(refReps, fen);
  const fens = [chapter.startFen, ...trail.map(n => n.fen)];
  const known = hits.length ? fens.length - 1 : lastKnown(refReps, fens);
  // Die Zeile unter dem Brett nur, wenn die Repertoire-Züge nicht ohnehin in Übersicht oder Reiter „Repertoires“ zu sehen sind
  const boardGames = !narrow; // Partien unter dem Brett (am Handy fehlt dort der Platz: Reiter „Partien“)
  const headInMoves = free && !narrow; // Analyse: „Speichern / Öffnen · Neu“ steht in der Kopfzeile der Notation
  const lastText = known > 0 ? `nach ${moveText(known > 1 ? trail[known - 2].fen : chapter.startFen, trail[known - 1].san)}` : 'ab der Ausgangsstellung';
  const playSan = san => playMove(parseSan(posFromFen(fen), san));

  const head = cls => html`<div class=${cls}>
        <div class="row between">
          ${!headInMoves && html`<b class="ed-title">${free ? 'Analyse' : w.name}</b>`}
          <span class="row">
            ${free
              ? html`<button class=${`btn small ${more ? 'on' : ''}`} aria-expanded=${more} onClick=${() => setMore(!more)} title="Als Repertoire speichern, Repertoire bearbeiten, PGN laden oder herunterladen">Speichern / Öffnen</button>`
              : html`<button class=${`btn small ${more ? 'on' : ''}`} aria-expanded=${more} onClick=${() => setMore(!more)} title="Name, Farbe, Kapitel, PGN-Export">⋯ Mehr</button>`}
            ${free && html`<button class="btn small" onClick=${clearAnalysis} title="Alle Züge löschen und mit der Grundstellung neu beginnen">Neu</button>`}
            ${!free && html`<button class="btn primary small" onClick=${onExit}>Fertig</button>`}
          </span>
        </div>
        ${(!free || w.chapters.length > 1) && html`<select aria-label="Kapitel" value=${ci} onChange=${e => { setCi(+e.target.value); setPath([]); }}>
          ${w.chapters.map((c, i) => html`<option value=${i}>${i + 1}. ${c.name}</option>`)}
        </select>`}
        ${more && free && html`<${AnalyseMenu} w=${w} orient=${orient} ownReps=${ownReps} fen=${fen}
          onSaveAs=${(name, color) => onSaveAs && onSaveAs({ name, color, chapters: structuredClone(w.chapters), at: { ci, path: path.slice(0, trail.length) } })}
          onOpenRep=${id => onOpenRep && onOpenRep(id, fen)}
          onLoadPgn=${loadPgnText} />`}
        ${more && !free && html`<div class="ed-more stack tight">
          ${!free && html`<div class="grid2">
            <label>Name des Repertoires
              <input type="text" value=${w.name} onInput=${e => { w.name = e.target.value || 'Repertoire'; commit(); }} />
            </label>
            <label>Farbe
              <select value=${w.color} onChange=${e => { w.color = e.target.value; commit(); }}>
                <option value="white">Repertoire für Weiß</option>
                <option value="black">Repertoire für Schwarz</option>
              </select>
            </label>
            ${!String(w.id).startsWith('course-') && html`<label>Autor (freiwillig)
              <input type="text" value=${w.author || ''} onInput=${e => { w.author = e.target.value.trim() || undefined; commit(); }} />
            </label>`}
          </div>`}
          <label>Name dieses Kapitels
            <input type="text" value=${chapter.name} onInput=${e => { chapter.name = e.target.value || 'Kapitel'; commit(); }} />
          </label>
          <div class="row">
            <button class="btn small" onClick=${() => setAddOpen(!addOpen)}>+ Kapitel</button>
            <button class="btn small danger" disabled=${w.chapters.length < 2} onClick=${removeChapter}>Kapitel löschen</button>
            <button class="btn small" onClick=${() => downloadPgn(w)}>PGN exportieren</button>
          </div>
          ${addOpen && html`<${ChapterForm} count=${w.chapters.length} onAdd=${addChapters} onCancel=${() => setAddOpen(false)} />`}
          <div class="muted small">Züge gibst du auf dem Brett ein. Ein zweiter Zug in derselben Stellung legt eine Variante an. Pfeile und Markierungen zeichnest du mit der rechten Maustaste.</div>
        </div>`}
      </div>`;
  return html`<div class=${`editor v2 ${free ? 'free' : ''} ${boardGames ? 'with-games' : ''}`}>
    <div class="editor-board">
      <div class="boardrow">
        <${EvalBar} ev=${ev} whiteBelow=${orient === 'white'} />
        <${Board} orientation=${orient} onReady=${c => { cg.current = c; setReady(true); }} onMove=${onBoardMove} onShapes=${onShapes} />
      </div>
      ${promo && html`<div class="row promo">
        <b>Umwandeln in:</b>
        ${[['queen', 'Dame'], ['rook', 'Turm'], ['bishop', 'Läufer'], ['knight', 'Springer']].map(([r, t]) => html`<button class="btn small" onClick=${() => choosePromo(r)}>${t}</button>`)}
        <button class="btn small ghost" onClick=${() => setPromo(null)}>Abbrechen</button>
      </div>`}
      <div class="nav-wrap">
      <div class="row nav">
        <button class="btn small" onClick=${() => setPath([])} title="Zum Anfang (↑)">⏮</button>
        <button class="btn small" onClick=${back} title="Zug zurück (←)">◀</button>
        <button class="btn small" onClick=${forward} title="Zug vor (→)">▶</button>
        <button class="btn small" onClick=${toEnd} title="Zum Ende (↓)">⏭</button>
        <button class="btn small" onClick=${() => setFlipped(!flipped)} title="Brett drehen (F)" aria-label="Brett drehen">⇅</button>
        ${onScrim && html`<button class="btn small" onClick=${() => onScrim({ fen: chapter.startFen, sans: trail.map(n => n.san), color: orient, at: fen })} title="Eine Testpartie gegen Lichess-Spieler, Maia oder Stockfish ab dieser Stellung spielen">▶ Testpartie</button>`}
        <button class=${`btn small ${arrows ? 'on' : ''}`} aria-pressed=${arrows} onClick=${() => setSettings({ varArrows: !arrows })}
          title=${arrows ? 'Pfeile für die Repertoire-Züge ausblenden' : 'Repertoire-Züge an dieser Stelle als Pfeile zeigen'} aria-label="Pfeile">↗</button>
        ${!narrow && html`<button class=${`btn small ${fenOpen ? 'on' : ''}`} aria-expanded=${fenOpen} onClick=${() => setFenOpen(!fenOpen)} title="FEN und PGN: kopieren, herunterladen oder eine Stellung laden">Teilen ▾</button>`}
      </div>
      ${narrow
        ? html`<${FenRow} fen=${fen} free=${free} onLoad=${loadFen} /><${PgnRow} rep=${w} chapter=${chapter} />`
        : fenOpen && html`<div class="share-pop">
            <${FenRow} fen=${fen} free=${free} onLoad=${loadFen} />
            <${PgnRow} rep=${w} chapter=${chapter} />
            <button class="link small muted share-close" onClick=${() => setFenOpen(false)}>Schließen</button>
          </div>`}
      </div>
      ${boardGames && html`<${BoardGames} fen=${fen} token=${settings.lichessToken} orientation=${orient} settings=${settings} setSettings=${setSettings} onPlayLine=${playLine}
        onAll=${() => { setTab('games'); if (!panelOpen) setSettings({ edPanel: true }); }} />`}
    </div>

    <div class="editor-side">
      ${!headInMoves && head('card ed-head')}

      ${!narrow && html`<div class=${`card ed-engine ${settings.engine ? 'on' : ''}`}>${enginePanel}</div>`}

      <div class="ed-tabs tabs" role="tablist">
        ${TABS.map(([k, t]) => html`<button role="tab" aria-selected=${panelOpen && infoTab === k} aria-expanded=${narrow ? undefined : panelOpen && infoTab === k} class=${`${panelOpen && infoTab === k ? 'on' : ''} ${k === 'moves' ? 'only-narrow' : ''}`} onClick=${() => pickTab(k)} title=${narrow ? '' : panelOpen && infoTab === k ? 'Zuklappen' : 'Aufklappen'}>${k === 'overview' ? '📖 ' : ''}${t}</button>`)}
        ${!narrow && html`<button class="ed-panel-toggle" onClick=${() => setSettings({ edPanel: !panelOpen })} title=${panelOpen ? 'Fenster zuklappen: Notation in voller Höhe' : 'Fenster aufklappen'}>${panelOpen ? '▾' : '▴'}</button>`}
      </div>

      <div class=${`card ed-moves ${narrow && infoTab !== 'moves' ? 'off' : ''}`}>
        ${headInMoves && head('ed-head in-moves')}
        <${Tree} chapter=${chapter} path=${path.slice(0, trail.length)} select=${setPath} keyColor=${free ? null : w.color} />
        ${node
          ? html`<div class="node-tools">
              <div class="row">
                <b>${moveLabel(trail.length > 1 ? trail[trail.length - 2].fen : chapter.startFen)}${de(node.san)}</b>
                ${GLYPHS.map(g => html`<button class=${`btn small glyph ${node.glyph === g ? 'on' : ''}`} onClick=${() => setGlyph(g)}>${g}</button>`)}
                <span class="sep"></span>
                ${POS.map(([g, t]) => html`<button class=${`btn small glyph ${node.pos === g ? 'on' : ''}`} title=${t} onClick=${() => setPos(g)}>${g}</button>`)}
                ${keyAble && html`<span class="sep"></span>
                  <button class=${`btn small glyph key-star ${isKey ? 'on' : ''}`} onClick=${toggleKey}
                    title=${isKey ? 'Markierung als Schlüsselstellung entfernen' : 'Als Schlüsselstellung markieren: Diese Stellung wird beim Üben der Schlüsselstellungen abgefragt'}>★ Schlüsselstellung</button>`}
              </div>
              ${keyAble && isKey && html`<div class="muted small">${node.children.length
                ? html`Wird als Schlüsselstellung abgefragt. Richtige Antwort: <b>${moveText(node.fen, node.children[0].san)}</b> (dein Hauptzug hier).`
                : 'Lege noch deinen Zug in dieser Stellung an, er gilt dann als richtige Antwort.'}</div>`}
              ${editNote === path.join('.')
                ? html`<textarea rows=${node.comment ? Math.min(5, Math.max(2, Math.ceil(node.comment.length / 70))) : 2} placeholder="Kommentar zu diesem Zug …" value=${node.comment || ''} onInput=${e => setComment(e.target.value)} ref=${el => el && !el.dataset.f && (el.dataset.f = '1', el.focus())}></textarea>`
                : null}
              <div class="row">
                <button class="link small" onClick=${() => setEditNote(editNote === path.join('.') ? null : path.join('.'))}>${editNote === path.join('.') ? 'Kommentar schließen' : node.comment ? '✎ Kommentar bearbeiten' : '+ Kommentar'}</button>
                <button class="link small" disabled=${path[trail.length - 1] === 0} onClick=${promote}>Zur Hauptvariante machen</button>
                <button class="link small danger" onClick=${removeNode}>Ab hier löschen</button>
              </div>
            </div>`
          : null}
      </div>

      <div class=${`card ed-info ${infoTab === 'moves' || !panelOpen ? 'off' : ''}`}>
        <div class="ed-pane" hidden=${infoTab !== 'overview'}>
          <${OverviewPanel} fen=${fen} settings=${settings} setSettings=${setSettings} returnTo=${free ? { name: 'analyse' } : { name: 'edit', repId: w.id }} hits=${hits} hasRefs=${refReps.length > 0} known=${known} lastText=${lastText} active=${panelOpen && infoTab === 'overview'} onPlay=${playSan} />
        </div>
        ${narrow && html`<div class="ed-pane" hidden=${infoTab !== 'engine'}>${enginePanel}</div>`}
        <div class="ed-pane" hidden=${infoTab !== 'cloud'}>
          <${CloudPanel} fen=${fen} enabled=${settings.cloud} setEnabled=${v => setSettings({ cloud: v })} onEval=${setCloudEval} onPlay=${playSan} />
        </div>
        <div class="ed-pane" hidden=${infoTab !== 'db'}>
          <${ExplorerPanel} fen=${fen} settings=${settings} setSettings=${setSettings} returnTo=${free ? { name: 'analyse' } : { name: 'edit', repId: w.id }} onPlay=${playSan} />
        </div>
        ${refs.length > 0 && html`<div class="ed-pane" hidden=${infoTab !== 'refs'}>
          <${RefPanel} refs=${refs} refOff=${refOff} setRefOff=${v => setSettings({ refOff: v })} hits=${hits} fen=${fen} known=${known} lastText=${lastText} onPlay=${playSan} />
        </div>`}
        <div class="ed-pane" hidden=${infoTab !== 'games'}>
          <${ModelGamesPanel} fen=${fen} token=${settings.lichessToken} orientation=${orient} active=${panelOpen && infoTab === 'games'} settings=${settings} setSettings=${setSettings} onPlayLine=${playLine} />
        </div>
      </div>
    </div>
  </div>`;
}

/** Menü „Speichern / Öffnen“ im Analyse-Brett. */
function AnalyseMenu({ w, orient, ownReps, fen, onSaveAs, onOpenRep, onLoadPgn }) {
  const [name, setName] = useState('');
  const [color, setColor] = useState(orient);
  const [openId, setOpenId] = useState(ownReps[0] ? ownReps[0].id : '');
  const [pgn, setPgn] = useState('');
  const [msg, setMsg] = useState('');
  const hasMoves = w.chapters.some(c => c.children.length);
  const load = text => setMsg(onLoadPgn(text) || '');
  return html`<div class="ed-more stack tight analyse-menu">
    <div class="stack tight">
      <b>Als neues Repertoire speichern</b>
      <div class="muted small">${hasMoves ? 'Die Züge aus dem Analyse-Brett werden ein eigenes Repertoire. Danach geht es direkt im Editor weiter.' : 'Spiele zuerst ein paar Züge – oder speichere jetzt und gib die Züge im Editor ein.'}</div>
      <div class="grid2">
        <label>Name<input type="text" value=${name} placeholder="z. B. Mein Londoner System" onInput=${e => setName(e.target.value)} /></label>
        <label>Farbe<select value=${color} onChange=${e => setColor(e.target.value)}>
          <option value="white">Repertoire für Weiß</option>
          <option value="black">Repertoire für Schwarz</option>
        </select></label>
      </div>
      <div class="row"><button class="btn primary small" onClick=${() => onSaveAs(name.trim() || 'Neues Repertoire', color)}>Speichern und im Editor öffnen</button></div>
    </div>
    <div class="stack tight">
      <b>Repertoire bearbeiten</b>
      ${ownReps.length
        ? html`<div class="row">
            <select class="auto" value=${openId} onChange=${e => setOpenId(e.target.value)}>
              ${ownReps.map(r => html`<option value=${r.id}>${r.name} (${r.color === 'white' ? 'Weiß' : 'Schwarz'})</option>`)}
            </select>
            <button class="btn small" onClick=${() => openId && onOpenRep(openId)}>Im Editor öffnen</button>
          </div>
          <div class="muted small">Steht die aktuelle Stellung im Repertoire, öffnet der Editor direkt dort. Änderungen an einem Kurs gelten nur auf diesem Gerät (Kurse kommen auf jedem Gerät frisch vom Server).</div>`
        : html`<div class="muted small">Du hast noch kein Repertoire.</div>`}
    </div>
    <div class="stack tight">
      <b>PGN laden</b>
      <div class="row">
        <label class="btn small file-btn">Datei wählen …<input type="file" accept=".pgn,text/plain" hidden onChange=${async e => { const f = e.target.files && e.target.files[0]; if (f) load(await f.text()); e.target.value = ''; }} /></label>
        <span class="muted small">oder Text einfügen:</span>
      </div>
      <textarea rows="2" placeholder="PGN hier einfügen …" value=${pgn} onInput=${e => setPgn(e.target.value)}></textarea>
      <div class="row"><button class="btn small" disabled=${!pgn.trim()} onClick=${() => load(pgn)}>Ins Analyse-Brett laden</button></div>
      ${msg && html`<div class="msg bad small">${msg}</div>`}
    </div>
    <div class="muted small">PGN kopieren oder herunterladen: unter dem Brett.</div>
  </div>`;
}

/** Zugbaum im PGN-Stil: Hauptvariante fortlaufend, Nebenvarianten in Klammern. */
function Tree({ chapter, path, select, keyColor }) {
  const current = path.join('.');
  const ref = useRef(null);
  const [fold, setFold] = useState({ all: false, flips: new Set() });
  const isFolded = key => fold.all !== fold.flips.has(key) && current !== key && !current.startsWith(key + '.');
  const toggle = key =>
    setFold(f => {
      const flips = new Set(f.flips);
      if (!flips.delete(key)) flips.add(key);
      return { ...f, flips };
    });
  let hasVar = false;
  useEffect(() => {
    const el = ref.current && ref.current.querySelector('.mv.cur');
    if (el) el.scrollIntoView({ block: 'nearest' });
  }, [current]);

  const moveEl = (n, p, fenBefore, forceLabel) => {
    const label = moveLabel(fenBefore);
    const key = p.join('.');
    return html`<span class=${`mv ${key === current ? 'cur' : ''}`} onClick=${() => select(p)}>
        ${(forceLabel || whiteLabel(label)) && html`<span class="no">${label}</span>`}${de(n.san)}${n.glyph && html`<span class="gl">${n.glyph}</span>`}${n.pos && html`<span class="gl"> ${n.pos}</span>`}${keyColor && isKeyComment(n.comment) && turnOf(n.fen) === keyColor && html`<span class="key-mark" title="Schlüsselstellung">★</span>`}
      </span>
      ${n.comment && html`<span class="cmi">${n.comment}</span>`}`;
  };

  const sequence = (siblings, parentPath, fenBefore, force) => {
    const out = [];
    while (siblings.length) {
      const main = siblings[0];
      const mainPath = [...parentPath, 0];
      out.push(moveEl(main, mainPath, fenBefore, force));
      force = annotated(main);
      for (let i = 1; i < siblings.length; i++) {
        const v = siblings[i];
        const vp = [...parentPath, i];
        const key = vp.join('.');
        hasVar = true;
        out.push(
          isFolded(key)
            ? html`<span class="var">(<span class="fold" onClick=${() => toggle(key)} title="Variante ausklappen">▸</span>${moveEl(v, vp, fenBefore, true)}${v.children.length > 0 && ' …'})</span>`
            : html`<span class="var">(<span class="fold" onClick=${() => toggle(key)} title="Variante einklappen">▾</span>${moveEl(v, vp, fenBefore, true)}${sequence(v.children, vp, v.fen, annotated(v))})</span>`,
        );
        force = true;
      }
      parentPath = mainPath;
      fenBefore = main.fen;
      siblings = main.children;
    }
    return out;
  };

  const items = sequence(chapter.children, [], chapter.startFen, true);
  return html`<div class="tree-wrap">
    <div class="tree" ref=${ref}>${items.length ? items : html`<span class="muted">Noch keine Züge.</span>`}</div>

  </div>`;
}

/** Bewertungsbalken neben dem Brett (Stockfish, sonst ChessDB). */
function EvalBar({ ev, whiteBelow }) {
  let share = 50;
  let text = '';
  if (ev) {
    if (ev.mate != null) {
      share = ev.mate > 0 ? 100 : 0;
      text = `#${Math.abs(ev.mate)}`;
    } else {
      share = 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * ev.cp)) - 1);
      text = Math.abs(ev.cp) > 15000 ? '#' : (Math.abs(ev.cp) / 100).toFixed(1);
    }
  }
  const whiteAhead = share >= 50;
  return html`<div class=${`evalbar ${whiteBelow ? '' : 'flip'}`} title="Stellungsbewertung (Stockfish, sonst ChessDB)">
    <div class="white" style=${{ height: `${share}%` }}></div>
    ${ev && html`<span class=${`${whiteAhead ? 'w' : 'b'} ${whiteAhead === whiteBelow ? 'low' : 'high'}`}>${text}</span>`}
  </div>`;
}

/** Neues Kapitel: leer, ab einer Stellung (FEN) oder aus PGN-Text. */
/** FEN-Zeile unter dem Brett: aktuelle Stellung zum Kopieren, eingefügte FEN laden. */
function FenRow({ fen, free, onLoad }) {
  const [text, setText] = useState(null); // null = zeigt die aktuelle Stellung
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const value = text === null ? fen : text;
  const load = () => {
    try {
      onLoad(value);
      setText(null);
      setError('');
    } catch {
      setError('Das ist keine gültige FEN.');
    }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(fen);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Kopieren nicht erlaubt: Text steht markierbar im Feld
    }
  };
  const editing = text !== null && text.trim() !== fen;
  return html`<div class="fen-row">
    <label class="fen-field small">FEN
      <input id="fen-input" type="text" spellcheck=${false} autocomplete="off" value=${value} onFocus=${e => e.target.select()}
        onInput=${e => { setText(e.target.value); setError(''); }} onKeyDown=${e => e.key === 'Enter' && editing && load()} />
    </label>
    ${editing
      ? html`<button class="btn small primary" onClick=${load} title=${free ? 'Diese Stellung auf das Brett stellen' : 'Neues Kapitel mit dieser Startstellung anlegen'}>${free ? 'Laden' : 'Als Kapitel'}</button>
          <button class="btn small ghost" onClick=${() => { setText(null); setError(''); }}>Abbrechen</button>`
      : html`<button class="btn small" onClick=${copy} title="Aktuelle Stellung als FEN kopieren">${copied ? 'Kopiert ✓' : 'Kopieren'}</button>`}
    ${error && html`<div class="msg bad small fen-error">${error}</div>`}
  </div>`;
}

/** Unter dem Brett: PGN kopieren oder herunterladen (wie bei Lichess unter „Teilen“). */
function PgnRow({ rep, chapter }) {
  const [copied, setCopied] = useState(false);
  const empty = !rep.chapters.some(c => c.children.length);
  const several = rep.chapters.length > 1;
  const copy = async () => {
    try {
      // Kopieren nimmt nur das Kapitel, das gerade offen ist (beim Einfügen woanders zählt meist nur die erste Partie)
      await navigator.clipboard.writeText(toPgn(several ? { ...rep, chapters: [chapter] } : rep));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Kopieren nicht erlaubt
    }
  };
  return html`<div class="row pgn-row">
    <span class="small muted">PGN</span>
    <button class="btn small" disabled=${several ? !chapter.children.length : empty} onClick=${copy} title=${several ? 'Dieses Kapitel mit Varianten und Kommentaren als PGN kopieren' : 'Alle Züge mit Varianten und Kommentaren als PGN kopieren'}>${copied ? 'Kopiert ✓' : 'Kopieren'}</button>
    <button class="btn small" disabled=${empty} onClick=${() => downloadPgn(rep)} title=${several ? 'Alle Kapitel als PGN-Datei herunterladen' : 'Als PGN-Datei herunterladen'}>Herunterladen</button>
  </div>`;
}

function ChapterForm({ count, onAdd, onCancel }) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const add = () => {
    const t = text.trim();
    const name = `Kapitel ${count + 1}`;
    if (!t) return onAdd([{ name, startFen: INITIAL_FEN, children: [] }]);
    try {
      return onAdd([{ name, startFen: makeFen(posFromFen(t).toSetup()), children: [] }]);
    } catch {
      // keine FEN, dann als PGN versuchen
    }
    let chapters = [];
    try {
      chapters = parseRepertoirePgn(t);
    } catch {
      chapters = [];
    }
    if (chapters.length) return onAdd(chapters);
    setError('Das ist weder eine gültige FEN noch eine PGN mit Zügen.');
  };
  return html`<div class="node-tools">
    <textarea rows="3" placeholder="Leer lassen für ein leeres Kapitel – oder FEN (Startstellung) bzw. PGN-Text einfügen" value=${text} onInput=${e => setText(e.target.value)}></textarea>
    ${error && html`<div class="msg bad">${error}</div>`}
    <div class="row">
      <button class="btn small primary" onClick=${add}>Kapitel anlegen</button>
      <button class="btn small ghost" onClick=${onCancel}>Abbrechen</button>
    </div>
  </div>`;
}

/** Variante der Engine als Liste: Text ("4.Sxe5" bzw. "d5"), Stellung nach dem Zug, Felder für die Markierung. */
function pvPlies(fen, pv) {
  const pos = posFromFen(fen);
  const out = [];
  for (const uci of pv) {
    const move = parseUci(uci);
    if (!move || !pos.isLegal(move)) break;
    const label = moveLabel(makeFen(pos.toSetup()));
    const last = moveKeys(pos, move);
    const san = makeSanAndPlay(pos, move);
    out.push({ text: de(whiteLabel(label) || !out.length ? `${label}${san}` : san), fen: makeFen(pos.toSetup()), last });
  }
  return out;
}

const NO_HOVER = '(hover: none)';

/** Lage des Vorschau-Bretts: über dem Zug, wenn dort Platz ist, sonst darunter; nie aus dem Fenster heraus. */
function peekStyle(p) {
  const size = 236;
  const h = size + (p.take ? 60 : 0);
  const left = Math.max(8, Math.min(innerWidth - size - 8, p.x - size / 2));
  const top = p.y - h - 8 >= 8 ? p.y - h - 8 : Math.min(innerHeight - h - 8, p.bottom + 8);
  return { left: `${left}px`, top: `${Math.max(8, top)}px`, width: `${size}px` };
}

function EnginePanel({ fen, enabled, setEnabled, lines, setLines, onPlayLine, onBest, orientation }) {
  const [info, setInfo] = useState(null);
  const [wide, setWide] = useState(-1); // aufgeklappte Variante
  const [peek, setPeek] = useState(null); // Vorschau: { fen, last, x, y, take?: [uci] }
  const touch = matchMedia(NO_HOVER).matches;
  const narrowEngine = matchMedia(NARROW).matches; // am Computer steht Stockfish kompakt oben: ohne das Wort „Varianten“
  useEffect(() => setPeek(null), [fen]);
  const [error, setError] = useState('');
  const eng = useRef(null);

  useEffect(() => {
    if (!enabled) return;
    try {
      eng.current = new StockfishEngine(setInfo, { multiPv: lines });
    } catch (err) {
      setError('Stockfish konnte nicht gestartet werden.');
      return;
    }
    eng.current.worker.onerror = () => setError('Stockfish konnte nicht geladen werden.');
    return () => {
      eng.current.destroy();
      eng.current = null;
      setInfo(null);
      onBest(null);
    };
  }, [enabled, lines]);

  useEffect(() => {
    if (enabled && eng.current) eng.current.analyse(fen);
  }, [fen, enabled, lines]);

  const fresh = info && info.fen === fen ? info : null;
  useEffect(() => {
    const first = fresh && fresh.lines[0];
    if (!first) return onBest(null);
    const pos = posFromFen(fen);
    const move = parseUci(first.pv[0]);
    if (!move || !pos.isLegal(move)) return onBest(null);
    const [from, to] = moveKeys(pos, move);
    onBest({ fen, from, to, cp: first.cp, mate: first.mate });
  }, [fresh && fresh.lines[0] && fresh.lines[0].pv[0], fresh && fresh.lines[0] && fresh.lines[0].cp, fresh && fresh.lines[0] && fresh.lines[0].mate, fen]);

  return html`<div class="card">
    <div class="row between">
      <h3 class="flat">Stockfish 19 ${fresh && html`<span class="muted small" title=${eng.current && eng.current.threads > 1 ? 'Stockfish rechnet auf mehreren Prozessorkernen gleichzeitig' : 'Dieser Browser erlaubt Stockfish hier nur einen Prozessorkern'}>Tiefe ${fresh.depth} · ${eng.current && eng.current.threads > 1 ? `${eng.current.threads} Kerne` : '1 Kern'}</span>`}</h3>
      <span class="row">
        ${enabled && html`<label class="inline small" title="Wie viele Varianten Stockfish gleichzeitig zeigt">${narrowEngine ? 'Varianten' : ''}
          <select class="auto" value=${lines} onChange=${e => setLines(+e.target.value)}>${[1, 2, 3, 4, 5].map(n => html`<option value=${n}>${n}</option>`)}</select>
        </label>`}
        <label class="check"><input type="checkbox" checked=${enabled} onChange=${e => setEnabled(e.target.checked)} /> an</label>
      </span>
    </div>
    ${error && html`<div class="msg bad">${error}</div>`}
    ${enabled && !error && html`<div class="pvs" title=${touch ? 'Zug antippen: Vorschau der Stellung, dann übernehmen.' : 'Maus über einen Zug: Vorschau. Klick: Variante bis dorthin übernehmen.'}>
      ${fresh
        ? fresh.lines.map((l, li) => {
            const plies = pvPlies(fen, l.pv);
            // Maus: Vorschau beim Überfahren, Klick übernimmt bis zu diesem Zug. Finger: Antippen zeigt Vorschau mit Knopf.
            const show = (ev, p, i, take) => {
              const r = ev.currentTarget.getBoundingClientRect();
              setPeek({ fen: p.fen, last: p.last, x: r.left + r.width / 2, y: r.top, bottom: r.bottom, take: take ? l.pv.slice(0, i + 1) : null });
            };
            return html`<div class=${`pv ${wide === li ? 'open' : ''}`} key=${li}>
              <b class=${(l.mate != null ? l.mate : l.cp) >= 0 ? 'ev w' : 'ev b'}>${formatScore(l)}</b>
              <span class="pv-moves">
                ${plies.map((p, i) => html`<span class="pvm" title=${touch ? '' : 'Variante bis zu diesem Zug übernehmen'}
                  onMouseEnter=${touch ? null : ev => show(ev, p, i, false)} onMouseLeave=${touch ? null : () => setPeek(null)}
                  onClick=${ev => (touch ? show(ev, p, i, true) : (setPeek(null), onPlayLine(l.pv.slice(0, i + 1))))}>${p.text}</span>${' '}`)}
              </span>
              <button class="pv-more" onClick=${() => setWide(wide === li ? -1 : li)} title=${wide === li ? 'Variante einklappen' : 'Ganze Variante zeigen'} aria-expanded=${wide === li}>${wide === li ? '▴' : '▾'}</button>
            </div>`;
          })
        : html`<span class="muted small">rechnet …</span>`}
      ${fresh && html`<div class="muted small pv-help">${touch ? 'Zug antippen: Vorschau der Stellung, dann übernehmen.' : 'Maus über einen Zug: Vorschau. Klick: Variante bis dorthin übernehmen.'}</div>`}
    </div>`}
    ${peek && html`<div class=${`pv-peek ${peek.take ? 'tap' : ''}`} style=${peekStyle(peek)}>
      <${Board} key=${peek.fen} orientation=${orientation} fen=${peek.fen} lastMove=${peek.last} />
      ${peek.take && html`<div class="row">
        <button class="btn primary small" onClick=${() => { const t = peek.take; setPeek(null); onPlayLine(t); }}>Bis hier übernehmen</button>
        <button class="btn ghost small" onClick=${() => setPeek(null)}>Schließen</button>
      </div>`}
    </div>`}
  </div>`;
}

// Hat nichts mit der eigenen Anmeldung zu tun: der Server der Lichess-Eröffnungsdatenbank antwortet nicht
const LICHESS_DOWN = 'Die Eröffnungsdatenbank von Lichess antwortet gerade nicht. Das liegt am Lichess-Server, nicht an deiner Anmeldung. Bitte später noch einmal versuchen.';

/** Reiter „Repertoires“: Züge aus den eigenen Repertoires in dieser Stellung, mit Kapitel und Kommentar. */
function RefPanel({ refs, refOff, setRefOff, hits, fen, known, lastText, onPlay }) {
  const active = refs.filter(r => !refOff[r.id]);
  const toggle = (id, on) => {
    const next = { ...refOff };
    if (on) delete next[id];
    else next[id] = true;
    setRefOff(next);
  };
  const short = t => (t.length > 220 ? t.slice(0, 210).trimEnd() + ' …' : t);
  return html`<div class="card stack tight ref-panel">
    <h3 class="flat">Züge aus deinen Repertoires</h3>
    ${!active.length
      ? html`<p class="muted small">Kein Repertoire ausgewählt.</p>`
      : hits.length
        ? hits.map(h => html`<div class="ref-rep">
            <div><b>${h.rep.name}</b>${authorOf(h.rep) && html`<span class="muted small"> · ${authorOf(h.rep)}</span>`}</div>
            ${h.moves.length
              ? h.moves.map(m => html`<div class="ref-row">
                  <button class=${`btn small ${m.main && m.own ? 'primary' : ''}`} onClick=${() => onPlay(m.san)} title="Zug spielen">${moveText(fen, m.san)}</button>
                  <div class="small">
                    <span class=${m.main && m.own ? '' : 'muted'}>${!m.own ? 'Gegnerzug im Repertoire' : m.main ? 'Hauptzug' : 'Nebenvariante'}</span>
                    <span class="muted"> · Kapitel „${m.chapter}“</span>
                    ${m.comment && html`<div class="muted ref-comment">„${short(m.comment)}“</div>`}
                  </div>
                </div>`)
              : html`<div class="muted small">Hier endet die Variante (Kapitel „${h.end}“).</div>`}
          </div>`)
        : html`<p class="muted small">${known >= 0 ? `Diese Stellung steht in keinem ausgewählten Repertoire. Zuletzt im Repertoire ${lastText}.` : 'Diese Stellung steht in keinem ausgewählten Repertoire.'}</p>`}
    <details class="ref-choose">
      <summary class="small">Welche Repertoires? (${active.length} von ${refs.length})</summary>
      <div class="stack tight">
        ${refs.map(r => html`<label class="check small"><input type="checkbox" checked=${!refOff[r.id]} onChange=${e => toggle(r.id, e.target.checked)} /> ${r.name}${authorOf(r) ? ` · ${authorOf(r)}` : ''} <span class="muted">(${r.color === 'white' ? 'Weiß' : 'Schwarz'})</span></label>`)}
      </div>
    </details>
  </div>`;
}

/**
 * Übersicht: Datenbank (Lichess, wenn angemeldet), Cloud-Bewertung (wenn eingeschaltet) und Repertoire-Züge
 * in einer Tabelle, eine Zeile pro Zug. Klick auf eine Zeile spielt den Zug.
 */
function OverviewPanel({ fen, settings, setSettings, returnTo, hits, hasRefs, known = -1, lastText = '', active, onPlay }) {
  const token = settings.lichessToken;
  const preset = settings.explorer;
  const speeds = speedKey(settings.dbSpeeds);
  const cloudOn = !!settings.cloud;
  const [db, setDb] = useState({ fen: null, data: null, error: '' });
  const [cloud, setCloud] = useState({ fen: null, data: null, error: '' });

  useEffect(() => {
    if (!token || !active) return;
    let live = true;
    const t = setTimeout(() => {
      explore(fen, preset, token, speeds)
        .then(data => live && setDb({ fen, data, error: '' }))
        .catch(err => {
          if (!live) return;
          if (err.auth) setSettings({ lichessToken: null });
          setDb({ fen, data: null, error: err.auth ? '' : err instanceof TypeError ? LICHESS_DOWN : err.message });
        });
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [fen, preset, token, active, speeds]);

  useEffect(() => {
    if (!cloudOn || !active) return;
    let live = true;
    const t = setTimeout(() => {
      cdbMoves(fen)
        .then(data => live && setCloud({ fen, data, error: '' }))
        .catch(() => live && setCloud({ fen, data: null, error: 'down' }));
    }, 300);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [fen, cloudOn, active]);

  const d = token && db.fen === fen ? db.data : null;
  const c = cloudOn && cloud.fen === fen && cloud.data && cloud.data.status === 'ok' ? cloud.data : null;
  const fmt = n => (n >= 1e6 ? (n / 1e6).toFixed(1).replace('.', ',') + ' Mio.' : n >= 1e4 ? Math.round(n / 1e3) + ' Tsd.' : n.toLocaleString('de-DE'));

  // Zeilen zusammenführen: Datenbank-Züge (nach Häufigkeit), dann Cloud-Züge, dann Repertoire-Züge
  const rows = new Map();
  const row = san => {
    if (!rows.has(san)) rows.set(san, { san, games: null, cloud: null, reps: [] });
    return rows.get(san);
  };
  const total = d ? d.white + d.draws + d.black : 0;
  if (d) for (const m of d.moves) row(m.san).games = m;
  if (c) {
    const extra = Math.max(3, 10 - rows.size);
    let added = 0;
    for (const m of c.moves) {
      if (rows.has(m.san)) rows.get(m.san).cloud = m;
      else if (added < extra) {
        row(m.san).cloud = m;
        added++;
      }
    }
  }
  for (const h of hits) for (const m of h.moves) row(m.san).reps.push({ name: h.rep.name, main: m.main && m.own });
  const list = [...rows.values()];
  const cloudNote = cloud.fen === fen && cloud.error ? 'zurzeit nicht erreichbar' : cloud.fen === fen && cloud.data && cloud.data.status === 'unknown' ? 'kennt diese Stellung nicht' : '';
  const loadingDb = token && active && db.fen !== fen;

  // Trend: Anteil jedes Zuges an den Spitzenpartien seit GAMES_FROM (eigene Sammlung, über die Stellung nach dem Zug)
  // gegenüber den Meisterpartien der fünf Jahre davor (Lichess, nur mit Anmeldung).
  const [trend, setTrend] = useState({ fen: null, data: null });
  const sansKey = list.map(r => r.san).join(' ');
  useEffect(() => {
    if (!active) return;
    let live = true;
    const t = setTimeout(async () => {
      const before = token ? await masterMoves(fen, token, GAMES_FROM - 5, GAMES_FROM - 1).catch(() => null) : null;
      const sans = [...new Set([...(sansKey ? sansKey.split(' ') : []), ...(before ? before.moves.map(m => m.san) : [])])];
      const pos0 = posFromFen(fen);
      const childFen = san => {
        const pos = pos0.clone();
        const mv = parseSan(pos, san);
        if (!mv) return null;
        pos.play(mv);
        return makeFen(pos.toSetup());
      };
      let counts;
      try {
        counts = await Promise.all([collectionCount(fen), ...sans.map(san => { const f = childFen(san); return f ? collectionCount(f) : 0; })]);
      } catch {
        counts = null;
      }
      if (!live) return;
      const nowParent = counts ? counts[0] : 0;
      const nowSum = counts ? counts.slice(1).reduce((a, b) => a + b, 0) : 0;
      const nowTotal = Math.max(nowParent, nowSum); // Zugumstellungen können die Summe über die Stellungszahl heben
      const beforeTotal = before ? before.white + before.draws + before.black : 0;
      const map = {};
      sans.forEach((san, i) => {
        const b = before && before.moves.find(m => m.san === san);
        map[san] = {
          nowN: counts ? counts[i + 1] : 0,
          now: nowTotal ? counts[i + 1] / nowTotal : null,
          before: beforeTotal ? (b ? b.white + b.draws + b.black : 0) / beforeTotal : null,
        };
      });
      setTrend({ fen, data: { map, nowTotal, beforeTotal } });
    }, 400);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [fen, active, token, sansKey]);
  const tr = trend.fen === fen && trend.data && trend.data.nowTotal >= 10 ? trend.data : null;
  const trendCell = san => {
    const x = tr && tr.map[san];
    if (!x || x.now == null) return html`<span class="muted">–</span>`;
    const pct = Math.round(x.now * 100);
    const diff = x.before != null && tr.beforeTotal >= 20 ? (x.now - x.before) * 100 : null;
    const title = `${GAMES_FROM}: ${pct} % von ${tr.nowTotal.toLocaleString('de-DE')} Spitzenpartien` +
      (x.before != null ? ` · ${GAMES_FROM - 5}–${GAMES_FROM - 1}: ${Math.round(x.before * 100)} % von ${tr.beforeTotal.toLocaleString('de-DE')} Meisterpartien` : ' · Vergleich mit früheren Jahren nur mit Lichess-Anmeldung');
    return html`<span class="trend" title=${title}>${pct} %${diff != null && Math.abs(diff) >= 4
      ? html` <b class=${diff > 0 ? 'up' : 'down'}>${diff > 0 ? '↑' : '↓'}</b>` : ''}</span>`;
  };
  const loadingCloud = cloudOn && active && cloud.fen !== fen;

  return html`<div class="card stack tight overview">
    <div class="row between">
      <h3 class="flat">Übersicht ${d && d.opening ? html`<span class="muted small">${d.opening.eco} ${d.opening.name}</span>` : ''}</h3>
      <span class="row">
        ${token && html`<select class="auto small" value=${preset} onChange=${e => setSettings({ explorer: e.target.value })} title="Welche Partien gezählt werden">
          ${Object.entries(PRESETS).map(([k, p]) => html`<option value=${k}>${p.label}</option>`)}
        </select>`}
        ${token && PRESETS[preset] && PRESETS[preset].db === 'lichess' && html`<${SpeedSelect} value=${speeds} setSettings=${setSettings} />`}
        <label class="check small" title="Computer-Bewertungen von chessdb.cn (Stellung und IP-Adresse gehen an Server in China)"><input type="checkbox" checked=${cloudOn} onChange=${e => setSettings({ cloud: e.target.checked })} /> Cloud</label>
        ${cloudOn && cloudNote && html`<span class="muted small cloud-note" title="Die Cloud-Bewertung kommt von chessdb.cn. Der Dienst ist manchmal kurz nicht erreichbar.">${cloudNote}</span>`}
      </span>
    </div>
    ${db.error && token && html`<div class="msg bad small">${db.error}</div>`}
    ${list.length > 0
      ? html`<table class="table explorer ov-table">
          <thead><tr>
            <th>Zug</th>
            ${cloudOn && html`<th class="right">Cloud</th>`}
            ${token && html`<th class="right">Partien</th>`}
            ${token && html`<th class="wide nowrap" title="Weiß gewinnt / Remis / Schwarz gewinnt, in Prozent">Weiß / Remis / Schwarz</th>`}
            ${tr && html`<th class="right nowrap" title=${`Wie oft dieser Zug ${GAMES_FROM} in Spitzenpartien gespielt wurde (Elo-Schnitt ab 2200). Pfeil: deutlich häufiger oder seltener als ${GAMES_FROM - 5}–${GAMES_FROM - 1}.`}>Trend ${GAMES_FROM}</th>`}
            ${hasRefs && html`<th>Repertoire</th>`}
          </tr></thead>
          <tbody>
            ${list.map(r => {
              const g = r.games;
              const n = g ? g.white + g.draws + g.black : 0;
              const p = x => `${(x / n) * 100}%`;
              return html`<tr onClick=${() => onPlay(r.san)} title="Zug spielen">
                <td><b>${moveText(fen, r.san)}</b></td>
                ${cloudOn && html`<td class="right">${r.cloud ? html`<b class=${r.cloud.cp >= 0 ? 'ev w' : 'ev b'}>${formatCloud(r.cloud.cp)}</b>` : html`<span class="muted">–</span>`}</td>`}
                ${token && html`<td class="right muted" title=${g && total ? `${Math.round((n / total) * 100)} % der Partien` : ''}>${g ? fmt(n) : '–'}</td>`}
                ${token && html`<td class="wide">${g ? html`<${WdlBar} w=${g.white} d=${g.draws} b=${g.black} />` : ''}</td>`}
                ${tr && html`<td class="right nowrap">${trendCell(r.san)}</td>`}
                ${hasRefs && html`<td class="ov-rep small">${r.reps.map((x, i) => html`${i ? ', ' : ''}<span class=${x.main ? '' : 'muted'} title=${x.main ? 'Hauptzug' : ''}>✓ ${x.name}</span>`)}</td>`}
              </tr>`;
            })}
          </tbody>
        </table>`
      : !loadingDb && !loadingCloud && html`<p class="muted small">${token || cloudOn || hasRefs ? 'Zu dieser Stellung gibt es keine Angaben.' : 'Schalte die Cloud-Bewertung ein oder melde dich bei Lichess an, um hier Züge zu sehen.'}</p>`}
    ${(loadingDb || loadingCloud) && html`<span class="muted small">lädt …</span>`}
    ${hasRefs && !hits.length && known >= 0 && html`<p class="muted small">Nicht mehr im Repertoire (zuletzt ${lastText}).</p>`}
    ${!token && html`<p class="muted small">Partien aus der Lichess-Datenbank gibt es nur mit Lichess-Anmeldung.${' '}<button class="link" onClick=${() => startLogin(returnTo)}>Mit Lichess anmelden</button></p>`}
    ${!cloudOn && html`<p class="muted small">Cloud-Bewertung ist aus. Beim Einschalten gehen die Stellung und deine IP-Adresse an chessdb.cn (Server in China).</p>`}
  </div>`;
}

/** Ergebnisbalken wie bei Lichess: Weiß / Remis / Schwarz in Prozent; zu schmale Teile ohne Zahl. */
function WdlBar({ w, d, b }) {
  const n = w + d + b || 1;
  const pc = x => Math.round((x / n) * 100);
  const seg = (cls, x, label) => html`<i class=${cls} style=${{ width: `${(x / n) * 100}%` }}>${pc(x) >= 12 ? `${pc(x)}%` : ''}</i>`;
  return html`<div class="wdlbar" title=${`Weiß gewinnt ${pc(w)} %, Remis ${pc(d)} %, Schwarz gewinnt ${pc(b)} %`}>${seg('w', w)}${seg('d', d)}${seg('b', b)}</div>`;
}

/** Auswahl der Bedenkzeit für die Lichess-Datenbank. */
function SpeedSelect({ value, setSettings }) {
  return html`<select class="auto small" value=${value} onChange=${e => setSettings({ dbSpeeds: e.target.value })} title="Welche Bedenkzeiten gezählt werden">
    ${Object.entries(SPEEDS).map(([k, sp]) => html`<option value=${k}>${sp.label}</option>`)}
  </select>`;
}

function ExplorerPanel({ fen, settings, setSettings, returnTo, onPlay }) {
  const [state, setState] = useState({ data: null, error: '', loading: false });
  const token = settings.lichessToken;
  const preset = settings.explorer;
  const speeds = speedKey(settings.dbSpeeds);

  useEffect(() => {
    if (!token) return;
    let live = true;
    setState(s => ({ ...s, loading: true, error: '' }));
    const t = setTimeout(() => {
      explore(fen, preset, token, speeds)
        .then(data => live && setState({ data, error: '', loading: false }))
        .catch(err => {
          if (!live) return;
          if (err.auth) setSettings({ lichessToken: null });
          setState({ data: null, error: err.auth ? '' : err instanceof TypeError ? LICHESS_DOWN : err.message, loading: false });
        });
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [fen, preset, token, speeds]);

  const d = state.data;
  const total = d ? d.white + d.draws + d.black : 0;
  const fmt = n => (n >= 1e6 ? (n / 1e6).toFixed(1) + ' Mio.' : n >= 1e4 ? Math.round(n / 1e3) + ' Tsd.' : String(n));

  return html`<div class="card">
    <div class="row between">
      <h3 class="flat">Eröffnungsdatenbank</h3>
      ${token && html`<span class="row">
        <select class="auto" value=${preset} onChange=${e => setSettings({ explorer: e.target.value })}>
          ${Object.entries(PRESETS).map(([k, p]) => html`<option value=${k}>${p.label}</option>`)}
        </select>
        ${PRESETS[preset] && PRESETS[preset].db === 'lichess' && html`<${SpeedSelect} value=${speeds} setSettings=${setSettings} />`}
      </span>`}
    </div>
    ${!token
      ? html`<p class="muted small">Lichess gibt seine Partiendatenbank nur für angemeldete Nutzer frei. Die Anmeldung läuft direkt bei Lichess; der Zugtrainer erhält keine Rechte auf deinem Konto.</p>
          <button class="btn primary" onClick=${() => startLogin(returnTo)}>Mit Lichess anmelden</button>`
      : html`
        ${state.error && html`<div class="msg bad">${state.error}</div>`}
        ${d && d.opening && html`<div class="muted small">${d.opening.eco} ${d.opening.name}</div>`}
        ${d && (d.moves.length
          ? html`<table class="table explorer">
              <tbody>
                ${d.moves.map(m => {
                  const n = m.white + m.draws + m.black;
                  const p = x => `${(x / n) * 100}%`;
                  return html`<tr onClick=${() => onPlay(m.san)} title="Zug übernehmen">
                    <td><b>${de(m.san)}</b></td>
                    <td class="right muted">${total ? Math.round((n / total) * 100) : 0} %</td>
                    <td class="right muted">${fmt(n)}</td>
                    <td class="wide"><${WdlBar} w=${m.white} d=${m.draws} b=${m.black} /></td>
                  </tr>`;
                })}
              </tbody>
            </table>`
          : html`<div class="muted small">Keine Partien mit dieser Stellung.</div>`)}
        ${state.loading && !d && html`<span class="muted small">lädt …</span>`}
        <button class="link small" onClick=${() => setSettings({ lichessToken: null })}>Von Lichess abmelden</button>`}
  </div>`;
}

/** Cloud-Bewertungen aus der Chess Cloud Database (chessdb.cn). */
function CloudPanel({ fen, enabled, setEnabled, onPlay, onEval }) {
  const [state, setState] = useState({ fen: null, data: null, error: '', queued: false });
  const [tick, reload] = useReducer(x => x + 1, 0);

  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const t = setTimeout(() => {
      cdbMoves(fen)
        .then(data => live && setState({ fen, data, error: '', queued: false }))
        .catch(() => live && setState({ fen, data: null, error: 'ChessDB ist zurzeit nicht erreichbar. Der Dienst setzt manchmal kurz aus, versuch es später noch einmal.', queued: false }));
    }, 300);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [fen, enabled, tick]);

  const cur = state.fen === fen ? state : null;
  const d = cur && cur.data;
  const top = enabled && d && d.status === 'ok' && d.moves.length ? d.moves[0].cp : null;
  useEffect(() => {
    if (onEval) onEval(top != null ? { fen, cp: top } : null);
  }, [top, fen]);
  const queue = () => cdbQueue(fen).then(() => setState(s => ({ ...s, queued: true }))).catch(() => {});
  const TAG = { 2: 'bester Zug', 1: 'gut', 0: 'schwächer' };

  return html`<div class="card">
    <div class="row between">
      <h3 class="flat">Cloud-Bewertung <span class="muted small">ChessDB</span></h3>
      <label class="check"><input type="checkbox" checked=${enabled} onChange=${e => setEnabled(e.target.checked)} /> an</label>
    </div>
    ${!enabled && html`<p class="muted small">Zeigt Computer-Bewertungen für die aktuelle Stellung. Beim Einschalten werden die Stellung und deine IP-Adresse an den Dienst chessdb.cn gesendet (Server in China).</p>`}
    ${enabled && html`
      ${cur && cur.error && html`<div class="muted small">${cur.error}</div>`}
      ${!cur && html`<span class="muted small">lädt …</span>`}
      ${d && d.status === 'ok' && html`<table class="table explorer cloud">
        <tbody>
          ${d.moves.slice(0, 8).map(m => html`<tr onClick=${() => onPlay(m.san)} title="Zug übernehmen">
            <td><b>${moveText(fen, m.san)}</b></td>
            <td><b class=${m.cp >= 0 ? 'ev w' : 'ev b'}>${formatCloud(m.cp)}</b></td>
            <td class=${`small rank${m.rank}`}>${TAG[m.rank] || ''}</td>
          </tr>`)}
        </tbody>
      </table>`}
      ${d && d.status === 'unknown' && html`<div class="muted small">
        Diese Stellung kennt ChessDB noch nicht.${' '}
        ${cur.queued
          ? html`Analyse angefordert – <button class="link" onClick=${reload}>erneut abrufen</button>`
          : html`<button class="link" onClick=${queue}>Analyse anfordern</button>`}
      </div>`}
      ${d && (d.status === 'checkmate' || d.status === 'stalemate') && html`<div class="muted small">Partie ist hier zu Ende.</div>`}
      <details class="muted small source-info">
        <summary>Woher kommen diese Zahlen?</summary>
        Aus der Chess Cloud Database (<a href="https://www.chessdb.cn/queryc_en/" target="_blank" rel="noopener">chessdb.cn</a>), einer öffentlichen Sammlung
        vorab berechneter Stockfish-Bewertungen. Die Zahl ist die Bewertung in Bauerneinheiten aus Sicht von Weiß (+ = Weiß steht besser).
        Die Werte sind oft tiefer gerechnet als das Stockfish hier im Browser, aber nicht für jede Stellung vorhanden.
      </details>
      ${d && d.status === 'invalid board' && html`<div class="muted small">ChessDB kann diese Stellung nicht auswerten.</div>`}
    `}
  </div>`;
}

const pct = x => (x >= 0.1 ? Math.round(x * 100) : (x * 100).toFixed(1).replace('.', ',')) + ' %';

/** Abdeckung: häufige Gegnerzüge, die im Repertoire fehlen. */
const coverCache = new Map(); // Repertoire -> letztes Ergebnis (bis zum Neuladen der Seite)

/** Fehlende Gegnerzüge finden: Welche häufigen Gegnerzüge fehlen im Repertoire? (Seite „Lücken finden“, Reiter „Aus der Datenbank“) */
export function CoveragePanel({ rep, settings, setSettings, onJump }) {
  const [run, setRun] = useState(null); // { checked } während der Prüfung
  const [res, setResState] = useState(() => coverCache.get(rep.id) || null);
  const setRes = r => {
    if (r) coverCache.set(rep.id, r);
    else coverCache.delete(rep.id);
    setResState(r);
  };
  const abort = useRef(null);
  useEffect(() => () => abort.current && abort.current.abort(), []);
  const token = settings.lichessToken;
  // Eigene Spielstärke für diese Prüfung (nicht die Einstellung des Analyse-Bretts); vorgewählt: alle Spielstärken
  const presetKey = PRESETS[settings.coverDb] ? settings.coverDb : 'all';
  const min = settings.coverMin || 0.01;

  const start = async () => {
    const ctl = new AbortController();
    abort.current = ctl;
    setRes(null);
    setRun({ checked: 0, wait: 0 });
    const r = await scanCoverage(rep, {
      preset: presetKey,
      token,
      min,
      signal: ctl.signal,
      onProgress: checked => setRun(s => ({ ...s, checked, wait: 0 })),
      onWait: wait => setRun(s => ({ ...(s || { checked: 0 }), wait })),
    });
    setRes(ctl.signal.aborted && !r.gaps.length ? null : r);
    setRun(null);
  };

  const row = g => html`<button class="item" onClick=${() => onJump(g.ci, g.path)} title="Diese Stelle im Editor öffnen">
    <span class="count">${pct(g.inc)}</span>
    <span class="grow small">
      ${g.type === 'answer'
        ? html`Nach <b>${de(lineText(rep, g.ci, g.path)) || 'der Grundstellung'}</b> hast du keinen Zug.`
        : html`<b>${moveLabel(g.fen)}${de(g.san)}</b> <span class="muted">nach ${de(lineText(rep, g.ci, g.path)) || 'der Grundstellung'} · spielen dort ${pct(g.share)}</span>`}
    </span>
  </button>`;

  const missing = res ? res.gaps.filter(g => g.type !== 'end') : [];
  const ends = res ? res.gaps.filter(g => g.type === 'end') : [];

  return html`<div class="card" id="coverage-panel">
    <h2 class="flat">Fehlende Gegnerzüge finden</h2>
    <p class="muted small">Geht dein Repertoire vom ersten Zug an durch und fragt die Lichess-Datenbank, was Gegner in deinen Stellungen spielen. Gemeldet werden Züge, die oft genug vorkommen, aber in deinem Repertoire fehlen. Seltene Stellungen werden gar nicht erst geprüft, deshalb sind es meist nur einige Dutzend Stellungen.</p>
    <div class="grid2 cover-opts">
      <label class="small">Spielstärke der Gegner
        <select value=${presetKey} disabled=${!!run} onChange=${e => setSettings({ coverDb: e.target.value })}>
          ${Object.entries(PRESETS).map(([k, p]) => html`<option value=${k}>${p.label.replace(/^Lichess – /, '')}</option>`)}
        </select>
      </label>
      <label class="small">Melden, wenn der Zug vorkommt in mindestens
        <select value=${min} disabled=${!!run} onChange=${e => setSettings({ coverMin: +e.target.value })}>
          ${[[0.05, 20, '5 %'], [0.02, 50, '2 %'], [0.01, 100, '1 %'], [0.005, 200, '0,5 %']].map(([v, k, t]) => html`<option value=${v}>1 von ${k} Partien (${t})</option>`)}
        </select>
      </label>
    </div>
    <p class="muted small">Je seltener die Schwelle, desto gründlicher, aber desto länger dauert die Prüfung. 1 von 100 ist für ein ernsthaftes Repertoire eine gute Grenze.</p>
    ${!token
      ? html`<div class="muted small">Dafür ist die Lichess-Anmeldung nötig. Lichess gibt seine Partiendatenbank nur für angemeldete Nutzer frei.</div>
          <div class="row"><button class="btn primary" onClick=${() => startLogin({ name: 'rep', repId: rep.id })}>Mit Lichess anmelden</button></div>`
      : run
        ? html`<div class="stack tight">
            <div class="progress busy"><div></div></div>
            <div class="row between">
              <span class="muted small">${run.wait ? `Lichess bremst kurz, es geht in ${run.wait} s weiter … (${run.checked} Stellungen geprüft)` : `${run.checked} Stellungen geprüft …`}</span>
              <button class="btn small" onClick=${() => abort.current.abort()}>Abbrechen</button>
            </div>
          </div>`
        : html`<button class="btn primary" onClick=${start}>${res ? 'Erneut prüfen' : 'Fehlende Gegnerzüge finden'}</button>`}
    ${res && html`
      ${res.error && html`<div class="msg bad">${res.error}</div>`}
      ${res.truncated && html`<div class="muted small">Nach ${res.checked} Stellungen gestoppt – die wichtigsten Lücken stehen unten.</div>`}
      ${!res.gaps.length && !res.error && html`<div class="muted small">Keine Lücken über der Schwelle gefunden (${res.checked} Stellungen geprüft).</div>`}
      ${missing.length > 0 && html`<div class="eyebrow">Fehlende Gegnerzüge (${missing.length})</div><div class="list cover">${missing.map(row)}</div>`}
      ${ends.length > 0 && html`<div class="eyebrow">Variante endet, Gegner spielt weiter (${ends.length})</div><div class="list cover">${ends.map(row)}</div>`}
    `}
  </div>`;
}

const RESULT = { white: '1-0', black: '0-1' };
const MIN_ELO = [2200, 2400, 2600];
const fmtDate = g => (g.date ? `${g.date.slice(6, 8)}.${g.date.slice(4, 6)}.${g.date.slice(0, 4)}` : g.month ? `${g.month.slice(5, 7)}/${g.month.slice(0, 4)}` : String(g.year || ''));
const fmtShort = g => (g.date ? `${g.date.slice(6, 8)}.${g.date.slice(4, 6)}.${g.date.slice(2, 4)}` : g.month ? `${g.month.slice(5, 7)}/${g.month.slice(2, 4)}` : String(g.year || '')); // Tabelle: Jahr zweistellig
const sortDate = g => (g.date ? +g.date : g.month ? +g.month.replace('-', '') * 100 : (g.year || 0) * 10000);
const avgElo = g => ((g.white.rating || 0) + (g.black.rating || 0)) / 2;
/** „Weiß, Fabiano“ -> „Weiß, F.“ (Platz für die Elo); Namen ohne Komma bleiben, wie sie sind. */
const shortName = n => {
  const m = String(n || '').match(/^([^,]+),\s*(\S)/);
  return m ? `${m[1].trim()}, ${m[2]}.` : String(n || '');
};
/**
 * Relevanz wie in ChessBase: starke Spieler oben, neue Partien oben. Elo-Schnitt minus 10 Punkte je Monat Alter,
 * Schnellschach -40, Blitz -80. Beispiel: 2750 vor einem Jahr (2630) liegt vor 2550 von diesem Monat.
 */
const NOW_MONTHS = (() => { const d = new Date(); return d.getFullYear() * 12 + d.getMonth() + 1; })();
const relevance = g => {
  const d = sortDate(g);
  const age = d ? Math.max(0, NOW_MONTHS - (Math.floor(d / 10000) * 12 + (Math.floor(d / 100) % 100 || 6))) : 60;
  return avgElo(g) - 10 * age - (g.speed === 'Schnellschach' ? 40 : g.speed === 'Blitz' ? 80 : 0);
};
const SORTS = {
  rel: (a, b) => relevance(b) - relevance(a),
  date: (a, b) => sortDate(b) - sortDate(a) || avgElo(b) - avgElo(a),
  we: (a, b) => (b.white.rating || 0) - (a.white.rating || 0) || sortDate(b) - sortDate(a),
  be: (a, b) => (b.black.rating || 0) - (a.black.rating || 0) || sortDate(b) - sortDate(a),
};

/**
 * Partien von Spitzenspielern mit der aktuellen Stellung: bis 2025 aus der Lichess-Meisterdatenbank (Auswahl der
 * stärksten), ab 2026 aus der eigenen Sammlung der Lichess-Übertragungen (lib/collection.js). Sortierbar nach Datum
 * und Elo; eine Partie lässt sich durchspielen und ab hier in die Notation übernehmen.
 */
/** Lädt die Partien zur Stellung (eigene Sammlung ab 2026 + Lichess-Meister bis 2025), nur solange `active`. */
function useModelGames(fen, token, active) {
  const [state, setState] = useState({ fen: null, games: null, total: 0, error: '', partial: '' });
  useEffect(() => {
    if (!active) return;
    let live = true;
    const t = setTimeout(async () => {
      const [mine, masters] = await Promise.allSettled([
        collectionGames(fen),
        token ? masterGamesList(fen, token, GAMES_FROM - 1) : Promise.resolve([]),
      ]);
      if (!live) return;
      const games = [];
      let total = 0;
      if (mine.status === 'fulfilled') {
        games.push(...mine.value.games);
        total = mine.value.total;
      }
      if (masters.status === 'fulfilled') {
        const pos = posFromFen(fen);
        for (const g of masters.value) {
          const move = g.uci ? parseUci(g.uci) : null;
          let san = '';
          if (move && pos.isLegal(move)) san = makeSan(pos, normalizeMove(pos, move)); // Rochade kommt als e1g1
          games.push({ ...g, src: 'm', san, speed: '' });
        }
      }
      const fail = [mine, masters].filter(r => r.status === 'rejected');
      setState({
        fen,
        games,
        total,
        error: fail.length === 2 ? 'Die Partien konnten gerade nicht geladen werden. Bist du online?' : '',
        partial: fail.length === 1 ? (mine.status === 'rejected' ? 'Partien ab 2026 konnten gerade nicht geladen werden.' : 'Meisterpartien bis 2025 (Lichess) konnten gerade nicht geladen werden.') : '',
      });
    }, 350);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [fen, active, token]);
  return [state.fen === fen ? state : null, setState];
}

// „nur klassisch“: Bedenkzeit aus der Sammlung, dazu der Turniername (viele Übertragungen haben keine Bedenkzeit,
// und die Lichess-Meisterpartien liefern sie gar nicht). Turniernamen der Meisterpartien kommen aus deren PGN und
// werden gemerkt.
const FAST_EVENT = /blitz|bullet|armageddon|speed ?chess|titled|rapid|rápid|schnell|tie-?break|play-?offs?|esports|\b960\b|freestyle|chess ?com open/i;
const M_EVENTS = (() => {
  try {
    return new Map(JSON.parse(localStorage.getItem('zt-mevents') || '[]'));
  } catch {
    return new Map();
  }
})();
const saveEvents = () => {
  try {
    localStorage.setItem('zt-mevents', JSON.stringify([...M_EVENTS].slice(-4000)));
  } catch {
    // Speicher voll: nur für diese Sitzung
  }
};
const eventOf = g => g.event || M_EVENTS.get(g.id) || '';
// Im Zweifel drin lassen: nur was erkennbar Schnell- oder Blitzschach ist, fliegt raus
const isSlow = g => g.speed !== 'Blitz' && g.speed !== 'Schnellschach' && !FAST_EVENT.test(eventOf(g));

/** Lädt die Turniernamen der relevantesten Meisterpartien nach (nur bei „klassisch“, höchstens 40 je Stellung), damit Blitz- und Schnellturniere erkannt werden. */
function useMasterEvents(games, on, token) {
  const [, bump] = useReducer(x => x + 1, 0);
  useEffect(() => {
    if (!on || !games || !token) return;
    const todo = games.filter(g => g.src === 'm' && !M_EVENTS.has(g.id)).sort(SORTS.rel).slice(0, 40);
    if (!todo.length) return;
    let live = true;
    (async () => {
      for (let i = 0; i < todo.length && live; i += 3) {
        await Promise.all(todo.slice(i, i + 3).map(async g => {
          try {
            const m = (await masterPgn(g.id, token)).match(/\[Event "([^"]*)"\]/);
            M_EVENTS.set(g.id, m ? m[1] : '');
          } catch {
            // nicht erreichbar: Partie bleibt drin
          }
        }));
        saveEvents();
        if (live) bump();
      }
    })();
    return () => {
      live = false;
    };
  }, [games, on, token]);
}

/** Filter und Reihenfolge aus den Einstellungen (gemeinsam für den Reiter und die Liste unter dem Brett). */
function pickGames(cur, settings) {
  const sort = SORTS[settings.gamesOrder] ? settings.gamesOrder : 'rel'; // neuer Name: alte Einstellung „gamesSort“ (Datum) gilt nicht mehr
  const minElo = MIN_ELO.includes(settings.gamesMinElo) ? settings.gamesMinElo : 2200;
  const slowOnly = !!settings.gamesSlow;
  const list = cur && cur.games
    ? cur.games
        .filter(g => avgElo(g) >= minElo && (!slowOnly || isSlow(g)))
        .sort(SORTS[sort])
    : [];
  return { sort, minElo, slowOnly, list };
}

/** Partie zum Ansehen laden (Viewer mit „Bis hier in die Notation“). */
function useGameView(token, onError) {
  const [view, setView] = useState(null); // { pgn, game }
  const [busy, setBusy] = useState(null);
  const show = async g => {
    setBusy(g.id);
    try {
      setView({ pgn: g.src === 'bc' ? await collectionPgn(g) : await masterPgn(g.id, token), game: g });
    } catch (err) {
      onError('Die Partie konnte nicht geladen werden.');
    }
    setBusy(null);
  };
  return { view, setView, busy, show };
}

/**
 * Kompakte Partienliste unter dem Brett (wie in ChessBase): füllt den freien Platz, scrollt innen. Gleiche
 * Reihenfolge und Filter wie im Reiter „Partien“.
 */
function BoardGames({ fen, token, orientation, settings, setSettings, onPlayLine, onAll }) {
  const [cur, setState] = useModelGames(fen, token, true);
  const { view, setView, busy, show } = useGameView(token, msg => setState(s => ({ ...s, partial: msg })));
  useMasterEvents(cur && cur.games, !!settings.gamesSlow, token);
  const { sort, list } = pickGames(cur, settings);
  return html`<div class="board-games"><div class="bg-inner">
    <div class="bg-head small">
      <b>Partien</b>
      ${!cur && html`<span class="muted">lädt …</span>`}
      <span class="grow"></span>
      <${GamesFilter} settings=${settings} setSettings=${setSettings} />
      <button class="link small muted" onClick=${onAll} title="Größere Liste mit Turnier und Quellen (Reiter „Partien“)">⤢</button>
    </div>
    ${cur && (cur.error || cur.partial) && html`<div class="muted small bg-msg">${cur.error || cur.partial}</div>`}
    <div class="bg-list">
      ${cur && cur.games && (list.length
        ? html`<table class="games-table compact">
            <thead><tr>
              <th>Weiß</th>${sortHead(sort, setSettings, 'we', 'Elo', 'right')}<th>Schwarz</th>${sortHead(sort, setSettings, 'be', 'Elo', 'right')}
              <th></th><th>Zug</th>${sortHead(sort, setSettings, 'date', 'Datum', 'right')}
            </tr></thead>
            <tbody>
            ${list.map(g => html`<tr class=${busy === g.id ? 'busy' : ''} onClick=${() => show(g)} title=${[`${g.white.name} – ${g.black.name}`, eventOf(g), g.speed, fmtDate(g)].filter(Boolean).join(' · ')}>
              <td class="pl">${shortName(g.white.name)}</td><td class="right elo">${g.white.rating || ''}</td>
              <td class="pl">${shortName(g.black.name)}</td><td class="right elo">${g.black.rating || ''}</td>
              <td class="nowrap">${RESULT[g.winner] || '½-½'}</td>
              <td class="nowrap">${g.san ? moveText(fen, g.san) : html`<span class="muted">Ende</span>`}</td>
              <td class="nowrap muted right">${fmtShort(g)}</td>
            </tr>`)}
          </tbody></table>`
        : html`<div class="muted small bg-msg">Keine Partien von Spitzenspielern mit dieser Stellung.</div>`)}
    </div>
  </div>
  ${view && html`<${GameViewer} pgn=${view.pgn} game=${view.game} fen=${fen} orientation=${orientation} onClose=${() => setView(null)}
    onTake=${ucis => { setView(null); onPlayLine(ucis); }} />`}
  </div>`;
}

/** Spaltenkopf zum Sortieren; nochmal klicken: zurück zur Relevanz. */
const sortHead = (sort, setSettings, k, label, cls = '') => html`<th class=${`sortable ${cls} ${sort === k ? 'on' : ''}`}
  title=${sort === k ? 'Wieder nach Relevanz sortieren' : `Nach ${k === 'date' ? 'Datum (neueste zuerst)' : k === 'we' ? 'Elo von Weiß' : 'Elo von Schwarz'} sortieren`}
  onClick=${() => setSettings({ gamesOrder: sort === k ? 'rel' : k })}>${label}${sort === k ? ' ▾' : ''}</th>`;

/** Reihenfolge, Elo-Schnitt und „nur klassisch“ (Reiter „Partien“ und Liste unter dem Brett). */
function GamesFilter({ settings, setSettings }) {
  const { sort, minElo, slowOnly } = pickGames(null, settings);
  return html`<span class="row games-filter">
    <select class="auto small" value=${sort} onChange=${e => setSettings({ gamesOrder: e.target.value })} title="Reihenfolge: Relevanz = starke Spieler und neue Partien oben">
      <option value="rel">Relevanz</option><option value="date">Neueste</option><option value="we">Elo Weiß</option><option value="be">Elo Schwarz</option>
    </select>
    <select class="auto small" value=${minElo} onChange=${e => setSettings({ gamesMinElo: +e.target.value })} title="Elo-Schnitt beider Spieler mindestens">
      ${MIN_ELO.map(v => html`<option value=${v}>ab ${v}</option>`)}
    </select>
    <label class="check small" title="Schnellschach- und Blitzpartien ausblenden"><input type="checkbox" checked=${slowOnly} onChange=${e => setSettings({ gamesSlow: e.target.checked })} /> klassisch</label>
  </span>`;
}

function ModelGamesPanel({ fen, token, orientation, active, settings, setSettings, onPlayLine }) {
  const [cur, setState] = useModelGames(fen, token, active);
  const { view, setView, busy, show } = useGameView(token, msg => setState(s => ({ ...s, partial: msg })));
  useMasterEvents(cur && cur.games, !!settings.gamesSlow, token);
  const { sort, minElo, slowOnly, list } = pickGames(cur, settings);


  const head = (k, label, title, cls = '') => sortHead(sort, setSettings, k, label, cls);
  return html`<div class="card stack tight games-panel">
    <div class="row between">
      <h3 class="flat">Partien <span class="muted small">Spitzenspieler mit dieser Stellung</span></h3>
      <span class="row">
        <${GamesFilter} settings=${settings} setSettings=${setSettings} />
      </span>
    </div>
    ${active && html`
      ${cur && cur.error && html`<div class="msg bad small">${cur.error}</div>`}
      ${cur && cur.partial && html`<div class="muted small">${cur.partial}</div>`}
      ${!cur && html`<span class="muted small">lädt …</span>`}
      ${cur && cur.games && (list.length
        ? html`<div class="games-scroll"><table class="table games-table">
            <thead><tr>
              <th>Weiß</th>${head('we', 'Elo', 'Nach Elo von Weiß sortieren (nochmal klicken: Relevanz)', 'right')}
              <th>Schwarz</th>${head('be', 'Elo', 'Nach Elo von Schwarz sortieren (nochmal klicken: Relevanz)', 'right')}
              <th>Erg.</th><th>Zug</th>
              ${head('date', 'Datum', 'Nach Datum sortieren, neueste zuerst (nochmal klicken: Relevanz)')}
            </tr></thead>
            <tbody>
              ${list.map(g => html`<tr class=${busy === g.id ? 'busy' : ''} onClick=${() => show(g)} title=${[eventOf(g), g.speed].filter(Boolean).join(' · ') || 'Partie ansehen'}>
                <td class="pl" title=${g.white.name}>${shortName(g.white.name)}</td><td class="right elo">${g.white.rating || ''}</td>
                <td class="pl" title=${g.black.name}>${shortName(g.black.name)}</td><td class="right elo">${g.black.rating || ''}</td>
                <td class="nowrap">${RESULT[g.winner] || '½-½'}</td>
                <td class="nowrap">${g.san ? moveText(fen, g.san) : html`<span class="muted">Ende</span>`}</td>
                <td class="nowrap muted" title=${fmtDate(g)}>${fmtShort(g)}</td>
              </tr>`)}
            </tbody>
          </table></div>`
        : html`<div class="muted small">Keine Partien mit dieser Stellung${minElo > 2200 || slowOnly ? ' (Filter beachten)' : ''}.</div>`)}
      <p class="muted small">
        ${cur && cur.total > 0 ? `Seit ${GAMES_FROM}: ${cur.total.toLocaleString('de-DE')} Partie${cur.total === 1 ? '' : 'n'} (Elo-Schnitt ab 2200)${cur.games.filter(g => g.src === 'bc').length < cur.total ? ', gezeigt werden die stärksten und neuesten' : ''}. ` : ''}
        ${sort === 'rel' ? 'Relevanz: starke Spieler und neue Partien oben (Elo-Schnitt, je Monat Alter etwas weniger). ' : ''}Elo-Filter: Schnitt beider Spieler.
        Bis ${GAMES_FROM - 1}: Auswahl der stärksten Meisterpartien von Lichess.
        Partien ab ${GAMES_FROM}: Lichess-Übertragungen, Lizenz CC BY-SA 4.0.
      </p>
      ${!token && html`<p class="muted small">Für die Meisterpartien bis ${GAMES_FROM - 1} ist die Lichess-Anmeldung nötig (siehe Reiter „Datenbank“).</p>`}
    `}
    ${view && html`<${GameViewer} pgn=${view.pgn} game=${view.game} fen=${fen} orientation=${orientation} onClose=${() => setView(null)}
      onTake=${ucis => { setView(null); onPlayLine(ucis); }} />`}
  </div>`;
}

function mainline(pgn) {
  const game = parsePgn(pgn)[0];
  if (!game) return [];
  const pos = startingPosition(game.headers).unwrap();
  const plies = [{ fen: makeFen(pos.toSetup()) }];
  for (const d of game.moves.mainline()) {
    const move = parseSan(pos, d.san);
    if (!move) break;
    const label = moveLabel(makeFen(pos.toSetup()));
    const last = moveKeys(pos, move);
    const uci = makeUci(move);
    const san = makeSanAndPlay(pos, move);
    plies.push({ san, label, last, uci, fen: makeFen(pos.toSetup()) });
  }
  return plies;
}

function GameViewer({ pgn, game, fen, orientation, onClose, onTake }) {
  const plies = useRef(null);
  if (!plies.current) plies.current = mainline(pgn);
  const list = plies.current;
  const found = useRef(list.findIndex(p => epdOf(p.fen) === epdOf(fen))).current; // -1: Stellung kommt in der Partie nicht vor
  const start = Math.max(0, found);
  const [i, setI] = useState(start);
  const [copied, setCopied] = useState(false);
  const at = useRef(i);
  at.current = i;
  const box = useRef(null);

  useEffect(() => {
    const h = ev => {
      const n = at.current;
      if (ev.key === 'ArrowLeft') setI(Math.max(0, n - 1));
      else if (ev.key === 'ArrowRight') setI(Math.min(list.length - 1, n + 1));
      else if (ev.key === 'Escape') onClose();
      else return;
      ev.preventDefault();
      ev.stopPropagation();
    };
    window.addEventListener('keydown', h, true);
    return () => window.removeEventListener('keydown', h, true);
  }, []);
  useEffect(() => {
    const el = box.current && box.current.querySelector('.mv.cur');
    if (el) el.scrollIntoView({ block: 'nearest' });
  }, [i]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(pgn);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Kopieren nicht erlaubt
    }
  };
  const take = () => onTake(list.slice(start + 1, i + 1).map(p => p.uci));

  const p = list[i] || { fen };
  return html`<div class="modal" onClick=${e => e.target === e.currentTarget && onClose()}>
    <div class="modal-box">
      <div class="row between">
        <div><b>${game.white.name}</b> <span class="muted">${game.white.rating}</span> – <b>${game.black.name}</b> <span class="muted">${game.black.rating}</span>
          <span class="muted small"> · ${RESULT[game.winner] || '½-½'} · ${fmtDate(game)}${game.event ? ' · ' + game.event : ''}</span></div>
        <button class="btn ghost small" onClick=${onClose}>Schließen</button>
      </div>
      <div class="viewer">
        <div>
          <${Board} orientation=${orientation} fen=${p.fen} lastMove=${p.last} />
          <div class="row nav">
            <button class="btn small" onClick=${() => setI(0)}>⏮</button>
            <button class="btn small" onClick=${() => setI(Math.max(0, i - 1))}>◀</button>
            <button class="btn small" onClick=${() => setI(Math.min(list.length - 1, i + 1))}>▶</button>
            <button class="btn small" onClick=${() => setI(list.length - 1)}>⏭</button>
            <span class="muted small">← → blättern · Esc schließt</span>
          </div>
          <div class="row">
            ${onTake && found >= 0 && html`<button class="btn small primary" disabled=${i <= start} onClick=${take}
              title=${i <= start ? 'Erst in der Partie vorblättern, dann bis zu diesem Zug übernehmen' : 'Die Züge ab deiner Stellung bis hierhin als Variante in die Notation übernehmen'}>Bis hier in die Notation</button>`}
            <button class="btn small" onClick=${copy} title="Ganze Partie als PGN kopieren">${copied ? 'Kopiert ✓' : 'PGN kopieren'}</button>
          </div>
        </div>
        <div class="tree" ref=${box}>
          ${list.slice(1).map((m, k) => html`<span class=${`mv ${k + 1 === i ? 'cur' : ''} ${k + 1 === start ? 'here' : ''}`} onClick=${() => setI(k + 1)}>
            ${(whiteLabel(m.label) || k === 0) && html`<span class="no">${m.label}</span>`}${de(m.san)}
          </span>`)}
        </div>
      </div>
    </div>
  </div>`;
}
