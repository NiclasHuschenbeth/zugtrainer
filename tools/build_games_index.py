"""Baut aus den Lichess-Übertragungen (database.lichess.org/broadcast, CC BY-SA 4.0) einen Partien-Index für den Trainer.

Aufruf:  python -X utf8 tools/build_games_index.py <ausgabe-ordner> <datei1.pgn.zst> [<datei2.pgn.zst> ...]

Auswahl: normale Schachpartien, beide Spieler mit Elo, Elo-Schnitt ab 2200, keine Computer (Elo ab 3000), beendet, mindestens 10 Halbzüge, ohne Doppelte.

Ausgabe (alles JSON):
  meta.json        Spieler, Turniere und je Partie: Weiß, Elo, Schwarz, Elo, Ergebnis, Datum, Turnier, Bedenkzeit (spaltenweise)
  moves/<n>.json   Züge der Partien (SAN, durch Leerzeichen getrennt), je 200 Partien eine Datei
  pos/<abc>.json   Stellungen bis Halbzug MAXPLY; Schlüssel = FNV-1a-64 der Stellung (Brett, Zugrecht, Rochaderechte),
                   die ersten drei Zeichen bestimmen die Datei. Wert: [Anzahl, Weiß gewinnt, Remis, Schwarz gewinnt, Partie, nächster Zug, Partie, nächster Zug, ...]
                   Bei vielen Partien nur eine Auswahl: die KEEP mit dem höchsten Elo-Schnitt und die KEEP neuesten.
"""
import io, json, os, re, sys, time, collections
import chess
import zstandard

MAXPLY = 40
KEEP = 40
CHUNK = 200
MIN_AVG = 2200

tag_re = re.compile(r'\[(\w+) "(.*)"\]')
comment_re = re.compile(r'\{[^}]*\}')
var_re = re.compile(r'\([^()]*\)')
num_re = re.compile(r'\d+\.(\.\.)?')
nag_re = re.compile(r'\$\d+')
NOT_OTB = re.compile(r'TCEC|\bCCC\b|computer|engine|variant:', re.I)
RESULTS = {'1-0': 0, '1/2-1/2': 1, '0-1': 2}


def fnv64(s):
    h = 0xcbf29ce484222325
    for b in s.encode('utf-8'):
        h ^= b
        h = (h * 0x100000001b3) & 0xFFFFFFFFFFFFFFFF
    return f'{h:016x}'


def pos_key(board):
    f = board.fen().split(' ')
    return f'{f[0]} {f[1]} {f[2]}'


def read_games(path):
    with open(path, 'rb') as fh:
        text = io.TextIOWrapper(zstandard.ZstdDecompressor().stream_reader(fh), encoding='utf-8', errors='replace')
        tags, moves = {}, []
        for line in text:
            if line.startswith('['):
                if moves:
                    yield tags, ' '.join(moves)
                    tags, moves = {}, []
                m = tag_re.match(line)
                if m:
                    tags[m.group(1)] = m.group(2)
            elif line.strip():
                moves.append(line.strip())
        if tags:
            yield tags, ' '.join(moves)


def elo(t, k):
    try:
        return int(t.get(k) or 0)
    except ValueError:
        return 0


# Turniernamen, die auf Schnell- oder Blitzschach deuten (viele Übertragungen haben keine Bedenkzeit-Angabe)
BLITZ_EVENT = re.compile(r'blitz|bullet|armageddon|speed ?chess|titled', re.I)
RAPID_EVENT = re.compile(r'rapid|rápid|schnell|tie-?break|play-?offs?|esports|\b960\b|freestyle|chess ?com open', re.I)


def speed(tc, event=''):
    if BLITZ_EVENT.search(event):
        return 'b'
    if RAPID_EVENT.search(event):
        return 's'
    m = re.match(r'(\d+)\+', tc or '')
    if not m:
        return ''
    v = int(m.group(1))
    # Angabe mal in Sekunden (1800+3, 180+2), mal in Minuten (90+30, 120+30): ab 150 sind es Sekunden
    v = v / 60 if v >= 150 else v
    return 'b' if v < 10 else 's' if v < 60 else 'k'  # Blitz, Schnell, Klassisch


def sans_of(text):
    body = comment_re.sub(' ', text)
    while True:
        b2 = var_re.sub(' ', body)
        if b2 == body:
            break
        body = b2
    body = nag_re.sub(' ', num_re.sub(' ', body))
    return [x.rstrip('!?') for x in body.split() if x not in ('1-0', '0-1', '1/2-1/2', '*')]


