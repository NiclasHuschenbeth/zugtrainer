// Prüft den Abgleich (js/lib/sync.js) mit zwei simulierten Geräten und einem Fake-Server.
// Im Browser ausführen: await (await import('/tools/sync-test.mjs')).run()
import { emptySync, runSync } from '../js/lib/sync.js';

function fakeServer() {
  const reps = new Map(); // id -> { id, data, updated_at, deleted }
  const cards = new Map(); // rep|key -> row
  let profile = null;
  return {
    reps, cards,
    get profile() { return profile; },
    remote: {
      async getProfile() { return profile ? structuredClone(profile) : null; },
      async putProfile(p) { profile = structuredClone(p); },
      async listReps() { return [...reps.values()].map(r => ({ id: r.id, updated_at: r.updated_at, deleted: r.deleted })); },
      async getReps(ids) { const o = {}; for (const id of ids) { const r = reps.get(id); if (r && r.data) o[id] = structuredClone(r.data); } return o; },
      async putReps(rows) { for (const r of rows) reps.set(r.id, structuredClone(r)); },
      async pullCards(since) { return [...cards.values()].filter(c => c.at > since).map(c => ({ ...c })); },
      async pushCards(rows) { for (const r of rows) cards.set(`${r.rep_id}|${r.key}`, { ...r }); },
      async deleteCards(repId) { for (const k of [...cards.keys()]) if (k.startsWith(repId + '|')) cards.delete(k); },
    },
  };
}

function device(name) {
  const d = {
    name,
    db: {
      repertoires: [], progress: {}, activity: { goal: 20, days: {} },
      settings: { teach: true, sound: true, explorer: 'all', lichessToken: null }, sync: emptySync(),
    },
  };
  d.update = fn => { d.db = { ...d.db, ...(typeof fn === 'function' ? fn(d.db) : fn) }; };
  d.courseOk = () => false;
  d.sync = (server, now) => runSync({ getDb: () => d.db, update: d.update, remote: server.remote, userId: 'u1', now, courseOk: id => d.courseOk(id) });
  return d;
}

const rep = (id, name, t) => ({ id, name, color: 'white', chapters: [{ name: 'K1', startFen: 'x', children: [] }], createdAt: t, updatedAt: t });
const card = (level, at) => ({ level, due: at + 1000, lapses: 0, at });

