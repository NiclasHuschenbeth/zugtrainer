// Abgleich zwischen Geräten (offline-first): lokale Kopie im Browser, gemeinsamer Stand im Konto.
// Alles hier ist unabhängig vom Server-Anbieter: `remote` ist eine kleine Schnittstelle (siehe cloud.js).
// Regeln pro Eintrag (nichts wird als Ganzes überschrieben):
//   Lernfortschritt: je Stellung gewinnt die zuletzt abgefragte Karte.
//   Tagesziel/Serie: je Tag gilt der höhere Wert.
//   Einstellungen:   der zuletzt geänderte Stand.
//   Repertoires:     der zuletzt gespeicherte Stand; wurde dasselbe Repertoire auf zwei Geräten
//                    seit dem letzten Abgleich geändert, bleibt der ältere Stand als Kopie erhalten.
//   Gelöschtes:      wird als gelöscht markiert (sonst käme es vom anderen Gerät zurück).
//   Kurse:           unbearbeitete Kurse holt jedes Gerät selbst aus der Kurs-Tabelle, nur der Lernfortschritt wird
//                    abgeglichen. Selbst bearbeitete Kurse (pristine === false) liegen wie eigene Repertoires im Konto;
//                    andere Geräte übernehmen sie nur, wenn der Kurs dort freigeschaltet ist (courseOk). Gesperrte Kurse
//                    werden weder hoch- noch heruntergeladen. Wer zur Originalfassung zurückkehrt (revertedAt),
//                    markiert die Kopie im Konto als gelöscht, ohne den Lernfortschritt anzufassen.
//   Zurückgesetzt:   settings.resets merkt sich, wann ein Repertoire oder Kapitel auf null gesetzt wurde;
//                    ältere Karten werden dann verworfen (auch die vom Server und von anderen Geräten).

export const SYNC_SETTINGS = ['teach', 'sound', 'explorer', 'coverMin', 'opponent', 'cloud', 'varArrows', 'engine', 'onboarded', 'depth', 'from', 'ranges', 'alts', 'drillFollow', 'scopes', 'keyScopes', 'keySize', 'keyShuffle', 'keyAuto', 'engineLines', 'boardTheme', 'boardSize', 'showDests', 'anim', 'tempo', 'explain', 'gapsRep', 'compare', 'dbSpeeds', 'edPanel', 'scrimStay', 'moveInput', 'coords', 'coursesRemoved', 'maiaElo', 'refOff', 'oppDb', 'coursesChosen', 'coursesKnown', 'coverDb', 'boardPx', 'resets', 'tour'];
const DAY = 86400000;
const BATCH = 500;

export const emptySync = () => ({ userId: null, last: 0, cardsPull: 0, cardsPushed: 0, tombstones: {} });
export const repTime = r => r.updatedAt || r.createdAt || 1;
// Kurs-Repertoires (gekaufte Kurse) werden nie ins Konto kopiert: jedes Gerät holt den Inhalt aus der Kurs-Tabelle
// (preloadCourses in app.js). Abgeglichen wird nur ihr Lernfortschritt (Karten).
export const isCourseId = id => String(id).startsWith('course-');
const cardTime = c => (c && c.at) || 1;
/** Selbst bearbeiteter, freigeschalteter Kurs: wird wie ein eigenes Repertoire ins Konto gespeichert. */
export const editedCourse = r => !!r && isCourseId(r.id) && r.pristine === false && !r.locked;
const courseKey = id => String(id).slice('course-'.length);
const courseRemoved = (cur, id) => !!((cur.settings && cur.settings.coursesRemoved) || {})[courseKey(id)];

/**
 * Was passiert mit einem Kurs-Eintrag aus dem Konto? -> 'pull' | 'push' | 'revert' | 'revertLocal' | null
 * courseOk(id) sagt, ob der Kurs auf diesem Gerät freigeschaltet ist (false/undefined = nicht oder noch unbekannt).
 */