# Spieltag aus dem Lichess-Zeitplan der Runde: Das Date-Feld der Übertragungen ist oft der Tag, an dem die Übertragung
# angelegt wurde (z. B. WM 2026: alle Partien „11.11.“). Zwischenspeicher rounds.json (Runde -> JJJJMMTT, 0 = unbekannt)
# wird mitveröffentlicht und beim nächsten Lauf wiederverwendet, damit nur neue Turniere abgefragt werden.
API = 'https://lichess.org/api/broadcast/'
UA = {'User-Agent': 'zugtrainer-partien (github.com/NiclasHuschenbeth/zugtrainer-partien)', 'Accept': 'application/json'}


def api_get(url):
    import urllib.request, urllib.error
    for attempt in range(4):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=30) as r:
                time.sleep(0.25)
                return json.load(r)
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None
            if e.code == 429:
                time.sleep(65)
                continue
            time.sleep(5)
        except Exception:
            time.sleep(5)
    raise RuntimeError('Lichess nicht erreichbar: ' + url)


def ymd(ms):
    return int(time.strftime('%Y%m%d', time.gmtime(ms / 1000))) if ms else 0


def round_dates(urls, cache_path, budget):
    """urls: Runden-ID -> BroadcastURL. Liefert Runden-ID -> JJJJMMTT (0 = unbekannt)."""
    cache = {}
    if cache_path and os.path.exists(cache_path):
        try:
            cache = json.load(open(cache_path, encoding='utf-8'))
        except ValueError:
            cache = {}
    start, asked = time.time(), 0
    for rid, url in urls.items():
        if rid in cache:
            continue
        if time.time() - start > budget:
            print('Zeitlimit für Rundendaten erreicht, Rest beim nächsten Lauf', flush=True)
            break
        parts = url.split('/')
        if len(parts) < 7:
            cache[rid] = 0
            continue
        try:
            r = api_get(API + '/'.join(parts[4:7]))
            t = r and api_get(API + r['tour']['id'])
        except (RuntimeError, KeyError, TypeError):
            continue  # später nochmal versuchen
        asked += 1
        for x in ((t or {}).get('rounds') or []) + ([r['round']] if r else []):
            if x.get('id'):
                cache[x['id']] = ymd(x.get('startsAt'))
        cache.setdefault(rid, 0)
    print(f'Rundendaten: {asked} Turniere abgefragt, {len(cache)} Runden bekannt', flush=True)
    if cache_path:
        json.dump(cache, open(cache_path, 'w', encoding='utf-8'), separators=(',', ':'))
    return cache


