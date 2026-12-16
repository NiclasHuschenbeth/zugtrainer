import { html, render, useEffect, useRef, useState } from 'preact';
import { INITIAL_FEN } from 'chessops/fen.js';
import { kvSet, loadAll } from './lib/storage.js';
import { dayKey, gradeCard, keyStats } from './lib/srs.js';
import { positionVisits } from './lib/analysis.js';
import { finishLogin } from './lib/lichess.js';
import { RepertoireView, RepertoiresView } from './ui/repertoires.js';
import { CourseChoice, defaultPick } from './ui/coursechoice.js';
import { GapsView } from './ui/gaps.js';
import { Menu, MenuItem } from './ui/menu.js';
import { Trainer } from './ui/trainer.js';
import { KeyTrainer } from './ui/keypos.js';
import { Editor } from './ui/editor.js';
import { Scrim } from './ui/scrim.js';
import { MaiaTest } from './ui/maiatest.js';
import { setBoardPrefs } from './ui/board.js';
import { ComboEditor } from './ui/combo.js';
import { comboProgress, resolveCombo } from './lib/combo.js';
import { BoardSettings } from './ui/boardsettings.js';
import './lib/theme.js';
import { Gate } from './ui/gate.js';
import { CONFIG } from './config.js';
import { AccountDialog, LinkLogin } from './ui/account.js';
import { FeedbackDialog } from './ui/feedback.js';
import { cloudEnabled, currentSession, deleteAccount, fetchCourses, fetchCourseVersions, maySignedIn, onAuthChange, sendFeedback, sendLoginLink, signOut, supabaseRemote, takeLoginHash, verifyCode, verifyLinkToken } from './lib/cloud.js';
import { derived, parseRepertoirePgn } from './lib/repertoire.js';
import { emptySync, isCourseId, runSync } from './lib/sync.js';

const SYNC_KEYS = ['repertoires', 'progress', 'activity', 'settings', 'sync'];

// Kurs-Aktualisierung: gleiche Kapitel in gleicher Reihenfolge? Sonst passen eigene Zugbereiche pro Kapitel nicht mehr.
const sameChapters = (a, b) => a.length === b.length && a.every((c, i) => c.name === b[i].name);
const dropRanges = (settings, ids) => {
  const ranges = { ...(settings.ranges || {}) };
  ids.forEach(id => delete ranges[id]);
  // Eine Auswahl einzelner Kapitel hängt ebenfalls an den Kapitelnummern
  const clean = map => Object.fromEntries(Object.entries(map || {}).filter(([id, v]) => !(ids.includes(id) && String(v).startsWith('ch:'))));
  return { ...settings, ranges, scopes: clean(settings.scopes), keyScopes: clean(settings.keyScopes), updatedAt: Date.now() };
};

// Installations-Hinweis (Chrome/Android): Ereignis früh abfangen, die Oberfläche zeigt es später an
window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault();
  window.__installPrompt = e;
  window.dispatchEvent(new Event('zt-install'));
});

