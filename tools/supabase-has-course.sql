-- Vor dem Versand des Anmelde-Codes: Hat diese E-Mail-Adresse einen aktiven Modern-Chess-Kurs?
-- Gibt nur ja/nein zurück (keine Kursnamen, keine anderen Daten). Aufrufbar ohne Anmeldung.
-- Wunsch Niclas 02.12.2026: Kunden mit falscher Adresse sollen das gleich erfahren, nicht erst nach dem Code.
create or replace function public.has_course(p_email text)
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select exists (
    select 1 from public.entitlements e
    where e.email = lower(trim(p_email))
      and e.status = 'active'
      and (e.valid_until is null or e.valid_until > now())
  );
$$;

revoke all on function public.has_course(text) from public;
grant execute on function public.has_course(text) to anon, authenticated;