def main():
    out, files = sys.argv[1], sys.argv[2:]
    t0 = time.time()
    st = collections.Counter()
    players, events = {}, {}
    meta = {'w': [], 'we': [], 'b': [], 'be': [], 'r': [], 'd': [], 'e': [], 'tc': []}
    moves = []
    rounds = []  # je Partie die Runden-ID der Übertragung
    seen = set()
    positions = collections.defaultdict(list)  # key -> [(gid, nächster Zug in SAN oder '')]

    def pid(name):
        return players.setdefault(name, len(players))

    def eid(name):
        return events.setdefault(name, len(events))

    for path in files:
        for tags, text in read_games(path):
            st['gelesen'] += 1
            if tags.get('Variant', 'Standard') != 'Standard' or tags.get('FEN'):
                continue
            we, be = elo(tags, 'WhiteElo'), elo(tags, 'BlackElo')
            if not we or not be or (we + be) / 2 < MIN_AVG:
                continue
            if max(we, be) >= 3000 or NOT_OTB.search(tags.get('Event', '')):  # Computerturniere (TCEC, CCC …) und Varianten laufen auch als Übertragung
                st['Computerpartien'] += 1
                continue
            res = RESULTS.get(tags.get('Result'))
            if res is None:
                st['unbeendet'] += 1
                continue
            sans = sans_of(text)
            if len(sans) < 10:
                st['zu kurz'] += 1
                continue
            # Doppelt: gleiche Spieler, gleicher Tag, gleiche ersten 30 Halbzüge (dieselbe Partie läuft oft in mehreren Übertragungen,
            # teils unvollständig)
            dup = (tags.get('White'), tags.get('Black'), tags.get('Date') or tags.get('UTCDate'), ' '.join(sans[:30]))
            if dup in seen:
                st['doppelt'] += 1
                continue
            board = chess.Board()
            keys = []
            ok = True
            for i, s in enumerate(sans):
                try:
                    board.push_san(s)
                except Exception:
                    ok = False
                    break
                if i < MAXPLY:
                    keys.append(pos_key(board))
            if not ok and len(keys) < 10:
                st['Zugfehler'] += 1
                continue
            if not ok:
                sans = sans[:i]  # Partie bis zum letzten gültigen Zug behalten
                st['gekürzt (Zugfehler)'] += 1
            seen.add(dup)
            gid = len(moves)
            d = re.sub(r'\D', '', tags.get('Date', '') or tags.get('UTCDate', ''))[:8]
            meta['w'].append(pid(tags.get('White', '?')))
            meta['we'].append(we)
            meta['b'].append(pid(tags.get('Black', '?')))
            meta['be'].append(be)
            meta['r'].append(res)
            meta['d'].append(int(d) if len(d) == 8 and '?' not in d else 0)
            meta['e'].append(eid(tags.get('Event', '?')))
            meta['tc'].append(speed(tags.get('TimeControl'), tags.get('Event', '')))
            moves.append(' '.join(sans))
            rounds.append((tags.get('BroadcastURL') or '').rstrip('/'))
            positions[pos_key(chess.Board())].append((gid, sans[0]))
            for ply, k in enumerate(keys, 1):
                positions[k].append((gid, sans[ply] if ply < len(sans) else ''))
    st['Partien im Index'] = len(moves)

    # Ausgabe
    os.makedirs(out + '/pos', exist_ok=True)
    os.makedirs(out + '/moves', exist_ok=True)
    # Spieltag aus dem Rundenplan (falls bekannt) statt des Date-Felds
    # stärkste Turniere zuerst, falls das Zeitlimit nicht für alle reicht
    best = {}
    for g, u in enumerate(rounds):
        if u:
            best[u] = max(best.get(u, 0), meta['we'][g] + meta['be'][g])
    urls = {u.split('/')[-1]: u for u in sorted(best, key=lambda u: -best[u])}
    cache = round_dates(urls, os.environ.get('ROUNDS'), float(os.environ.get('ROUNDS_BUDGET', '4200')))
    fixed = 0
    for g, u in enumerate(rounds):
        d = cache.get(u.split('/')[-1], 0) if u else 0
        if d and d != meta['d'][g]:
            meta['d'][g] = d
            fixed += 1
    print(f'Datum aus Rundenplan korrigiert: {fixed}', flush=True)
    m = {'players': list(players), 'events': list(events), **{k: v if k != 'tc' else ''.join(c or '-' for c in v) for k, v in meta.items()}}
    json.dump(m, open(out + '/meta.json', 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
    for c in range(0, len(moves), CHUNK):
        json.dump(moves[c:c + CHUNK], open(f'{out}/moves/{c // CHUNK}.json', 'w', encoding='utf-8'), separators=(',', ':'))

    avg = lambda g: meta['we'][g] + meta['be'][g]
    shards = collections.defaultdict(dict)
    for k, lst in positions.items():
        n = len(lst)
        wdl = [0, 0, 0]
        for g, _ in lst:
            wdl[meta['r'][g]] += 1
        if n > 2 * KEEP:
            by_elo = sorted(lst, key=lambda x: -avg(x[0]))[:KEEP]
            by_date = sorted(lst, key=lambda x: -meta['d'][x[0]])[:KEEP]
            lst = list(dict.fromkeys(by_elo + by_date))
        flat = [n, *wdl]
        for g, nxt in lst:
            flat += [g, nxt]
        h = fnv64(k)
        shards[h[:3]][h[3:]] = flat
    for s, d in shards.items():
        json.dump(d, open(f'{out}/pos/{s}.json', 'w'), separators=(',', ':'))
    st['Stellungen'] = len(positions)
    json.dump({'files': [os.path.basename(f) for f in files], 'games': len(moves), 'maxPly': MAXPLY, 'built': time.strftime('%Y-%m-%d')},
              open(out + '/info.json', 'w'), separators=(',', ':'))
    print('Zeit', round(time.time() - t0), 's')
    for k, v in st.items():
        print(f'{k}: {v}')


if __name__ == '__main__':
    main()