function courseAction(cur, m, l, courseOk) {
  if (l && l.locked) return null;
  if (m.deleted) {
    if (!editedCourse(l)) return null;
    return repTime(l) <= m.updated_at ? 'revertLocal' : 'push';
  }
  if (!l) return !courseRemoved(cur, m.id) && courseOk(m.id) ? 'pull' : null;
  if (editedCourse(l)) {
    if (m.updated_at > repTime(l)) return 'pull';
    return repTime(l) > m.updated_at ? 'push' : null;
  }
  // Unbearbeiteter Kurs auf diesem Gerät
  if ((l.revertedAt || 0) > m.updated_at) return 'revert';
  return courseOk(m.id) ? 'pull' : null;
}

/** Zurücksetzungen zweier Stände vereinen: je Repertoire und Kapitel gilt der spätere Zeitpunkt. */
export function mergeResets(a = {}, b = {}) {
  const out = {};
  for (const id of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const x = a[id] || {};
    const y = b[id] || {};
    const ch = { ...(x.ch || {}) };
    for (const [n, t] of Object.entries(y.ch || {})) if (!(ch[n] >= t)) ch[n] = t;
    const all = Math.max(x.all || 0, y.all || 0);
    out[id] = { ...(all ? { all } : {}), ...(Object.keys(ch).length ? { ch } : {}) };
  }
  return out;
}

/**
 * Prüffunktion: Liegt diese Karte vor einer Zurücksetzung? keysOf(repId, kapitelName) liefert die Stellungen
 * des Kapitels (oder null, wenn es das Kapitel nicht mehr gibt).
 */
export function staleCheck(resets = {}, keysOf = () => null) {
  const cache = new Map();
  return (repId, key, at) => {
    const r = resets[repId];
    if (!r) return false;
    if (r.all && at <= r.all) return true;
    for (const [name, ts] of Object.entries(r.ch || {})) {
      if (at > ts) continue;
      const ck = repId + '|' + name;
      if (!cache.has(ck)) cache.set(ck, keysOf(repId, name));
      const keys = cache.get(ck);
      if (keys && keys.has(key)) return true;
    }
    return false;
  };
}

const pickSettings = s => {
  const out = {};
  for (const k of SYNC_SETTINGS) if (s[k] !== undefined) out[k] = s[k];
  out.updatedAt = s.updatedAt || 0;
  return out;
};

/** Welche Repertoires müssen vom Server geladen werden? (nur anhand der Metadaten) */
export function planDownloads(cur, meta, courseOk = () => false) {
  const local = new Map(cur.repertoires.map(r => [r.id, r]));
  const tomb = cur.sync.tombstones || {};
  const need = [];
  for (const m of meta) {
    if (isCourseId(m.id)) {
      if (courseAction(cur, m, local.get(m.id), courseOk) === 'pull') need.push(m.id);
      continue;
    }
    if (m.deleted) continue;
    const l = local.get(m.id);
    if (tomb[m.id] !== undefined) {
      if (tomb[m.id] < m.updated_at) need.push(m.id);
    } else if (!l || m.updated_at > repTime(l)) need.push(m.id);
  }
  return need;
}

/**
 * Führt den Server-Stand in den lokalen Stand ein (rein, ohne Netzwerk).
 * snap = { profile, meta: [{id, updated_at, deleted}], data: { [id]: repertoireObjekt }, cards: [...] }
 * -> { patch, push } ; patch = geänderte Felder von cur, push = was zum Server hochgeladen werden muss.
 */
