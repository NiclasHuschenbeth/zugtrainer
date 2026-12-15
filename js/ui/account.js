import { html, useEffect, useRef, useState } from 'preact';
import { CONFIG } from '../config.js';

/** Lädt Cloudflare Turnstile erst, wenn jemand die Anmeldung öffnet. */
let turnstileScript = null;
function loadTurnstile() {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (!turnstileScript) {
    turnstileScript = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      s.async = true;
      s.onload = () => resolve(window.turnstile);
      s.onerror = () => {
        turnstileScript = null;
        reject(new Error('Der Bot-Schutz konnte nicht geladen werden. Bist du online?'));
      };
      document.head.appendChild(s);
    });
  }
  return turnstileScript;
}

const fmt = ts => (ts ? new Date(ts).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' }) : 'noch nie');

/** Anmelde-Fenster (E-Mail-Link) bzw. Kontoübersicht mit Abgleich-Status. */
export function AccountDialog({ account, status, lastSync, onClose, onSend, onVerify, onSyncNow, onSignOut, onDelete }) {
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [step, setStep] = useState('email'); // email | sent
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [token, setToken] = useState('');
  const [slow, setSlow] = useState(false); // Sicherheitsprüfung braucht auffällig lange
  const box = useRef(null);
  const widget = useRef(null);
  const needCaptcha = !!CONFIG.turnstileSiteKey;

  // Bot-Schutz: das Feld erscheint nur im Anmeldeformular
  useEffect(() => {
    if (!needCaptcha || account || step !== 'email' || !box.current) return;
    let gone = false;
    setSlow(false);
    const slowTimer = setTimeout(() => !gone && setSlow(true), 8000);
    loadTurnstile()
      .then(ts => {
        if (gone || !box.current) return;
        widget.current = ts.render(box.current, {
          sitekey: CONFIG.turnstileSiteKey,
          theme: 'light',
          language: 'de',
          callback: t => setToken(t),
          'expired-callback': () => setToken(''),
          'error-callback': () => setToken(''),
        });
      })
      .catch(err => setError(err.message));
    return () => {
      gone = true;
      clearTimeout(slowTimer);
      if (widget.current != null && window.turnstile) {
        try {
          window.turnstile.remove(widget.current);
        } catch {
          // egal
        }
      }
      widget.current = null;
    };
  }, [account, step]);

  /** Englische Meldungen von Supabase in verständliches Deutsch. */
  const germanAuthError = err => {
    const m = String((err && err.message) || '');
    if (err && err.code === 'no-course') return 'Mit dieser E-Mail-Adresse gibt es bei Modern Chess keinen Kurs. Bitte prüfe die Schreibweise oder nimm die Adresse, mit der du gekauft hast. Aktuell ist der Trainer nur mit einem Modern-Chess-Kurs nutzbar.';
    if (/expired|invalid|otp|token/i.test(m)) return 'Der Code stimmt nicht oder ist abgelaufen. Prüfe den Code aus der neuesten E-Mail oder fordere einen neuen an. Kam keine E-Mail an, war die Adresse vielleicht nicht richtig geschrieben.';
    if (/rate|too many|seconds/i.test(m)) return 'Zu viele Versuche in kurzer Zeit. Bitte warte eine Minute und versuche es dann noch einmal.';
    if (/email.*(invalid|format)|valid email/i.test(m)) return 'Diese E-Mail-Adresse ist nicht gültig. Bitte prüfe die Schreibweise.';
    if (/captcha/i.test(m)) return 'Die Sicherheitsprüfung hat nicht geklappt. Bitte lade die Seite neu und versuche es noch einmal.';
    if (/fetch|network/i.test(m)) return 'Keine Verbindung. Prüfe deine Internetverbindung.';
    return 'Das hat leider nicht geklappt. Bitte versuche es noch einmal.';
  };

  const run = async fn => {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (err) {
      setError(germanAuthError(err));
    }
    setBusy(false);
  };

  const send = ev => {
    ev.preventDefault();
    run(async () => {
      try {
        await onSend(email.trim(), token);
      } catch (err) {
        // Ein Token gilt nur einmal: neues anfordern
        setToken('');
        if (widget.current != null && window.turnstile) window.turnstile.reset(widget.current);
        throw err;
      }
      setStep('sent');
    });
  };
  const verify = ev => {
    ev.preventDefault();
    run(async () => {
      await onVerify(email.trim(), code);
      onClose();
    });
  };

  return html`<div class="modal" onClick=${e => e.target === e.currentTarget && onClose()}>
    <div class="modal-box account">
      <div class="row between">
        <h2 class="flat">${account ? 'Dein Konto' : 'Anmelden'}</h2>
        <button class="btn ghost small" onClick=${onClose}>Schließen</button>
      </div>

      ${account
        ? html`
            <p>Angemeldet als <b>${account.email}</b>.</p>
            <p class="muted small">
              Deine Repertoires und dein Lernfortschritt werden automatisch mit deinem Konto abgeglichen und stehen auf allen Geräten bereit.
              Ohne Internet arbeitest du weiter, der Abgleich holt sich danach alles nach.
            </p>
            <div class=${`msg ${status === 'error' ? 'bad' : status === 'syncing' ? 'info' : 'ok'}`}>
              ${status === 'syncing'
                ? 'Abgleich läuft …'
                : status === 'error'
                  ? 'Der letzte Abgleich ist fehlgeschlagen. Er wird automatisch erneut versucht.'
                  : status === 'offline'
                    ? 'Du bist offline. Der Abgleich läuft, sobald du wieder verbunden bist.'
                    : 'Alles abgeglichen.'}
              <div class="muted small">Zuletzt: ${fmt(lastSync)}</div>
            </div>
            <div class="row">
              <button class="btn primary" disabled=${status === 'syncing'} onClick=${onSyncNow}>Jetzt abgleichen</button>
              <button class="btn" onClick=${() => run(onSignOut)}>Abmelden</button>
            </div>
            <p class="muted small">Beim Abmelden werden die Daten von diesem Gerät entfernt. Sie bleiben in deinem Konto und kommen bei der nächsten Anmeldung zurück.</p>
            <p class="small"><button class="link danger" onClick=${() => run(onDelete)}>Konto und alle Daten im Konto löschen</button></p>
          `
        : step === 'email'
          ? html`<form class="stack" onSubmit=${send}>
              <div class="msg info">
                <b>Kurs gekauft?</b> Nimm die E-Mail-Adresse, mit der du gekauft hast. Deine Kurse werden dann automatisch freigeschaltet.
              </div>
              <p class="muted">
                Du bekommst eine E-Mail mit ${CONFIG.emailCode ? 'einem Code' : 'einem Anmelde-Link'}, ein Passwort brauchst du nicht.
                Das Konto ist kostenlos, und dein Lernfortschritt steht danach auf allen deinen Geräten bereit.
              </p>
              <label>E-Mail-Adresse
                <input type="email" required autocomplete="email" value=${email} onInput=${e => setEmail(e.target.value)} placeholder="du@beispiel.de" />
              </label>
              ${needCaptcha &&
              html`<div class="captcha-wrap">
                <div ref=${box} class="captcha"></div>
                ${!token && !error && html`<p class="muted small">
                  ${slow
                    ? html`Die Sicherheitsprüfung lädt nicht. <button type="button" class="link small" onClick=${() => location.reload()}>Seite neu laden</button>`
                    : 'Sicherheitsprüfung läuft … Der Knopf wird gleich frei.'}
                </p>`}
              </div>`}
              ${error && html`<div class="msg bad">${error}</div>`}
              <div class="row">
                <button class="btn primary" type="submit" disabled=${busy || !email || (needCaptcha && !token)}>${busy ? 'Sende …' : CONFIG.emailCode ? 'Code senden' : 'Anmelde-Link senden'}</button>
              </div>
              <p class="muted small">
                Mit der Anmeldung stimmst du der Verarbeitung deiner E-Mail-Adresse zur Kontoverwaltung zu, siehe${' '}
                ${CONFIG.datenschutzUrl ? html`<a href=${CONFIG.datenschutzUrl} target="_blank" rel="noopener">Datenschutzerklärung</a>` : 'Datenschutzerklärung'}.
              </p>
            </form>`
          : html`<div class="stack">
              ${CONFIG.emailCode
                ? html`<div class="msg ok">Wir haben dir eine E-Mail an <b>${email}</b> geschickt. Schau auch im Spam-Ordner nach.</div>
                    <form class="stack" onSubmit=${verify}>
                      <label>Code aus der E-Mail
                        <input type="text" inputmode="numeric" autocomplete="one-time-code" value=${code} onInput=${e => setCode(e.target.value)} placeholder="123456" />
                      </label>
                      <button class="btn primary" type="submit" disabled=${busy || !code}>Anmelden</button>
                    </form>
                    <p class="muted small">Du kannst auch auf den Link in der E-Mail klicken. Er meldet dich aber in dem Browser an, in dem er sich öffnet – nicht in der App auf deinem Startbildschirm.</p>`
                : html`<div class="msg ok">Wir haben dir eine E-Mail an <b>${email}</b> geschickt. Klicke auf den Link darin – dann bist du angemeldet. Schau auch im Spam-Ordner nach.</div>`}
              ${error && html`<div class="msg bad">${error}</div>`}
              <div class="row"><button class="btn ghost" onClick=${() => { setStep('email'); setError(''); }}>Andere Adresse verwenden</button></div>
            </div>`}
      ${account && error && html`<div class="msg bad">${error}</div>`}
    </div>
  </div>`;
}

/** Kommt jemand über den Link aus der Anmeldemail, meldet erst dieser Knopf an (siehe takeLoginHash in cloud.js). */
export function LinkLogin({ signedIn, onConfirm, onClose, onNewCode }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      await onConfirm();
      onClose();
    } catch {
      setFailed(true);
    }
    setBusy(false);
  };
  return html`<div class="modal">
    <div class="modal-box account" role="dialog" aria-label="Anmelden">
      <h2>Anmelden</h2>
      ${failed
        ? html`<p>Dieser Link ist abgelaufen oder wurde schon benutzt. Fordere einfach einen neuen Code an und tippe die Ziffern ein.</p>
            <div class="row">
              <button class="btn" onClick=${onNewCode}>Neuen Code anfordern</button>
              <button class="btn ghost" onClick=${onClose}>Schließen</button>
            </div>`
        : html`<p>${signedIn ? 'Du bist auf diesem Gerät schon angemeldet. Mit dem Knopf meldest du dich mit der Adresse aus der Mail an.' : 'Klicke auf den Knopf, um dich im Modern Chess Trainer anzumelden.'}</p>
            <div class="row">
              <button class="btn" disabled=${busy} onClick=${go}>${busy ? 'Melde an …' : 'Jetzt anmelden'}</button>
              <button class="btn ghost" disabled=${busy} onClick=${onClose}>Abbrechen</button>
            </div>`}
    </div>
  </div>`;
}
