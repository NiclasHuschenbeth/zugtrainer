-- Feedback aus dem Trainer (Knopf unten rechts). Geschrieben nur von der Edge Function "feedback" (tools/feedback-function.ts)
-- mit dem Service-Schlüssel; Nutzer selbst haben keinen direkten Zugriff.
create table if not exists public.feedback (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  user_id uuid,
  account_email text,
  name text,
  email text,
  message text not null,
  context text,
  user_agent text,
  mailed boolean not null default false,
  mail_error text
);
alter table public.feedback enable row level security;
revoke all on public.feedback from anon, authenticated;
-- Neue Tabellen bekommen hier nicht automatisch Rechte für den Service-Schlüssel (sonst Fehler "save" in der Funktion)
grant select, insert, update on public.feedback to service_role;
create index if not exists feedback_user_time on public.feedback (user_id, created_at desc);