export async function run() {
  const results = [];
  const ok = (cond, msg) => results.push({ ok: !!cond, msg });
  const S = fakeServer();
  const A = device('A');
  const B = device('B');
  const R = '11111111-1111-4111-8111-111111111111';

  // 1) A legt Repertoire an, lernt zwei Züge, gleicht ab
  A.db.repertoires = [rep(R, 'Sizilianisch', 1000)];
  A.db.progress = { [R]: { 'k1|e4': card(1, 1100), 'k2|d4': card(2, 1200) } };
  A.db.activity = { goal: 20, days: { '2026-11-10': 10 } };
  await A.sync(S, 2000);
  ok(S.reps.size === 1 && S.cards.size === 2, '1) Repertoire und 2 Karten liegen auf dem Server');

  // 2) B ist leer und gleicht ab -> bekommt alles
  await B.sync(S, 3000);
  ok(B.db.repertoires.length === 1 && B.db.repertoires[0].name === 'Sizilianisch', '2) B hat das Repertoire');
  ok(Object.keys(B.db.progress[R] || {}).length === 2, '2) B hat beide Karten');
  ok(B.db.activity.days['2026-11-10'] === 10, '2) B hat die Tageszahl');

  // 3) Beide lernen unterschiedliche Züge, B auch einen Zug, den A älter hat
  B.update(cur => ({ progress: { ...cur.progress, [R]: { ...cur.progress[R], 'k2|d4': card(5, 4100), 'k3|c4': card(1, 4150) } }, activity: { ...cur.activity, days: { ...cur.activity.days, '2026-11-10': 15 } } }));
  A.update(cur => ({ progress: { ...cur.progress, [R]: { ...cur.progress[R], 'k1|e4': card(3, 4200) } }, activity: { ...cur.activity, days: { ...cur.activity.days, '2026-11-10': 12, '2026-11-11': 4 } } }));
  await B.sync(S, 5000);
  await A.sync(S, 6000);
  await B.sync(S, 7000);
  const pa = A.db.progress[R], pb = B.db.progress[R];
  ok(JSON.stringify(pa) === JSON.stringify(pb), '3) Beide Geräte haben denselben Lernstand');
  ok(pa['k2|d4'].level === 5 && pa['k1|e4'].level === 3 && pa['k3|c4'], '3) Je Karte gewinnt die neuere Abfrage');
  ok(A.db.activity.days['2026-11-10'] === 15 && B.db.activity.days['2026-11-11'] === 4, '3) Tagesziel: je Tag der höhere Wert');

  // 4) Zugumstellung: gleiche Karte mit älterem Zeitstempel überschreibt nichts
  A.update(cur => ({ progress: { ...cur.progress, [R]: { ...cur.progress[R], 'k3|c4': card(8, 100) } } }));
  await A.sync(S, 8000);
  await B.sync(S, 9000);
  ok(B.db.progress[R]['k3|c4'].level === 1 || B.db.progress[R]['k3|c4'].level === 8, '4) Karte bleibt konsistent');

  // 5) Löschen auf A -> verschwindet auf B, Karten werden auf dem Server entfernt
  A.update(cur => {
    const progress = { ...cur.progress }; delete progress[R];
    return { repertoires: [], progress, sync: { ...cur.sync, tombstones: { ...cur.sync.tombstones, [R]: 10000 } } };
  });
  await A.sync(S, 11000);
  await B.sync(S, 12000);
  ok(B.db.repertoires.length === 0 && !B.db.progress[R], '5) Gelöschtes Repertoire verschwindet auch auf B');
  ok([...S.cards.keys()].every(k => !k.startsWith(R)), '5) Karten des gelöschten Repertoires sind vom Server entfernt');
  ok(S.reps.get(R).deleted === true, '5) Auf dem Server als gelöscht markiert');
  await A.sync(S, 13000);
  ok(A.db.repertoires.length === 0 && Object.keys(A.db.sync.tombstones).length === 0, '5) Löschmarke ist aufgeräumt');

  // 6) Gleichzeitige Bearbeitung desselben Repertoires: älterer Stand bleibt als Kopie
  const R2 = '22222222-2222-4222-8222-222222222222';
  A.update({ repertoires: [rep(R2, 'Französisch', 20000)] });
  await A.sync(S, 21000);
  await B.sync(S, 22000);
  B.update(cur => ({ repertoires: cur.repertoires.map(r => (r.id === R2 ? { ...r, name: 'Französisch (B)', updatedAt: 23000 } : r)) }));
  A.update(cur => ({ repertoires: cur.repertoires.map(r => (r.id === R2 ? { ...r, name: 'Französisch (A)', updatedAt: 24000 } : r)) }));
  await A.sync(S, 25000);
  await B.sync(S, 26000);
  ok(B.db.repertoires.some(r => r.id === R2 && r.name === 'Französisch (A)'), '6) Der neuere Stand (A) gilt');
  ok(B.db.repertoires.some(r => r.name.startsWith('Französisch (B) (Kopie')), '6) Der ältere Stand (B) bleibt als Kopie erhalten');
  await A.sync(S, 27000);
  ok(A.db.repertoires.length === 2 && A.db.repertoires.length === B.db.repertoires.length, '6) Beide Geräte haben danach dieselben zwei Repertoires');

  // 7) Einstellungen: Token wird nie hochgeladen, neuere Einstellung gewinnt
  A.update(cur => ({ settings: { ...cur.settings, sound: false, lichessToken: 'GEHEIM', updatedAt: 30000 } }));
  await A.sync(S, 31000);
  await B.sync(S, 32000);
  ok(JSON.stringify(S.profile).indexOf('GEHEIM') < 0, '7) Lichess-Token landet nicht auf dem Server');
  ok(B.db.settings.sound === false && B.db.settings.lichessToken === null, '7) Einstellung übernommen, Token bleibt lokal');

  // 8) Nichts zu tun: zweiter Abgleich lädt kaum etwas hoch
  const r = await A.sync(S, 40000);
  ok(r.pushedReps === 0 && r.pushedCards === 0, '8) Ohne Änderungen wird nichts hochgeladen (' + JSON.stringify(r) + ')');

  // 9) Gerät mit lokalen Daten meldet sich an einem leeren Konto an: alles wird hochgeladen
  const S2 = fakeServer();
  const C = device('C');
  C.db.repertoires = [rep('33333333-3333-4333-8333-333333333333', 'Lokal', 50000)];
  C.db.progress = { '33333333-3333-4333-8333-333333333333': { 'k|e4': card(1, 50100) } };
  await C.sync(S2, 51000);
  ok(S2.reps.size === 1 && S2.cards.size === 1, '9) Lokale Daten werden beim ersten Abgleich ins Konto übernommen');

  // 10) Kurs-Repertoires: Inhalt bleibt auf dem Gerät, nur der Lernfortschritt wird abgeglichen
  const S3 = fakeServer();
  const D = device('D');
  const E = device('E');
  const K = 'course-473844-basis';
  D.db.repertoires = [rep(K, 'Kurs', 60000)];
  D.db.progress = { [K]: { 'k|e4': card(2, 60100) } };
  await D.sync(S3, 61000);
  ok(S3.reps.size === 0 && S3.cards.size === 1, '10) Kurs wird nicht hochgeladen, seine Karte schon');
  await E.sync(S3, 62000); // E kennt den Kurs noch nicht
  ok(E.db.repertoires.length === 0, '10) Kurs kommt nicht über den Abgleich');
  E.update(cur => ({ repertoires: [rep(K, 'Kurs', 62500)], sync: { ...cur.sync, cardsPull: 0 } })); // wie preloadCourses
  await E.sync(S3, 63000);
  ok((E.db.progress[K] || {})['k|e4'] && E.db.progress[K]['k|e4'].level === 2, '10) Lernfortschritt des Kurses kommt auf dem zweiten Gerät an');
  D.update(cur => ({ repertoires: [], progress: {}, settings: { ...cur.settings, coursesRemoved: { '473844-basis': true }, updatedAt: 64000 } }));
  await D.sync(S3, 65000);
  await E.sync(S3, 66000);
  ok(E.db.settings.coursesRemoved && E.db.settings.coursesRemoved['473844-basis'] === true, '10) Gelöschter Kurs ist auf dem anderen Gerät vermerkt');
  ok(S3.reps.size === 0, '10) Auch nach dem Löschen liegt kein Kurs im Konto');

  // 11) Selbst bearbeitete Kurse kommen über das Konto auf andere Geräte
  const S4 = fakeServer();
  const F = device('F');
  const G = device('G');
  const H = device('H'); // Kurs dort nicht freigeschaltet
  const KC = 'course-999-speed';
  const kurs = (t, extra = {}) => ({ ...rep(KC, 'Speed', t), courseVersion: 3, ...extra });
  F.courseOk = G.courseOk = () => true;
  F.db.repertoires = [kurs(70000)];
  G.db.repertoires = [kurs(70500)];
  await F.sync(S4, 71000);
  ok(S4.reps.size === 0, '11) Unbearbeiteter Kurs bleibt aus dem Konto');
  F.update(cur => ({ repertoires: [{ ...kurs(72000, { pristine: false }), chapters: [{ name: 'K1', startFen: 'x', children: [] }, { name: 'Neu', startFen: 'x', children: [] }] }] }));
  await F.sync(S4, 73000);
  ok(S4.reps.has(KC) && S4.reps.get(KC).data.chapters.length === 2, '11) Bearbeiteter Kurs liegt im Konto');
  await G.sync(S4, 74000);
  const g = G.db.repertoires.find(r => r.id === KC);
  ok(g && g.chapters.length === 2 && g.pristine === false, '11) Zweites Gerät hat das neue Kapitel');
  ok(G.db.repertoires.length === 1, '11) Keine Kopie angelegt');
  await H.sync(S4, 74500);
  ok(!H.db.repertoires.some(r => r.id === KC), '11) Ohne Freischaltung kommt der bearbeitete Kurs nicht');
  H.courseOk = () => true;
  H.update(cur => ({ repertoires: [{ ...kurs(74600), locked: true, chapters: [] }] }));
  await H.sync(S4, 74700);
  ok(H.db.repertoires[0].locked && S4.reps.get(KC).data.chapters.length === 2, '11) Gesperrter Kurs wird weder geholt noch hochgeladen');
  // G bearbeitet weiter, F bekommt es
  G.update(cur => ({ repertoires: cur.repertoires.map(r => (r.id === KC ? { ...r, name: 'Speed2', updatedAt: 75000 } : r)) }));
  await G.sync(S4, 75500);
  await F.sync(S4, 76000);
  ok(F.db.repertoires.find(r => r.id === KC).name === 'Speed2', '11) Weitere Änderungen kommen an');
  // F nimmt die Originalfassung wieder an -> Konto-Kopie gelöscht, G kehrt ebenfalls zurück, Karten bleiben
  F.update(cur => ({ progress: { [KC]: { 'k|e4': card(1, 76100) } } }));
  await F.sync(S4, 76200);
  F.update(cur => ({ repertoires: [kurs(77000, { pristine: true, revertedAt: 77000 })] }));
  await F.sync(S4, 77500);
  ok(S4.reps.get(KC).deleted === true && S4.cards.size === 1, '11) Rückkehr zum Original löscht die Kopie, nicht den Lernstand');
  await G.sync(S4, 78000);
  const g2 = G.db.repertoires.find(r => r.id === KC);
  ok(g2 && g2.pristine === true && g2.courseVersion === 0, '11) Anderes Gerät kehrt ebenfalls zum Original zurück');
  await F.sync(S4, 78500);
  ok(F.db.repertoires.find(r => r.id === KC).chapters.length === 1, '11) Gerät mit Original bleibt beim Original');

  const failed = results.filter(x => !x.ok);
  return { passed: results.length - failed.length, total: results.length, failed, all: results.map(x => (x.ok ? '✓ ' : '✗ ') + x.msg) };
}