export function merge(cur, snap, now, newId = () => crypto.randomUUID(), keysOf = () => null, courseOk = () => false) {
  const tomb = { ...(cur.sync.tombstones || {}) };
  let reps = [...cur.repertoires];
  let progress = { ...cur.progress };
  const push = { reps: [], deletes: [], reverts: [], cards: [], profile: null };
  let coursesAdded = false;
  const force = new Set(); // Repertoires, deren Karten immer hochgeladen werden (z. B. Kopien)
  const metaById = new Map(snap.meta.map(m => [m.id, m]));
  const byId = () => new Map(reps.map(r => [r.id, r]));

  for (const m of snap.meta) {
    if (isCourseId(m.id)) {
      const l = byId().get(m.id);
      const act = courseAction(cur, m, l, courseOk);
      if (act === 'push') push.reps.push(l);
      else if (act === 'revert') push.reverts.push({ id: m.id, ts: l.revertedAt });
      else if (act === 'revertLocal') {
        // Auf einem anderen Gerät zur Originalfassung zurückgekehrt: hier ebenso (Version 0 = beim Kursabruf neu laden)
        reps = reps.map(r => (r.id === m.id ? { ...r, pristine: true, courseVersion: 0, updateAvailable: undefined, updatedAt: m.updated_at } : r));
      } else if (act === 'pull' && snap.data[m.id]) {
        const incoming = { ...snap.data[m.id], pristine: false, locked: undefined, updateAvailable: undefined, updatedAt: m.updated_at };
        if (l) reps = reps.map(r => (r.id === m.id ? { ...incoming, updateAvailable: r.updateAvailable } : r));
        else {
          reps.push(incoming);
          coursesAdded = true;
        }
      }
      continue;
    }
    const l = byId().get(m.id);
    if (m.deleted) {
      if (l && repTime(l) <= m.updated_at) {
        reps = reps.filter(r => r.id !== m.id);
        delete progress[m.id];
      } else if (l) push.reps.push(l); // lokal nach der Löschung weiterbearbeitet: wiederherstellen
      delete tomb[m.id];
      continue;
    }
    if (tomb[m.id] !== undefined) {
      if (tomb[m.id] >= m.updated_at) push.deletes.push({ id: m.id, ts: tomb[m.id] });
      else if (snap.data[m.id]) {
        delete tomb[m.id];
        reps.push({ ...snap.data[m.id], updatedAt: m.updated_at });
      }
      continue;
    }
    if (!l) {
      if (snap.data[m.id]) reps.push({ ...snap.data[m.id], updatedAt: m.updated_at });
    } else if (m.updated_at > repTime(l)) {
      const incoming = snap.data[m.id];
      if (!incoming) continue;
      const bothChanged = cur.sync.last > 0 && repTime(l) > cur.sync.last && m.updated_at > cur.sync.last;
      if (bothChanged) {
        // Zwei Geräte haben seit dem letzten Abgleich dasselbe Repertoire geändert: lokalen Stand als Kopie sichern
        const copy = { ...structuredClone(l), id: newId(), name: `${l.name} (Kopie ${new Date(now).toLocaleDateString('de-DE')})`, updatedAt: now };
        if (progress[l.id]) progress[copy.id] = structuredClone(progress[l.id]);
        reps.push(copy);
        push.reps.push(copy);
        force.add(copy.id);
      }
      reps = reps.map(r => (r.id === m.id ? { ...incoming, updatedAt: m.updated_at } : r));
    } else if (repTime(l) > m.updated_at) {
      push.reps.push(l);
    }
  }
  // Lokal vorhanden, auf dem Server unbekannt
  for (const l of cur.repertoires) {
    if (metaById.has(l.id)) continue;
    if (isCourseId(l.id)) {
      if (editedCourse(l)) push.reps.push(l);
      continue;
    }
    if (tomb[l.id] !== undefined) delete tomb[l.id]; // lokal gelöscht, nie hochgeladen
    else push.reps.push(l);
  }
  for (const id of Object.keys(tomb)) if (!metaById.has(id) || isCourseId(id)) delete tomb[id];

  // Zurückgesetzter Lernfortschritt: Stand beider Seiten vereinen, ältere Karten verwerfen
  const rp0 = snap.profile;
  const resets = mergeResets(cur.settings.resets, ((rp0 && rp0.settings) || {}).resets);
  const stale = staleCheck(resets, keysOf);

  // Lernfortschritt: je Karte die zuletzt abgefragte Version
  const known = new Set(reps.map(r => r.id));
  const remoteSeen = new Set();
  let maxAt = cur.sync.cardsPull || 0;
  for (const c of snap.cards) {
    remoteSeen.add(`${c.rep_id}|${c.key}|${c.at}`);
    if (c.at > maxAt) maxAt = c.at;
    if (!known.has(c.rep_id) || stale(c.rep_id, c.key, c.at)) continue;
    const mine = (progress[c.rep_id] || {})[c.key];
    if (!mine || cardTime(mine) < c.at) {
      progress[c.rep_id] = { ...(progress[c.rep_id] || {}), [c.key]: { level: c.level, due: c.due, lapses: c.lapses, at: c.at } };
    }
  }
  for (const [repId, cards] of Object.entries(progress)) {
    if (!known.has(repId)) continue;
    for (const [key, c] of Object.entries(cards)) {
      const at = cardTime(c);
      if (stale(repId, key, at)) {
        const rest = { ...progress[repId] };
        delete rest[key];
        progress[repId] = rest;
        continue;
      }
      if (!force.has(repId) && at < (cur.sync.cardsPushed || 0)) continue;
      if (remoteSeen.has(`${repId}|${key}|${at}`)) continue;
      push.cards.push({ rep_id: repId, key, level: c.level, due: c.due, lapses: c.lapses || 0, at });
      if (at > maxAt) maxAt = at;
    }
  }

  // Tagesziel und Serie
  const rp = snap.profile;
  const ra = (rp && rp.activity) || {};
  const la = cur.activity;
  const days = { ...la.days };
  for (const [d, n] of Object.entries(ra.days || {})) if (n > (days[d] || 0)) days[d] = n;
  const activity = { ...la, days };
  if (ra.goal && (ra.updatedAt || 0) > (la.updatedAt || 0)) {
    activity.goal = ra.goal;
    activity.updatedAt = ra.updatedAt;
  }
  // Einstellungen: der zuletzt geänderte Stand
  const rs = (rp && rp.settings) || {};
  let settings = cur.settings;
  if ((rs.updatedAt || 0) > (cur.settings.updatedAt || 0)) {
    const take = {};
    for (const k of SYNC_SETTINGS) if (rs[k] !== undefined) take[k] = rs[k];
    settings = { ...cur.settings, ...take, updatedAt: rs.updatedAt };
  }
  if (Object.keys(resets).length) settings = { ...settings, resets };
  const wantProfile = {
    activity: { goal: activity.goal, days: activity.days, updatedAt: activity.updatedAt || 0 },
    settings: pickSettings(settings),
  };
  if (!rp || JSON.stringify(wantProfile.activity) !== JSON.stringify(ra) || JSON.stringify(wantProfile.settings) !== JSON.stringify(rs)) {
    push.profile = wantProfile;
  }

  return {
    patch: { repertoires: reps, progress, activity, settings, sync: { ...cur.sync, tombstones: tomb, cardsPull: coursesAdded ? 0 : maxAt } },
    push,
  };
}

