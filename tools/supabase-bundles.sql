-- Pakete (Ablefy-Bundles) in Einzelkurse aufschlüsseln.
-- Ablefy meldet beim Paketkauf nur die Paketnummer. Kurse hängen aber an den Einzelnummern.
-- Ein Trigger trägt deshalb bei jeder Paket-Freischaltung die Einzelkurse mit ein (source „paket:<nummer>“).
-- Wird das Paket gesperrt (Erstattung, Entzug), werden nur die Einzelkurse gesperrt, die über das Paket kamen.
-- Einzeln gekaufte Kurse werden nie gesperrt, höchstens durch das Paket freigeschaltet.

create table if not exists public.bundles (
  bundle_id text not null,
  part_id   text not null,
  primary key (bundle_id, part_id)
);
alter table public.bundles enable row level security;
revoke all on public.bundles from anon, authenticated;

insert into public.bundles (bundle_id, part_id) values
  ('473848', '394211'), ('473848', '471814'), ('473848', '473844'),  -- Bulletproof Schwarz Komplettpaket
  ('297818', '289015'), ('297818', '294737'),                         -- Gewinner-Repertoire
  ('289904', '289014'), ('289904', '286399')                          -- Sizilianisch Masterclass
on conflict do nothing;

create or replace function public.expand_bundle() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.entitlements (email, product_id, status, source, event_at, valid_until, updated_at)
  select new.email, b.part_id, new.status, 'paket:' || new.product_id, new.event_at, new.valid_until, now()
  from public.bundles b where b.bundle_id = new.product_id
  on conflict (email, product_id) do update set
    status = excluded.status, source = excluded.source, event_at = excluded.event_at,
    valid_until = excluded.valid_until, updated_at = now()
  where public.entitlements.source like 'paket:%'
     or (excluded.status = 'active' and public.entitlements.status <> 'active');
  return new;
end $$;

drop trigger if exists expand_bundle on public.entitlements;
create trigger expand_bundle after insert or update of status, valid_until on public.entitlements
  for each row execute function public.expand_bundle();

-- Einmalig: vorhandene Paket-Freischaltungen aufschlüsseln (löst den Trigger aus)
update public.entitlements set status = status
where product_id in (select bundle_id from public.bundles);
