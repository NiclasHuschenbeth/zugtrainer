// Zugangssperre (vorerst): Der Trainer ist nur für Käufer eines Modern-Chess-Kurses nutzbar.
// Später soll es einen freien Teil geben und die vollen Funktionen erst mit einem Kurs.
import { html } from 'preact';

const SHOP = 'https://modernchess.de/shop';

/** state: 'signedout' | 'checking' | 'none' | 'error' */
export function Gate({ state, email, onLogin, onOtherEmail, onRetry }) {
  return html`<div class="gate card stack">
    <h1 class="flat">Modern Chess Trainer</h1>
    ${state === 'signedout' &&
    html`<p>Der Trainer ist für Käufer der Modern-Chess-Eröffnungskurse. Melde dich mit der E-Mail-Adresse an, mit der du deinen Kurs gekauft hast. Deine Kurse sind dann schon drin.</p>
      <div class="row">
        <button class="btn primary" onClick=${onLogin}>Anmelden</button>
        <a class="btn" href=${SHOP} target="_blank" rel="noopener">Kurse ansehen ↗</a>
      </div>`}
    ${state === 'checking' && html`<p class="muted">Deine Kurse werden geprüft …</p>`}
    ${state === 'error' &&
    html`<p>Deine Kurse konnten gerade nicht geprüft werden. Prüfe deine Internetverbindung.</p>
      <div class="row"><button class="btn primary" onClick=${onRetry}>Erneut versuchen</button></div>`}
    ${state === 'none' &&
    html`<p>Für <b>${email}</b> ist noch kein Kurs freigeschaltet.</p>
      <p class="muted">Hast du mit einer anderen E-Mail-Adresse gekauft? Dann melde dich mit dieser an. Nach einem neuen Kauf erscheint der Kurs hier nach wenigen Minuten.</p>
      <div class="row">
        <button class="btn primary" onClick=${onOtherEmail}>Mit anderer E-Mail anmelden</button>
        <a class="btn" href=${SHOP} target="_blank" rel="noopener">Kurse ansehen ↗</a>
        <button class="btn ghost" onClick=${onRetry}>Erneut prüfen</button>
      </div>`}
  </div>`;
}