/** Ein kompletter Abgleich. `update(fn)` wendet fn(aktuellerStand) => Patch an und gibt nichts zurück. */
export async function runSync({ getDb, update, remote, userId, now = Date.now(), keysOf, courseOk = () => false }) {
  const start = now;
  const first = getDb();
  if (first.sync.userId && first.sync.userId !== userId) throw new Error('Anderes Konto auf diesem Gerät');

  const [profile, meta, cards] = await Promise.all([
    remote.getProfile(),
    remote.listReps(),
    remote.pullCards(Math.max(0, (first.sync.cardsPull || 0) - DAY)),
  ]);
  const need = planDownloads(first, meta, courseOk);
  const data = need.length ? await remote.getReps(need) : {};
  const snap = { profile, meta, data, cards };

  let out;
  update(cur => {
    const r = merge(cur, snap, start, undefined, keysOf, courseOk);
    out = r.push;
    return r.patch;
  });

  if (out.reps.length) {
    await remote.putReps(out.reps.map(r => ({ id: r.id, data: r, updated_at: repTime(r), deleted: false })));
  }
  for (const d of out.reverts) await remote.putReps([{ id: d.id, data: null, updated_at: d.ts, deleted: true }]);
  for (const d of out.deletes) {
    await remote.putReps([{ id: d.id, data: null, updated_at: d.ts, deleted: true }]);
    await remote.deleteCards(d.id);
  }
  for (let i = 0; i < out.cards.length; i += BATCH) await remote.pushCards(out.cards.slice(i, i + BATCH));
  if (out.profile) await remote.putProfile(out.profile);

  update(cur => {
    const tomb = { ...cur.sync.tombstones };
    for (const d of out.deletes) if (tomb[d.id] === d.ts) delete tomb[d.id];
    return { sync: { ...cur.sync, userId, last: start, cardsPushed: start, tombstones: tomb } };
  });
  const courseRows = meta.filter(m => isCourseId(m.id) && !m.deleted).length;
  return { pushedReps: out.reps.length, pushedCards: out.cards.length, pulledReps: need.length, pulledCards: cards.length, courseRows };
}
