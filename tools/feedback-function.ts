// Supabase Edge Function "feedback": nimmt Nachrichten aus dem Feedback-Fenster des Trainers entgegen.
// Nur für angemeldete Nutzer (JWT-Prüfung von Supabase). Jede Nachricht wird in der Tabelle feedback gespeichert
// (tools/supabase-feedback.sql) und danach per Mail an FEEDBACK_TO weitergeleitet (Antworten gehen an den Kunden).
// Secrets: SMTP_HOST, SMTP_PORT (465, weil Supabase 25 und 587 sperrt), SMTP_USER, SMTP_PASS, FEEDBACK_TO.
// Fehlt SMTP_PASS, wird nur gespeichert (mailed = false).
import { createClient } from 'npm:@supabase/supabase-js@2';
import nodemailer from 'npm:nodemailer@6';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
const clip = (v: unknown, n: number) => String(v ?? '').trim().slice(0, n);
const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'method' }, 405);

  const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  const { data: userData, error: userError } = await sb.auth.getUser(token);
  const user = userData?.user;
  if (userError || !user) return json({ error: 'auth' }, 401);

  // deno-lint-ignore no-explicit-any
  let body: any = {};
  try {
    body = await req.json();
  } catch {
    return json({ error: 'body' }, 400);
  }
  const message = clip(body.message, 5000);
  if (!message) return json({ error: 'empty' }, 400);
  let email = clip(body.email, 200);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) email = '';
  const row = {
    user_id: user.id,
    account_email: user.email ?? null,
    name: clip(body.name, 80) || null,
    email: email || null,
    message,
    context: clip(body.context, 300) || null,
    user_agent: clip(req.headers.get('user-agent'), 300) || null,
  };

  // Schutz vor Missbrauch: höchstens 5 Nachrichten pro Stunde und Konto
  const since = new Date(Date.now() - 3600_000).toISOString();
  const { count } = await sb.from('feedback').select('id', { count: 'exact', head: true }).eq('user_id', user.id).gte('created_at', since);
  if ((count ?? 0) >= 5) return json({ error: 'too-many' }, 429);

  const { data: saved, error: saveError } = await sb.from('feedback').insert(row).select('id').single();
  if (saveError) return json({ error: 'save' }, 500);

  const pass = Deno.env.get('SMTP_PASS');
  if (!pass) return json({ ok: true, mailed: false });

  const to = Deno.env.get('FEEDBACK_TO') || 'kontakt@modernchess.de';
  const from = Deno.env.get('SMTP_USER')!;
  const replyTo = row.email || row.account_email || undefined;
  const who = row.name || replyTo || 'unbekannt';
  const lines = [
    ['Name', row.name || '–'],
    ['E-Mail für Rückfragen', row.email || '–'],
    ['Konto', row.account_email || '–'],
    ['Seite', row.context || '–'],
    ['Gerät', row.user_agent || '–'],
  ];
  try {
    const port = Number(Deno.env.get('SMTP_PORT') || 465);
    const mailer = nodemailer.createTransport({ host: Deno.env.get('SMTP_HOST'), port, secure: port === 465, auth: { user: from, pass } });
    await mailer.sendMail({
      from: `"Modern Chess Trainer" <${from}>`,
      to,
      replyTo,
      subject: `Trainer-Feedback von ${who}`,
      text: `${message}\n\n---\n${lines.map(([k, v]) => `${k}: ${v}`).join('\n')}\n`,
      html: `<div style="font-family:sans-serif;white-space:pre-wrap">${esc(message)}</div><hr><table style="font-family:sans-serif;font-size:13px;color:#555">${lines
        .map(([k, v]) => `<tr><td style="padding-right:12px">${esc(k)}</td><td>${esc(v)}</td></tr>`)
        .join('')}</table>`,
    });
    await sb.from('feedback').update({ mailed: true }).eq('id', saved.id);
    return json({ ok: true, mailed: true });
  } catch (err) {
    await sb.from('feedback').update({ mail_error: String((err as Error)?.message ?? err).slice(0, 500) }).eq('id', saved.id);
    // Gespeichert ist die Nachricht trotzdem: für den Nutzer ist das ein Erfolg
    return json({ ok: true, mailed: false });
  }
});
