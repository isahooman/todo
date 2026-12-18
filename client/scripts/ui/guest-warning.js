import { DialogBuilder } from './dialog-builder.js';

const WARNED_KEY = 'pond-guest-warned';

function wasWarned() {
  try {
    return localStorage.getItem(WARNED_KEY) === '1';
  } catch {
    return false;
  }
}

function rememberWarned() {
  try {
    localStorage.setItem(WARNED_KEY, '1');
  } catch {}
}

export async function requestPersistentStorage() {
  if (!navigator.storage?.persist) return null;
  try {
    return (await navigator.storage.persisted()) || (await navigator.storage.persist());
  } catch {
    return null;
  }
}

const isSafari = () => /Safari\//.test(navigator.userAgent) && !/Chrome\/|Chromium\/|Android/.test(navigator.userAgent);
const isStandalone = () =>
  window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true;

function persistenceText(persisted) {
  if (persisted === true) return null;
  return 'If your device is running out of storage space, your browser may delete them without asking.';
}

export async function confirmGuestMode({ onContinue, onSignIn }) {
  if (wasWarned()) return onContinue?.();
  const persisted = await requestPersistentStorage();

  const safariLimit =
    isSafari() && !isStandalone()
      ? "Safari deletes them if you don't visit this site for 7 days. Adding this site to your Home Screen or Dock stops that."
      : "Some browsers, like Safari, delete them if you don't visit this site for 7 days.";

  new DialogBuilder()
    .title('Guest projects stay on this device')
    .description("Your projects are saved only in this browser. They aren't saved online, so they can be lost:")
    .list([
      safariLimit,
      'Clearing your browsing history, cookies or "site data" deletes them.',
      'Private or incognito windows delete them as soon as you close the window.',
      persistenceText(persisted),
      'To keep a copy you can export all of your data by clicking "Guest" in the top left corner',
    ])
    .width(480)
    .button('Sign in instead', {
      onClick: instance => {
        instance.close();
        onSignIn?.();
      },
    })
    .button(null)
    .button('Continue as guest', {
      submit: true,
      onClick: instance => {
        rememberWarned();
        instance.close();
        onContinue?.();
      },
    })
    .show();
}
