const MODE_KEY = 'pond-mode';

function readMode() {
  try {
    return localStorage.getItem(MODE_KEY);
  } catch {
    return null;
  }
}

let mode = readMode();

export const getMode = () => mode;
export const isGuest = () => mode === 'guest';

const SIGN_IN_KEY = 'pond-signing-in';

export function markSigningIn() {
  try {
    localStorage.setItem(SIGN_IN_KEY, '1');
  } catch {}
}

export function takeSigningIn() {
  try {
    const marked = localStorage.getItem(SIGN_IN_KEY) === '1';
    localStorage.removeItem(SIGN_IN_KEY);
    return marked;
  } catch {
    return false;
  }
}

export function setMode(next) {
  mode = next || null;
  try {
    if (mode) localStorage.setItem(MODE_KEY, mode);
    else localStorage.removeItem(MODE_KEY);
  } catch {}
}
