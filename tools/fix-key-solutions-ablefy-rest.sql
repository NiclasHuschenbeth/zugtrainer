-- Entfernt mitkopierten Ablefy-Text aus den Lösungstexten der Schlüsselstellungen
-- („Es ist Zeit für ein Quiz …“, „Abschluss-Quiz …“, „Aufgabe 12 …“, „LEKTION NEUSTARTEN“, „KURSINHALT“)
-- und vorangestellte Beschriftungen wie „Antwort 2:“. Die Kurs-PGNs bleiben unverändert.

-- 1) Vorschau: welche Texte würden sich ändern?
with x as (
  select c.id, k, v,
    btrim(regexp_replace(
      regexp_replace(v, '\s*(Es ist Zeit f(ü|ue)r ein Quiz|Abschluss-Quiz|Aufgabe\s*\d+|LEKTION NEUSTARTEN|KURSINHALT).*$', ''),
      '^\s*Antwort\s*\d+\s*:?\s*', '')) as neu
  from public.courses c, jsonb_each_text(c.key_solutions) as e(k, v)
)
select id, count(*) filter (where neu <> v) as geaendert, count(*) as gesamt,
       min(length(neu)) filter (where neu <> v) as kuerzester_neuer_text
from x group by id order by id;

-- 2) Ändern (Version +1, damit die Trainer die neue Fassung laden)
-- update public.courses c set
--   key_solutions = (
--     select jsonb_object_agg(k, btrim(regexp_replace(
--       regexp_replace(v, '\s*(Es ist Zeit f(ü|ue)r ein Quiz|Abschluss-Quiz|Aufgabe\s*\d+|LEKTION NEUSTARTEN|KURSINHALT).*$', ''),
--       '^\s*Antwort\s*\d+\s*:?\s*', '')))
--     from jsonb_each_text(c.key_solutions) as e(k, v)),
--   version = c.version + 1
-- where exists (
--   select 1 from jsonb_each_text(c.key_solutions) as e(k, v)
--   where v ~ '(Es ist Zeit f(ü|ue)r ein Quiz|Abschluss-Quiz|Aufgabe\s*\d+|LEKTION NEUSTARTEN|KURSINHALT)' or v ~ '^\s*Antwort\s*\d+');