// Ansicht <-> Adresse, auf Deutsch (#/repertoire/kurs-473844-basis, #/lernen/<id>/wiederholen/3, #/testpartie/<id> ...):
// "Zurück" und Neuladen führen zur selben Ansicht. Alte englische Adressen (#/rep/…, #/scrim/…) funktionieren weiter.
const PATH = { rep: 'repertoire', edit: 'editor', scrim: 'testpartie' };
const PATH_BACK = { repertoire: 'rep', editor: 'edit', testpartie: 'scrim', rep: 'rep', edit: 'edit', scrim: 'scrim' };
const MODE = { learn: 'lernen', review: 'wiederholen', keys: 'schluesselstellungen' };
const MODE_BACK = { lernen: 'learn', wiederholen: 'review', schluesselstellungen: 'keys', learn: 'learn', review: 'review', keys: 'keys' };
const idToUrl = id => String(id).replace(/^course-/, 'kurs-');
const idFromUrl = id => decodeURIComponent(String(id)).replace(/^kurs-/, 'course-');
const viewToHash = v => {
  if (PATH[v.name] && v.repId) return `#/${PATH[v.name]}/${idToUrl(v.repId)}`;
  if (v.name === 'train' && v.repId) return v.mode === 'practice' ? `#/repertoire/${idToUrl(v.repId)}` : `#/training/${idToUrl(v.repId)}/${MODE[v.mode] || v.mode}${v.chapter != null ? '/' + [].concat(v.chapter).join(',') : ''}`;
  if (v.name === 'gaps' || v.name === 'games' || v.name === 'compare') return '#/luecken';
  if (v.name === 'combo') return '#/kombinieren';
  if (['analyse', 'maia-test'].includes(v.name)) return `#/${v.name}`;
  return '#/';
};
const hashToView = h => {
  const [n, rawId, rawMode, ch] = h.replace(/^#\/?/, '').split('/');
  const id = rawId ? idFromUrl(rawId) : rawId;
  const name = PATH_BACK[n];
  if (name && id) return { name, repId: id, ...(name === 'rep' ? {} : { backTo: { name: 'rep', repId: id } }) };
  const mode = MODE_BACK[rawMode];
  if ((n === 'training' || n === 'train') && id && mode) {
    return { name: 'train', repId: id, mode, chapter: ch !== undefined && ch !== '' ? (ch.includes(',') ? ch.split(',').map(Number) : +ch) : null, focusKey: null, visits: null, nonce: Date.now(), backTo: { name: 'rep', repId: id } };
  }
  if (n === 'luecken' || n === 'games' || n === 'compare') return { name: 'gaps' };
  if (n === 'kombinieren' || n === 'combo') return { name: 'combo' };
  if (['analyse', 'maia-test'].includes(n)) return { name: n };
  return { name: 'home' };
};

// Seitentitel (Tab/Lesezeichen) passend zur Ansicht
const TITLE = { home: 'Start', analyse: 'Analyse', gaps: 'Lücken finden', games: 'Lücken finden', compare: 'Lücken finden', combo: 'Repertoires kombinieren', scrim: 'Testpartie', edit: 'Editor', rep: 'Repertoire' };
const TRAIN_TITLE = { learn: 'Lernen', review: 'Wiederholen', keys: 'Schlüsselstellungen', practice: 'Üben' };
const titleOf = (v, reps) => {
  const r = v.repId && reps ? reps.find(x => x.id === v.repId) : null;
  const what = v.name === 'train' ? TRAIN_TITLE[v.mode] || 'Training' : TITLE[v.name];
  const parts = [what, r && r.name].filter(Boolean);
  return parts.length && v.name !== 'home' ? `${parts.join(' · ')} – Modern Chess Trainer` : 'Modern Chess Trainer – Eröffnungen trainieren';
};

function App() {
  const [db, setDb] = useState(null);
  const [view, setView] = useState({ name: 'home' });
  const dbRef = useRef(null);
  const [account, setAccountState] = useState(null);
  const accountRef = useRef(null);
  const [syncStatus, setSyncStatus] = useState('idle'); // idle | syncing | error | offline
  const [showAccount, setShowAccount] = useState(false);
  const [linkToken, setLinkToken] = useState(() => takeLoginHash()); // Link aus der Anmeldemail, wartet auf Klick
  const [showBoard, setShowBoard] = useState(false);
  const [showFeedback, setShowFeedback] = useState(false);
  const [loginNote, setLoginNote] = useState(null); // Rückmeldung nach der Anmeldung: loading | found | none | error
  const [entitled, setEntitled] = useState([]); // freigeschaltete Kurse [{ id, name, color, version }] (vom letzten Abgleich)
  // Zugangssperre (vorerst): nur mit mindestens einem freigeschalteten Kurs. 'unknown' bis zur ersten Prüfung nach der Anmeldung.
  const [access, setAccess] = useState('unknown');
  const [authChecked, setAuthChecked] = useState(false);
  const [choice, setChoice] = useState(null); // Kursauswahl offen: { first: bool }
  const [courseBusyAdd, setCourseBusyAdd] = useState(null);
  const firstLogin = useRef(false);
  // Analyse-Brett: Stand bleibt auch nach dem Neuladen der Seite erhalten (nur in diesem Browser)
  const scratch = useRef(null);
  if (!scratch.current) {
    let saved = null;
    try {
      saved = JSON.parse(localStorage.getItem('zt-analyse') || 'null');
    } catch (e) {}
    scratch.current = saved && saved.rep && saved.rep.chapters && saved.rep.chapters.length
      ? saved
      : { rep: { id: 'analyse', name: 'Analyse', color: 'white', chapters: [{ name: 'Analyse', startFen: INITIAL_FEN, children: [] }] }, at: null };
  }
  const keepScratch = () => {
    try {
      localStorage.setItem('zt-analyse', JSON.stringify(scratch.current));
    } catch (e) {}
  };
  const [courseNote, setCourseNote] = useState(null); // Namen gerade aktualisierter Kurse
  const [courseBusy, setCourseBusy] = useState(null);
  // Brett-Einstellungen auf die ganze Seite anwenden (Farben und Größe über CSS, Verhalten über board.js)
  const st = db && db.settings;
  useEffect(() => {
    if (!st) return;
    document.documentElement.dataset.board = st.boardTheme || 'modern';
    document.documentElement.dataset.bsize = String(st.boardSize || 3);
    // Mit dem Griff gezogene Größe hat Vorrang vor der Stufe aus den Einstellungen
    if (st.boardPx) document.documentElement.style.setProperty('--board-px', st.boardPx + 'px');
    else document.documentElement.style.removeProperty('--board-px');
    document.body.dispatchEvent(new Event('chessground.resize'));
    setBoardPrefs({ showDests: st.showDests !== false, anim: st.anim !== false, input: st.moveInput || 'both', onResize: px => setSettings({ boardPx: px }) });
  }, [st && st.boardTheme, st && st.boardSize, st && st.boardPx, st && st.showDests, st && st.anim, st && st.moveInput]);
  const syncing = useRef(false);
  const entitledIds = useRef(null); // freigeschaltete Kurs-IDs (Set), sobald der Server sie einmal geliefert hat
  const again = useRef(false);
  const timer = useRef(null);
  const watching = useRef(false);
  const routeReady = useRef(false);

  // patch: Objekt oder Funktion (aktueller Stand) => Objekt. opts.fromSync: Änderung stammt vom Abgleich selbst.
  const update = (p, opts = {}) => {
    const patch = typeof p === 'function' ? p(dbRef.current) : p;
    const next = { ...dbRef.current, ...patch };
    dbRef.current = next;
    for (const k of Object.keys(patch)) kvSet(k, next[k]).catch(err => console.error('Speichern fehlgeschlagen', err));
    setDb(next);
    if (!opts.fromSync && accountRef.current && SYNC_KEYS.some(k => k in patch)) scheduleSync();
  };

  const scheduleSync = (ms = 4000) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(doSync, ms);
  };

  /**
   * Freigeschaltete Kurse (Ablefy) als Repertoire `course-<id>` auf diesem Gerät anlegen und aktuell halten.
   * Der Kursinhalt wird nicht ins Konto kopiert (siehe sync.js); abgeglichen werden nur der Lernfortschritt und
   * die Liste der vom Nutzer gelöschten Kurse (settings.coursesRemoved), damit sie nicht wiederkommen.
   */
  const META = 1; // Stand der Metadaten-Angleichung für bearbeitete Kurs-Kopien
  const preloadCourses = async () => {
    try {
      // Erst nur die Versionsnummern holen; den Kursinhalt (mehrere MB) nur für neue oder geänderte Kurse.
      // Deshalb gilt: jede Änderung an einem Kurs in der Datenbank braucht version + 1.
      const list = await fetchCourseVersions();
      setEntitled(list);
      entitledIds.current = new Set(list.map(r => String(r.id)));
      setAccess(list.length ? 'ok' : 'none');
      saveAccess(accountRef.current, list.length > 0);
      let cur = dbRef.current;
      const removed = { ...(cur.settings.coursesRemoved || {}) };
      const chosenBefore = !!cur.settings.coursesChosen;
      if (!chosenBefore) {
        // Noch keine Auswahl getroffen: nichts Neues laden, erst fragen (vorhandene Kurse bleiben bis dahin)
        for (const r of list) if (!cur.repertoires.some(x => x.id === 'course-' + r.id)) removed[r.id] = true;
        if (list.length) setChoice(c => c || { first: true });
      } else {
        // Neu gekaufte Kurse (noch nie in der Auswahl gesehen) automatisch laden
        const known = cur.settings.coursesKnown || {};
        const fresh = list.filter(r => !known[r.id]);
        if (fresh.length) {
          const coursesKnown = { ...known };
          for (const r of fresh) {
            coursesKnown[r.id] = true;
            delete removed[r.id];
          }
          update(c => {
            const cr = { ...(c.settings.coursesRemoved || {}) };
            for (const r of fresh) delete cr[r.id];
            return { settings: { ...c.settings, coursesKnown, coursesRemoved: cr, updatedAt: Date.now() } };
          });
          cur = dbRef.current;
        }
      }
      // Auf einem anderen Gerät ausgeblendete Kurse auch hier aus der Liste nehmen (Lernstand bleibt)
      const hidden = cur.repertoires.filter(r => isCourseId(r.id) && !r.locked && removed[r.id.slice('course-'.length)]).map(r => r.id);
      if (chosenBefore && hidden.length) update(c => ({ repertoires: c.repertoires.filter(r => !hidden.includes(r.id)) }));
      const oldSeen = cur.settings.coursesSeen || {}; // frühere Fassung: Versionsstand stand in den Einstellungen
      const localVersion = (r, courseId) => r.courseVersion || (typeof oldSeen[courseId] === 'number' ? oldSeen[courseId] : 1);
      const mineOf = courseId => cur.repertoires.find(r => r.id === 'course-' + courseId);
      // Kurse, die nicht mehr freigeschaltet sind (Erstattung, Entzug, Ablauf): Inhalt vom Gerät löschen, Lernstand bleibt.
      // Das passiert nur hier, also nur wenn der Server die Liste wirklich geliefert hat (nie bei Funkloch oder Fehler).
      const entitled = new Set(list.map(r => String(r.id)));
      const lost = cur.repertoires.filter(r => isCourseId(r.id) && !r.locked && !entitled.has(r.id.slice('course-'.length))).map(r => r.id);
      if (lost.length) {
        update(c => ({
          repertoires: c.repertoires.map(r =>
            lost.includes(r.id) ? { id: r.id, name: r.name, color: r.color, chapters: [], locked: true, courseVersion: 0, createdAt: r.createdAt, updatedAt: Date.now() } : r,
          ),
        }));
      }
      const need = list
        .filter(r => {
          if (removed[r.id]) return false;
          const mine = mineOf(r.id);
          // META: bearbeitete Kopien einmal nachziehen (Prioritäten/Lektionen kamen früher bei Aktualisierungen nicht mit)
          return !mine || mine.locked || (r.version || 1) > localVersion(mine, r.id) || (mine.pristine !== true && mine.courseMeta !== META);
        })
        .map(r => r.id);
      const found = { count: list.length };
      if (!need.length) return found;
      const rows = await fetchCourses(need);
      const add = [];
      const back = {}; // wieder freigeschaltete Kurse: Inhalt neu anlegen, Lernstand ist noch da
      const updated = []; // Namen der Kurse, deren Inhalt gerade ausgetauscht wurde
      const reset = []; // Kurse, deren Kapitel sich verschoben haben: eigene Zugbereiche pro Kapitel passen nicht mehr
      const patch = {}; // Änderungen an schon vorhandenen Kurs-Repertoires (Struktur und Lernstand bleiben)
      for (const row of rows) {
        const id = 'course-' + row.id;
        const version = row.version || 1;
        const hasVideos = row.videos && Object.keys(row.videos).length > 0;
        const hasKeys = row.key_solutions && Object.keys(row.key_solutions).length > 0;
        const fresh = parseRepertoirePgn(String(row.pgn || '').replace(/^﻿/, ''));
        const mine = mineOf(row.id);
        if (!mine || mine.locked) {
          if (!fresh.length) continue;
          const entry = {
            id,
            name: row.name,
            color: row.color,
            chapters: fresh,
            ...(hasKeys ? { keySolutions: row.key_solutions } : {}),
            ...(hasVideos ? { videos: row.videos } : {}),
            courseVersion: version,
            pristine: true,
            createdAt: mine ? mine.createdAt : Date.now(),
            updatedAt: Date.now(),
          };
          if (mine) back[id] = entry;
          else add.push(entry);
          continue;
        }
        const p = { courseVersion: Math.max(version, mine.courseVersion || 0) };
        if (mine.pristine === true && fresh.length) {
          // Vom Nutzer nie bearbeitet: Inhalt austauschen. Der Lernstand hängt an Stellung und Zug und bleibt erhalten.
          if (!sameChapters(mine.chapters, fresh)) reset.push(id);
          p.chapters = fresh;
          updated.push(row.name || mine.name);
        } else {
          // Bearbeitet (oder unbekannt, weil älter als dieser Merker): Namen, Lektionen und Prioritäten angleichen
          // (die Züge bleiben, wie der Nutzer sie hat) und die neue Fassung anbieten
          // Zuordnung: gleiche Kapitelzahl -> nach Reihenfolge, sonst nach gleichem Namen (selbst angelegte Kapitel bleiben unverändert)
          const byIndex = fresh.length === mine.chapters.length;
          const freshByName = new Map(fresh.map(c => [c.name, c]));
          const same = (a, b) => (a.name === b.name && (a.lesson || '') === (b.lesson || '') && !!a.priority === !!b.priority);
          const next = mine.chapters.map((c, i) => {
            const f = byIndex ? fresh[i] : freshByName.get(c.name);
            if (!f || same(c, f)) return c;
            const n = { ...c, name: f.name };
            if (f.lesson) n.lesson = f.lesson;
            else delete n.lesson;
            if (f.priority) n.priority = true;
            else delete n.priority;
            return n;
          });
          if (next.some((c, i) => c !== mine.chapters[i])) p.chapters = next;
          if (fresh.length && version > localVersion(mine, row.id)) p.updateAvailable = version;
          p.courseMeta = META;
        }
        if (hasVideos) p.videos = row.videos;
        if (row.color) p.color = row.color;
        if (hasKeys) p.keySolutions = row.key_solutions; // Lösungstexte kommen vom Kurs, nicht vom Nutzer
        patch[id] = p;
      }
      if (!add.length && !Object.keys(patch).length && !Object.keys(back).length) return found;
      update(c => {
        const have = new Set(c.repertoires.map(r => r.id));
        const fresh = add.filter(r => !have.has(r.id));
        return {
          repertoires: [...c.repertoires.map(r => (back[r.id] ? back[r.id] : patch[r.id] ? { ...r, ...patch[r.id], updatedAt: Date.now() } : r)), ...fresh],
          // Neu angelegte Kurse: den Lernfortschritt aus dem Konto beim nächsten Abgleich vollständig nachladen
          ...(fresh.length || Object.keys(back).length ? { sync: { ...c.sync, cardsPull: 0 } } : {}),
          ...(reset.length ? { settings: dropRanges(c.settings, reset) } : {}),
        };
      });
      if (updated.length) setCourseNote(updated);
      return found;
    } catch (err) {
      console.warn('Kurse konnten nicht geladen werden', err);
      return null;
    }
  };

  /** Nutzer nimmt die neue Fassung eines selbst bearbeiteten Kurses an (yes) oder behält seine eigene. */
  const answerCourseUpdate = async (id, yes, keepCopy = false) => {
    if (!yes) return update(c => ({ repertoires: c.repertoires.map(r => (r.id === id ? { ...r, updateAvailable: undefined } : r)) }));
    setCourseBusy(id);
    try {
      const [row] = await fetchCourses([id.slice('course-'.length)]);
      const fresh = row ? parseRepertoirePgn(String(row.pgn || '').replace(/^\uFEFF/, '')) : [];
      if (!fresh.length) throw new Error('leer');
      update(c => {
        const mine = c.repertoires.find(r => r.id === id);
        if (!mine) return {};
        const now = Date.now();
        const next = { ...mine, chapters: fresh, courseVersion: row.version || 1, pristine: true, revertedAt: now, updateAvailable: undefined, updatedAt: now };
        // Bisherige, selbst bearbeitete Fassung als eigenes Repertoire behalten (ohne Lernstand, damit nichts doppelt abgefragt wird)
        const copy = keepCopy && {
          id: crypto.randomUUID(),
          name: `${mine.name} (meine Fassung)`,
          color: mine.color,
          chapters: structuredClone(mine.chapters),
          ...(mine.keySolutions ? { keySolutions: mine.keySolutions } : {}),
          createdAt: now,
          updatedAt: now,
        };
        if (row.key_solutions && Object.keys(row.key_solutions).length) next.keySolutions = row.key_solutions;
        if (row.videos && Object.keys(row.videos).length) next.videos = row.videos;
        return {
          repertoires: [...c.repertoires.map(r => (r.id === id ? next : r)), ...(copy ? [copy] : [])],
          ...(sameChapters(mine.chapters, fresh) ? {} : { settings: dropRanges(c.settings, [id]) }),
        };
      });
      setCourseNote(keepCopy ? { names: [row.name], copy: true } : [row.name]);
    } catch (err) {
      console.warn('Kurs konnte nicht aktualisiert werden', err);
      alert('Die neue Fassung konnte gerade nicht geladen werden. Bitte später noch einmal versuchen.');
    }
    setCourseBusy(null);
  };

  /** Nach der ersten Anmeldung auf diesem Gerät: sagen, welche Kurse gefunden wurden (oder dass keiner da ist). */
  const reportLogin = (acc, found) => {
    if (!firstLogin.current) return;
    if (!found) return setLoginNote({ kind: 'error' });
    firstLogin.current = false;
    // Kursauswahl offen: die ersetzt die Meldung
    if (found.count && !dbRef.current.settings.coursesChosen) return setLoginNote(null);
    const names = dbRef.current.repertoires.filter(r => isCourseId(r.id) && !r.locked).map(r => r.name);
    if (!found.count) setLoginNote({ kind: 'none', email: acc.email });
    else setLoginNote(names.length ? { kind: 'found', names } : null);
  };

  // Stellungen eines Kapitels (für zurückgesetzten Lernfortschritt). Muss vor den frühen returns stehen,
  // sonst kennt doSync die Funktion nicht, solange die Zugangssperre angezeigt wird.
  const chapterKeysOf = (repId, name) => {
    const rep = (dbRef.current.repertoires || []).find(r => r.id === repId);
    const ci = rep ? rep.chapters.findIndex(c => c.name === name) : -1;
    if (ci < 0) return null;
    const d = derived(rep);
    const keys = new Set(d.chapterKeys[ci]);
    for (const k of d.keyPositions) if (k.chapter === ci) keys.add(k.id);
    return keys;
  };

  /** Gleicht mit dem Konto ab. -> true bei Erfolg */
  const doSync = async () => {
    const acc = accountRef.current;
    if (!acc || !dbRef.current) return false;
    if (!navigator.onLine) {
      setSyncStatus('offline');
      reportLogin(acc, null);
      return false;
    }
    if (syncing.current) {
      again.current = true;
      return false;
    }
    syncing.current = true;
    setSyncStatus('syncing');
    let ok = false;
    try {
      const remote = await supabaseRemote(acc.userId);
      const knewCourses = !!entitledIds.current;
      // Bearbeitete Kurse aus dem Konto nur übernehmen, wenn der Kurs hier freigeschaltet ist
      const courseOk = id => !!(entitledIds.current && entitledIds.current.has(String(id).slice('course-'.length)));
      const res = await runSync({ getDb: () => dbRef.current, update: fn => update(fn, { fromSync: true }), remote, userId: acc.userId, keysOf: chapterKeysOf, courseOk });
      setSyncStatus('idle');
      ok = true;
      reportLogin(acc, await preloadCourses());
      // Freischaltungen waren beim Abgleich noch unbekannt: bearbeitete Kurse jetzt nachholen
      if (!knewCourses && entitledIds.current && res.courseRows) again.current = true;
    } catch (err) {
      console.error('Abgleich fehlgeschlagen', err);
      setSyncStatus('error');
      reportLogin(acc, null);
    }
    syncing.current = false;
    if (again.current) {
      again.current = false;
      scheduleSync(500);
    }
    return ok;
  };

  const setAccount = s => {
    accountRef.current = s;
    setAccountState(s);
    if (!s) return;
    const d = dbRef.current;
    // Erste Anmeldung mit diesem Konto auf diesem Gerät: gleich zeigen, dass die Kurse geholt werden
    if (d && d.sync.userId !== s.userId && !firstLogin.current) {
      firstLogin.current = true;
      setLoginNote({ kind: 'loading' });
    }
    // Daten eines anderen Kontos liegen noch auf dem Gerät: nicht vermischen
    if (d && d.sync.userId && d.sync.userId !== s.userId) {
      update({ repertoires: [], progress: {}, activity: { goal: 20, days: {} }, sync: emptySync() }, { fromSync: true });
    }
    scheduleSync(300);
  };

  const watchAuth = async () => {
    if (watching.current) return;
    watching.current = true;
    await onAuthChange(setAccount);
  };

  useEffect(() => {
    const on = () => accountRef.current && scheduleSync(1000);
    const vis = () => document.visibilityState === 'visible' && accountRef.current && scheduleSync(1500);
    window.addEventListener('online', on);
    document.addEventListener('visibilitychange', vis);
    return () => {
      window.removeEventListener('online', on);
      document.removeEventListener('visibilitychange', vis);
    };
  }, []);

  useEffect(() => {
    (async () => {
      const d = await loadAll();
      // Wer schon Repertoires hat, braucht die Einführung nicht mehr
      if (d.settings.onboarded === undefined) {
        d.settings = { ...d.settings, onboarded: d.repertoires.length > 0 };
        kvSet('settings', d.settings);
      }
      // Rückkehr von der Lichess-Anmeldung?
      const login = await finishLogin();
      if (login && login.token) {
        d.settings = { ...d.settings, lichessToken: login.token };
        kvSet('settings', d.settings);
      }
      dbRef.current = d;
      setDb(d);
      if (login && login.returnTo) setView(login.returnTo);
      else if (/^#\//.test(location.hash)) {
        const v = hashToView(location.hash);
        if (v.name !== 'home') setView(v);
      }
      routeReady.current = true;
      if (maySignedIn()) {
        await watchAuth();
        const s = await currentSession().catch(() => null);
        if (s) setAccount(s);
      }
      setAuthChecked(true);
    })();
  }, []);

  useEffect(() => {
    document.title = titleOf(view, db && db.repertoires);
  }, [view, db && db.repertoires]);

  // Neue Version live? sw.js trägt die Versionsnummer. Dann einen Hinweis zum Neuladen zeigen.
  const [newVersion, setNewVersion] = useState(false);
  useEffect(() => {
    let mine = null;
    const check = async () => {
      try {
        const t = await (await fetch('sw.js', { cache: 'no-store' })).text();
        const v = (t.match(/const VERSION = '([^']+)'/) || [])[1];
        if (!v) return;
        if (mine === null) mine = v;
        else if (v !== mine) setNewVersion(true);
      } catch {
        // offline
      }
    };
    check();
    const t = setInterval(check, 10 * 60 * 1000);
    const vis = () => document.visibilityState === 'visible' && check();
    document.addEventListener('visibilitychange', vis);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', vis);
    };
  }, []);

  // Eigene PGN-Partie (Lücken finden) im Analyse-Brett öffnen, an der Stelle der Abweichung
  useEffect(() => {
    const onOpen = ev => {
      const { game, ply } = ev.detail || {};
      if (!game || !game.moves || !game.moves.length) return;
      const cur = scratch.current && scratch.current.rep;
      if (cur && cur.chapters.some(c => c.children && c.children.length) && !confirm('Die Partie ersetzt die Züge, die gerade im Analyse-Brett stehen. Fortfahren?')) return;
      const q = v => String(v || '?').replace(/"/g, "'");
      const text = `[White "${q(game.white)}"]
[Black "${q(game.black)}"]
[Result "${game.result}"]

${game.moves.map((m, i) => (i % 2 ? '' : `${i / 2 + 1}. `) + m).join(' ')} ${game.result}
`;
      let chapters = [];
      try {
        chapters = parseRepertoirePgn(text);
      } catch (e) {
        chapters = [];
      }
      if (!chapters.length) return;
      chapters[0].name = `${game.white} – ${game.black}`;
      const n = Math.min(ply ? ply + 1 : 0, game.moves.length);
      scratch.current = { rep: { id: 'analyse', name: 'Analyse', color: game.userColor || 'white', chapters: [chapters[0]] }, at: { ci: 0, path: Array(n).fill(0) } };
      keepScratch();
      setView({ name: 'analyse', nonce: Date.now() });
    };
    window.addEventListener('zt-open-game', onOpen);
    return () => window.removeEventListener('zt-open-game', onOpen);
  }, []);

  // Neue Ansicht: immer oben beginnen (sonst bleibt die Scrollposition der vorigen Seite stehen)
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [view.name, view.repId, view.mode, view.chapter]);

  // Jede neue Ansicht bekommt einen Eintrag im Browserverlauf
  useEffect(() => {
    if (!routeReady.current) return;
    const h = viewToHash(view);
    if (h !== (location.hash || '#/')) history.pushState(null, '', h);
  }, [view]);

  useEffect(() => {
    const on = () => {
      const h = location.hash;
      if (h && !/^#\//.test(h)) return; // z. B. Anmelde-Antworten bleiben unberührt
      setView(hashToView(h || '#/'));
    };
    window.addEventListener('popstate', on);
    return () => window.removeEventListener('popstate', on);
  }, []);

  const doDelete = async () => {
    if (!confirm('Dein Konto und alle im Konto gespeicherten Daten (Repertoires, Lernfortschritt, Einstellungen) werden unwiderruflich gelöscht. Die Daten auf diesem Gerät bleiben bestehen. Wirklich löschen?')) return;
    clearTimeout(timer.current);
    await deleteAccount();
    accountRef.current = null;
    setAccountState(null);
    update({ sync: emptySync() }, { fromSync: true });
    setSyncStatus('idle');
    setShowAccount(false);
  };

  const doSignOut = async () => {
    clearTimeout(timer.current);
    const ok = (await doSync()) || !accountRef.current;
    if (!ok && !confirm('Die letzten Änderungen konnten nicht mit deinem Konto abgeglichen werden und gehen beim Abmelden verloren. Trotzdem abmelden?')) return;
    await signOut();
    accountRef.current = null;
    setAccountState(null);
    setAccess('unknown');
    saveAccess(null, false);
    entitledIds.current = null;
    update({ repertoires: [], progress: {}, activity: { goal: 20, days: {} }, sync: emptySync() }, { fromSync: true });
    setSyncStatus('idle');
    firstLogin.current = false;
    setLoginNote(null);
    setView({ name: 'home' });
    setShowAccount(false);
  };

  if (!db) return html`<p class="loading">Lade Modern Chess Trainer …</p>`;

  // Zugangssperre: angemeldet und mindestens ein Kurs freigeschaltet. Offline zählt die letzte erfolgreiche Prüfung (30 Tage).
  if (cloudEnabled() && !/^(localhost|127\.0\.0\.1)$/.test(location.hostname)) { // lokal (Entwicklung) ohne Sperre
    const cached = readAccess();
    const cacheOk = !!account && !!cached && cached.ok && cached.userId === account.userId && Date.now() - cached.at < 30 * 864e5;
    const open = !!account && (access === 'ok' || (access === 'unknown' && cacheOk));
    if (!open) {
      if (!authChecked || (!account && maySignedIn() && !authChecked)) return html`<p class="loading">Lade Modern Chess Trainer …</p>`;
      const state = !account ? 'signedout' : access === 'none' ? 'none' : syncStatus === 'error' ? 'error' : 'checking';
      return html`
        <header class="top slim">
          <div class="brand" title="Modern Chess Trainer"><img src="icons/logo-wordmark-trainer.png" alt="Modern Chess Trainer" /></div>
          <div class="top-right">
            <button class=${`acct ${account ? 'in' : ''}`} onClick=${() => setShowAccount(true)}>${account ? 'Konto' : 'Anmelden'}</button>
          </div>
        </header>
        <main><${Gate} state=${state} email=${account && account.email}
          onLogin=${() => setShowAccount(true)}
          onOtherEmail=${() => doSignOut().then(() => setShowAccount(true))}
          onRetry=${() => doSync()} /></main>
        ${linkToken &&
        html`<${LinkLogin}
          signedIn=${!!account}
          onConfirm=${async () => {
            await watchAuth();
            await verifyLinkToken(linkToken);
          }}
          onClose=${() => setLinkToken(null)}
          onNewCode=${() => {
            setLinkToken(null);
            setShowAccount(true);
          }}
        />`}
        ${showAccount &&
        html`<${AccountDialog}
          account=${account}
          status=${syncStatus}
          lastSync=${db.sync.last}
          onClose=${() => setShowAccount(false)}
          onSend=${async (email, captchaToken) => {
            await watchAuth();
            await sendLoginLink(email, captchaToken);
          }}
          onVerify=${async (email, code) => {
            await watchAuth();
            await verifyCode(email, code);
          }}
          onSyncNow=${() => doSync()}
          onSignOut=${doSignOut}
          onDelete=${doDelete}
        />`}`;
    }
  }

  const go = name => setView({ name });
  const setSettings = patch => update(cur => ({ settings: { ...cur.settings, ...patch, updatedAt: Date.now() } }));

  // Von der Repertoire-Seite aus gestartet? Dann führt "Zurück" wieder dorthin.
  const here = view.name === 'rep' ? { name: 'rep', repId: view.repId } : null;
  const back = () => setView(view.backTo || { name: 'home' });

  const train = (repId, mode, chapter = null, focusKey = null, backTo = undefined) => {
    const rep = vdb.repertoires.find(r => r.id === repId);
    const visits = mode === 'learn' && rep && db.games.length ? positionVisits(rep, db.games) : null;
    setView({ name: 'train', repId, mode, chapter, focusKey, visits, nonce: Date.now(), backTo: backTo === undefined ? here : backTo });
  };

  // source: Herkunft, z. B. { lichessStudy: '<Kennung>' } (für ein späteres "Neu von Lichess holen")
  const addRepertoire = ({ name, color, chapters, keySolutions, source, author }) => {
    const id = crypto.randomUUID();
    update(cur => ({
      repertoires: [...cur.repertoires, { id, name, color, chapters, ...(author ? { author } : {}), ...(keySolutions ? { keySolutions } : {}), ...(source ? { source } : {}), createdAt: Date.now(), updatedAt: Date.now() }],
    }));
    return id;
  };

  const attachKeySolutions = (repId, keySolutions) =>
    update(cur => ({ repertoires: cur.repertoires.map(r => (r.id === repId ? { ...r, keySolutions, updatedAt: Date.now() } : r)) }));

  /** Stellung im Repertoire suchen -> { ci, path } (Zugfolge-Indizes) oder null. */
  const findPosition = (r, fen) => {
    const want = fen.split(' ').slice(0, 4).join(' ');
    for (let ci = 0; ci < (r.chapters || []).length; ci++) {
      const ch = r.chapters[ci];
      if (ch.startFen && ch.startFen.split(' ').slice(0, 4).join(' ') === want) return { ci, path: [] };
      const stack = [[ch.children || [], []]];
      while (stack.length) {
        const [kids, base] = stack.pop();
        for (let i = 0; i < kids.length; i++) {
          const p2 = [...base, i];
          if (kids[i].fen && kids[i].fen.split(' ').slice(0, 4).join(' ') === want) return { ci, path: p2 };
          if (kids[i].children && kids[i].children.length) stack.push([kids[i].children, p2]);
        }
      }
    }
    return null;
  };

  const newRepertoire = (color, name) => {
    const id = addRepertoire({
      name: (name || '').trim() || 'Neues Repertoire',
      color,
      chapters: [{ name: 'Kapitel 1', startFen: INITIAL_FEN, children: [] }],
    });
    setView({ name: 'edit', repId: id });
  };

  // Kurse: merken, dass der Nutzer den Inhalt selbst verändert hat (dann wird vor einer Kurs-Aktualisierung gefragt)
  const saveRep = rep =>
    update(cur => ({ repertoires: cur.repertoires.map(r => (r.id === rep.id ? { ...rep, ...(isCourseId(rep.id) ? { pristine: false } : {}), updatedAt: Date.now() } : r)) }));

  /** Stellungen eines Kapitels (Züge und Schlüsselstellungen), für das Zurücksetzen des Lernfortschritts. */
  /** Lernfortschritt auf null: ganzes Repertoire (chapter = null) oder ein Kapitel. Gilt auch auf den anderen Geräten. */
  const resetProgress = (repId, chapter = null) => {
    const now = Date.now();
    update(cur => {
      const rep = cur.repertoires.find(r => r.id === repId);
      if (!rep) return {};
      const resets = { ...(cur.settings.resets || {}) };
      const r = { ...(resets[repId] || {}) };
      const progress = { ...cur.progress };
      if (chapter === null) {
        r.all = now;
        delete r.ch;
        delete progress[repId];
      } else {
        const name = rep.chapters[chapter].name;
        r.ch = { ...(r.ch || {}), [name]: now };
        const keys = chapterKeysOf(repId, name) || new Set();
        const mine = { ...(progress[repId] || {}) };
        for (const k of keys) delete mine[k];
        progress[repId] = mine;
      }
      resets[repId] = r;
      return { progress, settings: { ...cur.settings, resets, updatedAt: now } };
    });
    scheduleSync(500);
  };

  const removeRepertoire = id =>
    update(cur => {
      // Kurs: nur ausblenden. Lernstand bleibt, der Kurs steht dann unter „Weitere freigeschaltete Kurse“ (auf allen Geräten)
      if (isCourseId(id) && !(cur.repertoires.find(r => r.id === id) || {}).locked) {
        const coursesRemoved = { ...(cur.settings.coursesRemoved || {}), [id.slice('course-'.length)]: true };
        return { repertoires: cur.repertoires.filter(r => r.id !== id), settings: { ...cur.settings, coursesRemoved, coursesChosen: true, updatedAt: Date.now() } };
      }
      const progress = { ...cur.progress };
      delete progress[id];
      return {
        repertoires: cur.repertoires.filter(r => r.id !== id),
        progress,
        sync: { ...cur.sync, tombstones: { ...cur.sync.tombstones, [id]: Date.now() } },
      };
    });

  /** Eigenes Repertoire aus der Startliste nehmen oder zurückholen (bleibt samt Lernstand erhalten). Kurse: wie ausblenden. */
  const hideRepertoire = (id, on = true) => {
    if (isCourseId(id)) return on && removeRepertoire(id);
    update(cur => ({ repertoires: cur.repertoires.map(r => (r.id === id ? { ...r, hidden: on || undefined, updatedAt: Date.now() } : r)) }));
  };

  /** Auswahl übernehmen: gewählte Kurse laden, die anderen ausblenden (Lernstand bleibt). */
  const applyChoice = sel => {
    const ids = entitled.map(r => String(r.id));
    update(c => {
      const coursesRemoved = { ...(c.settings.coursesRemoved || {}) };
      const coursesKnown = { ...(c.settings.coursesKnown || {}) };
      for (const id of ids) {
        coursesKnown[id] = true;
        if (sel.has(id)) delete coursesRemoved[id];
        else coursesRemoved[id] = true;
      }
      const drop = new Set(ids.filter(id => !sel.has(id)).map(id => 'course-' + id));
      return {
        repertoires: c.repertoires.filter(r => !drop.has(r.id) || r.locked),
        settings: { ...c.settings, coursesRemoved, coursesKnown, coursesChosen: true, updatedAt: Date.now() },
      };
    });
    setChoice(null);
    setTimeout(() => preloadCourses().then(() => scheduleSync(500)), 0);
  };

  /** Einen ausgeblendeten Kurs wieder in den Trainer holen. */
  const addCourse = async id => {
    setCourseBusyAdd(id);
    update(c => {
      const coursesRemoved = { ...(c.settings.coursesRemoved || {}) };
      delete coursesRemoved[id];
      return { settings: { ...c.settings, coursesRemoved, coursesChosen: true, coursesKnown: { ...(c.settings.coursesKnown || {}), [id]: true }, updatedAt: Date.now() } };
    });
    await new Promise(r => setTimeout(r, 0));
    await preloadCourses();
    setCourseBusyAdd(null);
    scheduleSync(500);
  };

  const grade = (repId, mode) => (key, ok) =>
    update(cur => {
      const mine = { ...(cur.progress[repId] || {}) };
      // Kombiniertes Repertoire: der jüngste Stand aus den Quellen zählt als bisheriger Stand
      const combo = cur.repertoires.find(r => r.id === repId && r.combo);
      const prev = combo ? comboProgress(combo, cur.progress)[key] : mine[key];
      mine[key] = gradeCard(prev, ok, mode);
      const k = dayKey();
      const days = { ...cur.activity.days, [k]: (cur.activity.days[k] || 0) + 1 };
      return { progress: { ...cur.progress, [repId]: mine }, activity: { ...cur.activity, days } };
    });

  // Gesperrte Kurse: 'revoked' = Zugang beendet (Inhalt ist schon vom Gerät gelöscht), 'signedout' = nicht angemeldet.
  // Für die Oberfläche bekommen sie leere Kapitel; an den gespeicherten Daten ändert das nichts.
  const signedIn = !!account || maySignedIn();
  const lockOf = r => (isCourseId(r.id) ? (r.locked ? 'revoked' : signedIn ? null : 'signedout') : null);
  // Kombinierte Repertoires: Kapitel aus den Quellen berechnen, Lernstand aus allen Quellen zusammenführen
  const hasCombo = db.repertoires.some(r => r.combo);
  const byIdAll = new Map(db.repertoires.map(r => [r.id, r]));
  const usable = r => !lockOf(r) && !r.locked;
  const vdb =
    db.repertoires.some(lockOf) || hasCombo
      ? {
          ...db,
          repertoires: db.repertoires.map(r =>
            r.combo ? resolveCombo(r, byIdAll, usable) : lockOf(r) ? { ...r, chapters: [], keySolutions: undefined, videos: undefined, lock: lockOf(r) } : r,
          ),
          progress: hasCombo ? { ...db.progress, ...Object.fromEntries(db.repertoires.filter(r => r.combo).map(r => [r.id, comboProgress(r, db.progress)])) } : db.progress,
        }
      : db;
  const saveCombo = (existing, { name, color, parts }) => {
    if (existing) {
      update(cur => ({ repertoires: cur.repertoires.map(r => (r.id === existing.id ? { ...r, name, color, combo: { parts }, updatedAt: Date.now() } : r)) }));
      return existing.id;
    }
    const id = crypto.randomUUID();
    update(cur => ({ repertoires: [...cur.repertoires, { id, name, color, chapters: [], combo: { parts }, createdAt: Date.now(), updatedAt: Date.now() }] }));
    return id;
  };
  const rep = view.repId ? vdb.repertoires.find(r => r.id === view.repId) : null;
  if (rep && !rep.lock) {
    try {
      localStorage.setItem('zt-last-rep', rep.id);
    } catch {
      // ohne Speicher: dann eben das erste Repertoire
    }
  }
  // Repertoires als Referenz im Analyse-Brett/Editor (gesperrte Kurse haben keine Züge)
  const refReps = vdb.repertoires.filter(r => !r.lock && !r.locked && r.chapters && r.chapters.length);
  const refOnly = refReps.filter(r => !r.combo); // im Analyse-Brett nur die echten Quellen (sonst doppelt)
  /** Zuletzt geöffnetes Repertoire (für Testpartie und Lücken finden aus dem Werkzeuge-Menü). */
  const lastRep = () => {
    let id = null;
    try {
      id = localStorage.getItem('zt-last-rep');
    } catch {
      // kein Speicher
    }
    return refReps.some(r => r.id === id) ? id : refReps[0] ? refReps[0].id : null;
  };
  // Lernen, Editor und Testpartie gibt es für gesperrte Kurse nicht: stattdessen die Kursseite mit dem Hinweis
  const vname = rep && rep.lock && ['train', 'edit', 'scrim'].includes(view.name) ? 'rep' : view.name;
  let body;
  if (vname === 'train' && rep && view.mode === 'keys') {
    // Von der Startseite gestartet (nur fällige): am Ende den nächsten Kurs mit fälligen Stellungen anbieten
    const only = view.focusKey === 'due' || view.focusKey === 'fresh' ? view.focusKey : null;
    const other =
      only === 'due' &&
      vdb.repertoires
        .filter(r => r.id !== rep.id && !r.lock)
        .map(r => ({ r, due: keyStats(r, vdb.progress[r.id] || {}).due }))
        .filter(x => x.due > 0)
        .sort((a, b) => b.due - a.due)[0];
    body = html`<${KeyTrainer}
      only=${only}
      next=${other ? { name: other.r.name, due: other.due, go: () => train(other.r.id, 'keys', null, 'due', view.backTo) } : null}
      key=${view.nonce}
      rep=${rep}
      progress=${vdb.progress[rep.id] || {}}
      settings=${db.settings}
      setSettings=${setSettings}
      onGrade=${grade(rep.id, 'review')}
      onExit=${back}
      onMore=${() => train(rep.id, 'keys', null, null, view.backTo)}
    />`;
  } else if (vname === 'train' && rep) {
    body = html`<${Trainer}
      key=${view.nonce}
      rep=${rep}
      progress=${vdb.progress[rep.id] || {}}
      mode=${view.mode}
      chapter=${view.chapter}
      focusKey=${view.focusKey}
      visits=${view.visits}
      settings=${db.settings}
      setSettings=${setSettings}
      onGrade=${grade(rep.id, view.mode)}
      onExit=${() => (view.mode === 'practice' && !view.redo ? go('compare') : back())}
      redo=${view.redo}
      onPractice=${keys => setView({ ...view, mode: 'practice', focusKey: keys, chapter: null, redo: true, nonce: Date.now() })}
      onMore=${() => train(rep.id, view.mode, view.chapter, null, view.backTo)}
      onDone=${() => view.mode !== 'practice' && update(cur => ({ settings: { ...cur.settings, lessons: (cur.settings.lessons || 0) + 1 } }))}
    />`;
  } else if (vname === 'edit' && rep && rep.combo) {
    body = html`<${ComboEditor} key=${rep.id} reps=${refOnly} combo=${rep} progress=${db.progress} onCancel=${back} onSave=${c => { saveCombo(rep, c); back(); }} />`;
  } else if (view.name === 'combo') {
    body = html`<${ComboEditor} reps=${refOnly} combo=${null} progress=${db.progress} onCancel=${() => go('home')} onSave=${c => setView({ name: 'rep', repId: saveCombo(null, c) })} />`;
  } else if (vname === 'edit' && rep) {
    body = html`<${Editor} key=${rep.id} rep=${rep} at=${view.at} focus=${view.focus} settings=${db.settings} setSettings=${setSettings} saveRep=${saveRep} onExit=${back} refs=${refOnly.filter(r => r.id !== rep.id)}
      onScrim=${st => setView({ name: 'scrim', repId: rep.id, start: { fen: st.fen, sans: st.sans }, backTo: view })} />`;
  } else if (view.name === 'maia-test') {
    body = html`<${MaiaTest} onExit=${() => go('home')} />`;
  } else if (view.name === 'analyse') {
    // Freies Analysebrett: Notizblock, der im Browser gespeichert wird (bleibt beim Neuladen), nicht im Konto
    body = html`<${Editor} key=${`analyse${view.nonce || ''}`} rep=${scratch.current.rep} at=${scratch.current.at} settings=${db.settings} setSettings=${setSettings}
      saveRep=${r => { scratch.current = { ...scratch.current, rep: r }; keepScratch(); }}
      onPos=${at => { scratch.current = { ...scratch.current, at }; keepScratch(); }}
      onExit=${() => go('home')} free=${true} refs=${refOnly}
      ownReps=${vdb.repertoires.filter(r => !r.combo && !r.locked && !r.lock && r.chapters && r.chapters.length)}
      onSaveAs=${({ name, color, chapters, at }) => {
        const id = addRepertoire({ name, color, chapters: chapters.map((c, i) => ({ ...c, name: chapters.length === 1 && c.name === 'Analyse' ? 'Kapitel 1' : c.name || `Kapitel ${i + 1}` })) });
        setView({ name: 'edit', repId: id, at, backTo: { name: 'analyse' } });
      }}
      onScrim=${st => {
        // Repertoire für die Testpartie: eines der Brettfarbe, möglichst eines, das diese Stellung kennt
        const cand = refOnly.filter(r => r.color === st.color);
        const pick = cand.find(r => findPosition(r, st.at)) || cand[0] || refOnly[0];
        if (!pick) return alert('Für eine Testpartie brauchst du ein Repertoire.');
        setView({ name: 'scrim', repId: pick.id, start: { fen: st.fen, sans: st.sans }, backTo: { name: 'analyse' } });
      }}
      onOpenRep=${(id, fen) => {
        const r = vdb.repertoires.find(x => x.id === id);
        setView({ name: 'edit', repId: id, at: r ? findPosition(r, fen) : null, backTo: { name: 'analyse' } });
      }} />`;
  } else if (vname === 'scrim' && rep) {
    body = html`<${Scrim}
      key=${rep.id}
      rep=${rep}
      reps=${refReps}
      onSwitch=${id => setView({ ...view, repId: id })}
      start=${view.start || null}
      settings=${db.settings}
      setSettings=${setSettings}
      onGrade=${grade(rep.id, 'review')}
      onExit=${back}
      onEdit=${at => setView({ name: 'edit', repId: rep.id, at, backTo: view.backTo })}
    />`;
  } else if (vname === 'rep' && rep) {
    body = html`<${RepertoireView}
      setSettings=${setSettings}
      attachKeySolutions=${attachKeySolutions}
      db=${vdb}
      rep=${rep}
      train=${train}
      edit=${id => setView({ name: 'edit', repId: id, backTo: here })}
      editAt=${(id, at) => setView({ name: 'edit', repId: id, at, backTo: here })}
      scrim=${id => setView({ name: 'scrim', repId: id, backTo: here })}
      compare=${r => {
        setSettings({ compare: { ...db.settings.compare, [r.color]: r.id } });
        go('compare');
      }}
      remove=${() => {
        removeRepertoire(rep.id);
        go('home');
      }}
      hide=${() => {
        hideRepertoire(rep.id, true);
        go('home');
      }}
      unhide=${() => hideRepertoire(rep.id, false)}
      resetProgress=${ch => resetProgress(rep.id, ch)}
      isCourse=${isCourseId(rep.id)}
      back=${() => go('home')}
      openLogin=${cloudEnabled() ? () => setShowAccount(true) : null}
    />`;
  } else if (view.name === 'gaps' || view.name === 'games' || view.name === 'compare') {
    body = html`<${GapsView} db=${vdb} defaultRepId=${lastRep()} go=${go} train=${train} setSettings=${setSettings} update=${update}
      openRep=${id => setView({ name: 'rep', repId: id })} editAt=${(id, at) => setView({ name: 'edit', repId: id, at, backTo: { name: 'gaps' } })} />`;
  } else {
    body = html`<${RepertoiresView}
      db=${vdb}
      setGoal=${goal => update(cur => ({ activity: { ...cur.activity, goal, updatedAt: Date.now() } }))}
      setSettings=${setSettings}
      addRepertoire=${addRepertoire}
      newRepertoire=${newRepertoire}
      train=${train}
      open=${repId => setView({ name: 'rep', repId })}
      go=${go}
      account=${account}
      openLogin=${cloudEnabled() ? () => setShowAccount(true) : null}
      moreCourses=${account ? entitled.filter(r => (db.settings.coursesRemoved || {})[r.id] && !db.repertoires.some(x => x.id === 'course-' + r.id)) : null}
      hasCourses=${!!account && entitled.length > 0}
      courseBusy=${courseBusyAdd}
      onAddCourse=${addCourse}
      onChooseCourses=${() => setChoice({ first: false })}
      onCombine=${refOnly.length >= 2 ? () => go('combo') : null}
      removeMany=${ids => ids.forEach(removeRepertoire)}
      hideMany=${ids => ids.forEach(id => hideRepertoire(id, true))}
      unhide=${id => hideRepertoire(id, false)}
    />`;
  }

  const isHome = ['home', 'rep', 'train', 'edit', 'combo'].includes(view.name);
  const inTools = ['gaps', 'games', 'compare', 'scrim'].includes(view.name);
  const openScrim = () => {
    const id = lastRep();
    if (id) setView({ name: 'scrim', repId: id, backTo: { name: 'home' } });
    else go('home');
  };

  // Beim Lernen und in der Testpartie bleibt auf kleinen Bildschirmen nur eine schmale Kopfzeile (mehr Platz fürs Brett)
  const slim = ['train', 'scrim', 'edit', 'analyse'].includes(view.name);
  /** Wo der Nutzer gerade ist (für die Feedback-Mail), z. B. "Lernen · Das Speed-Repertoire Weiß – Basis". */
  const feedbackContext = () => {
    const names = { home: 'Startseite', rep: 'Repertoire', train: 'Training', edit: 'Editor', analyse: 'Analyse', gaps: 'Lücken finden', games: 'Partien', compare: 'Vergleich', scrim: 'Testpartie', combo: 'Kombinieren' };
    const r = view.repId && db.repertoires.find(x => x.id === view.repId);
    return [names[view.name] || view.name, view.mode, r && r.name].filter(Boolean).join(' · ');
  };
  const note =
    loginNote &&
    html`<div class=${`login-note ${loginNote.kind}`} role="status">
      ${loginNote.kind === 'loading' && html`<span>Du bist angemeldet. Deine Kurse werden geladen …</span>`}
      ${loginNote.kind === 'found' &&
      html`<span><b>✓ ${loginNote.names.length === 1 ? 'Dein Kurs ist' : `${loginNote.names.length} Kurse sind`} freigeschaltet:</b> ${loginNote.names.join(', ')}</span>
        <button class="btn small" onClick=${() => { setLoginNote(null); go('home'); }}>Zu meinen Kursen</button>`}
      ${loginNote.kind === 'none' &&
      html`<span><b>Für ${loginNote.email} ist noch kein Kurs freigeschaltet.</b> Hast du mit einer anderen E-Mail-Adresse gekauft? Dann melde dich mit dieser an.
          Direkt nach dem Kauf kann es ein paar Minuten dauern.${CONFIG.helpUrl ? html` <a href=${CONFIG.helpUrl} target="_blank" rel="noopener">Hilfe</a>` : ''}</span>
        <span class="row">
          <button class="btn small" onClick=${() => setShowAccount(true)}>Andere Adresse</button>
          <button class="btn ghost small" onClick=${() => setLoginNote(null)}>Schließen</button>
        </span>`}
      ${loginNote.kind === 'error' &&
      html`<span><b>Deine Kurse konnten gerade nicht geladen werden.</b> Prüfe deine Internetverbindung.</span>
        <button class="btn small" onClick=${() => { setLoginNote({ kind: 'loading' }); doSync(); }}>Erneut versuchen</button>`}
    </div>`;

  return html`
    <header class=${`top ${slim ? 'slim' : ''}`}>
      <div class="brand" onClick=${() => go('home')} title="Modern Chess Trainer"><img src="icons/logo-wordmark-trainer.png" alt="Modern Chess Trainer" /></div>
      <nav>
        <button class=${isHome ? 'on' : ''} onClick=${() => go('home')}>Start</button>
        <button class=${view.name === 'analyse' ? 'on' : ''} onClick=${() => go('analyse')} title="Freies Brett mit Stockfish, Cloud-Bewertung und Eröffnungsdatenbank">Analyse</button>
        <${Menu} label="Werkzeuge" className=${inTools ? 'on' : ''}>
          <${MenuItem} title="Lücken finden" hint="Wo bist du abgewichen, was fehlt deinem Repertoire? Aus deinen Partien und aus der Datenbank" onClick=${() => go('gaps')} />
          <${MenuItem} title="Testpartie" hint="Ein Repertoire gegen Lichess-Spieler, Maia oder Stockfish spielen" onClick=${openScrim} />
        <//>
      </nav>
      <div class="top-right">
        <button class="acct gear" onClick=${() => setShowBoard(true)} title="Einstellungen: Hell oder dunkel, Brettfarben, Größe, Zugeingabe" aria-label="Einstellungen">⚙ <span class="gear-label">Einstellungen</span></button>
        ${cloudEnabled() &&
        html`<button class=${`acct ${account ? 'in' : ''}`} onClick=${() => setShowAccount(true)} title=${account ? 'Dein Konto' : 'Anmelden, um auf allen Geräten zu lernen'}>
          ${account ? html`<span class=${`dot ${syncStatus}`}></span> Konto` : 'Anmelden'}
        </button>`}
      </div>
    </header>
    ${showFeedback &&
    html`<${FeedbackDialog} account=${account} context=${feedbackContext()} onSend=${sendFeedback} onClose=${() => setShowFeedback(false)} />`}
    ${account && !showFeedback &&
    html`<button class=${`feedback-fab ${slim ? 'slim' : ''}`} onClick=${() => setShowFeedback(true)} title="Fehler, Wünsche, Ideen? Schreib uns." aria-label="Feedback geben">
      <span aria-hidden="true">✉</span> <span class="fab-label">Feedback</span>
    </button>`}
    ${showBoard && html`<${BoardSettings} settings=${db.settings} setSettings=${setSettings} onClose=${() => setShowBoard(false)} />`}
    ${choice && account && entitled.length > 0 &&
    html`<${CourseChoice}
      courses=${entitled}
      first=${choice.first}
      chosen=${c => (db.settings.coursesChosen ? db.repertoires.some(r => r.id === 'course-' + c.id && !r.locked) : defaultPick(c))}
      onApply=${applyChoice}
      onClose=${() => setChoice(null)}
    />`}
    ${linkToken &&
    html`<${LinkLogin}
      signedIn=${!!account}
      onConfirm=${async () => {
        await watchAuth();
        await verifyLinkToken(linkToken);
      }}
      onClose=${() => setLinkToken(null)}
      onNewCode=${() => {
        setLinkToken(null);
        setShowAccount(true);
      }}
    />`}
    ${showAccount &&
    html`<${AccountDialog}
      account=${account}
      status=${syncStatus}
      lastSync=${db.sync.last}
      onClose=${() => setShowAccount(false)}
      onSend=${async (email, captchaToken) => {
        await watchAuth();
        await sendLoginLink(email, captchaToken);
      }}
      onVerify=${async (email, code) => {
        await watchAuth();
        await verifyCode(email, code);
      }}
      onSyncNow=${() => doSync()}
      onSignOut=${doSignOut}
      onDelete=${doDelete}
    />`}
    ${note}
    ${courseNote && courseNote.copy &&
    html`<div class="login-note found" role="status">
      <span><b>„${courseNote.names[0]}“ ist jetzt auf dem neuesten Stand.</b> Deine bisherige Fassung findest du als eigenes Repertoire
        „${courseNote.names[0]} (meine Fassung)“. Von dort kannst du deine Änderungen übernehmen. Dein Lernfortschritt ist erhalten geblieben.</span>
      <button class="btn ghost small" onClick=${() => setCourseNote(null)}>Schließen</button>
    </div>`}
    ${courseNote && !courseNote.copy &&
    html`<div class="login-note found" role="status">
      <span><b>${courseNote.length === 1 ? `Der Kurs „${courseNote[0]}“ wurde` : `${courseNote.length} Kurse wurden`} aktualisiert.</b>${courseNote.length > 1 ? ' ' + courseNote.join(', ') + '.' : ''} Dein Lernfortschritt ist erhalten geblieben.</span>
      <button class="btn ghost small" onClick=${() => setCourseNote(null)}>Schließen</button>
    </div>`}
    ${['home', 'rep'].includes(view.name) &&
    db.repertoires
      .filter(r => r.updateAvailable && !r.locked)
      .map(
        r => html`<div class="login-note" role="status" key=${r.id}>
          <span><b>Für „${r.name}“ gibt es eine neue Fassung.</b> Du hast diesen Kurs selbst bearbeitet. Beim Aktualisieren wird deine
            Fassung durch die neue ersetzt. Wenn du willst, behalten wir deine bisherige Fassung als eigenes Repertoire
            „${r.name} (meine Fassung)“. So geht nichts verloren und du kannst deine Änderungen übertragen. Dein Lernfortschritt bleibt in jedem Fall.</span>
          <span class="row">
            <button class="btn primary small" disabled=${courseBusy === r.id} onClick=${() => answerCourseUpdate(r.id, true, true)}>${courseBusy === r.id ? 'Lädt …' : 'Aktualisieren und meine Fassung behalten'}</button>
            <button class="btn ghost small" disabled=${courseBusy === r.id} onClick=${() => answerCourseUpdate(r.id, true)}>Aktualisieren ohne Kopie</button>
            <button class="btn ghost small" disabled=${courseBusy === r.id} onClick=${() => answerCourseUpdate(r.id, false)}>Nur meine Fassung behalten</button>
          </span>
        </div>`,
      )}
    ${newVersion && html`<div class="login-note" role="status">
      <span><b>Es gibt eine neue Version des Trainers.</b> Lade die Seite neu, um sie zu nutzen. Dein Lernstand bleibt erhalten.</span>
      <button class="btn primary small" onClick=${() => location.reload()}>Neu laden</button>
    </div>`}
    <main class=${view.name === 'edit' || view.name === 'analyse' ? 'wide' : ''}>${body}</main>
    <footer class="foot">
      Brett und Schachlogik:${' '}<a href="https://github.com/lichess-org/chessground" target="_blank" rel="noopener">chessground</a>${' '}und${' '}
      <a href="https://github.com/niklasf/chessops" target="_blank" rel="noopener">chessops</a>${' '}aus dem Lichess-Projekt,
      Engine:${' '}<a href="https://github.com/nmrugg/stockfish.js" target="_blank" rel="noopener">Stockfish.js</a>${' '}(alle GPL-3.0).${' '}
      Gegner „Maia“:${' '}<a href="https://github.com/CSSLab/maia3" target="_blank" rel="noopener">Maia-3</a>${' '}(University of Toronto,${' '}
      <a href="vendor/maia/LICENSE" target="_blank" rel="noopener">AGPL-3.0</a>), ausgeführt mit${' '}
      <a href="https://github.com/microsoft/onnxruntime" target="_blank" rel="noopener">onnxruntime-web</a>${' '}(<a href="vendor/ort/LICENSE" target="_blank" rel="noopener">MIT</a>).${' '}
      ${cloudEnabled() ? 'Ohne Konto bleiben alle Daten lokal in deinem Browser.' : 'Alle Daten bleiben lokal in deinem Browser.'}
      <div class="foot-links">
        ${CONFIG.sourceUrl && html`<a href=${CONFIG.sourceUrl} target="_blank" rel="noopener">Quellcode (GPL-3.0)</a>`}
        ${CONFIG.impressumUrl && html`<a href=${CONFIG.impressumUrl} target="_blank" rel="noopener">Impressum</a>`}
        ${CONFIG.datenschutzUrl && html`<a href=${CONFIG.datenschutzUrl} target="_blank" rel="noopener">Datenschutz</a>`}
      </div>
    </footer>`;
}

render(html`<${App} />`, document.getElementById('app'));

/** Letzte erfolgreiche Zugangsprüfung auf diesem Gerät (für den Start ohne Internet). */
function readAccess() {
  try {
    return JSON.parse(localStorage.getItem('zt-access') || 'null');
  } catch {
    return null;
  }
}
function saveAccess(acc, ok) {
  try {
    if (!acc) localStorage.removeItem('zt-access');
    else localStorage.setItem('zt-access', JSON.stringify({ userId: acc.userId, ok, at: Date.now() }));
  } catch {
    // kein Speicher
  }
}
