// Hell/Dunkel-Darstellung. Gilt pro Gerät (localStorage), damit beim Öffnen nichts aufblitzt.
// Die erste Anwendung passiert schon im <head> von index.html; hier nur Umschalten und Systemwechsel.
const KEY = 'zt-theme';
const media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

export function getTheme() {
  try {
    const t = localStorage.getItem(KEY);
    return t === 'dark' || t === 'auto' ? t : 'light';
  } catch {
    return 'light';
  }
}

export function applyTheme(t = getTheme()) {
  const dark = t === 'dark' || (t === 'auto' && media && media.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  const meta = document.querySelector('meta[name=theme-color]');
  if (meta) meta.content = dark ? '#141A24' : '#ffffff';
}

export function setTheme(t) {
  try {
    localStorage.setItem(KEY, t);
  } catch {}
  applyTheme(t);
}

if (media && media.addEventListener) media.addEventListener('change', () => applyTheme());
applyTheme();
