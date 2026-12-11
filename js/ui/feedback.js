import { html, useState } from 'preact';

/**
 * Feedback-Fenster: Vorname (freiwillig), E-Mail für Rückfragen (vorausgefüllt mit der Login-Adresse) und Nachricht.
 * Die Nachricht geht an die Edge Function "feedback" (tools/feedback-function.ts), wird dort gespeichert und per Mail weitergeleitet.
 */
export function FeedbackDialog({ account, context, onSend, onClose }) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState(account ? account.email : '');
  const [message, setMessage] = useState('');
  const [state, setState] = useState('edit'); // edit | sending | done
  const [error, setError] = useState('');

  const submit = async ev => {
    ev.preventDefault();
    if (!message.trim()) return setError('Bitte schreib eine Nachricht.');
    if (email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return setError('Bitte prüfe die E-Mail-Adresse.');
    setError('');
    setState('sending');
    try {
      await onSend({ name: name.trim(), email: email.trim(), message: message.trim(), context });
      setState('done');
    } catch (err) {
      setState('edit');
      setError(err && err.code === 'too-many'
        ? 'Du hast gerade schon mehrere Nachrichten geschickt. Bitte versuch es später noch einmal.'
        : 'Die Nachricht konnte gerade nicht gesendet werden. Prüfe deine Internetverbindung und versuch es noch einmal.');
    }
  };

  return html`<div class="modal" onClick=${e => e.target === e.currentTarget && onClose()}>
    <div class="modal-box account" role="dialog" aria-label="Feedback">
      <div class="row between">
        <h2 class="flat">Feedback</h2>
        <button class="btn ghost small" onClick=${onClose}>Schließen</button>
      </div>
      ${state === 'done'
        ? html`<div class="msg ok">Danke, deine Nachricht ist angekommen!${email.trim() ? ' Falls wir Rückfragen haben, melden wir uns per E-Mail.' : ''}</div>
            <div class="row"><button class="btn primary" onClick=${onClose}>Fertig</button></div>`
        : html`<form class="stack tight" onSubmit=${submit}>
            <p class="muted small flat">Der Trainer ist noch in der Entwicklung. Fehler, Wünsche, Ideen: Schreib uns, was dir auffällt.</p>
            <div class="grid2">
              <label><span>Vorname <span class="small">(freiwillig)</span></span><input type="text" maxlength="80" value=${name} onInput=${e => setName(e.target.value)} /></label>
              <label>E-Mail für Rückfragen<input type="email" maxlength="200" value=${email} onInput=${e => setEmail(e.target.value)} /></label>
            </div>
            <label>Nachricht<textarea rows="6" maxlength="5000" value=${message} onInput=${e => setMessage(e.target.value)} placeholder="Was ist dir aufgefallen?"></textarea></label>
            ${error && html`<div class="msg bad">${error}</div>`}
            <div class="row">
              <button class="btn primary" type="submit" disabled=${state === 'sending'}>${state === 'sending' ? 'Wird gesendet …' : 'Absenden'}</button>
            </div>
          </form>`}
    </div>
  </div>`;
}
