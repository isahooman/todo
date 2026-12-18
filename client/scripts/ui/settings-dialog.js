import { DialogBuilder } from './dialog-builder.js';

const FADE_DONE_KEY = 'pond-fade-done';

function getFadeDone() {
  return localStorage.getItem(FADE_DONE_KEY) !== 'off';
}

function applyFade(enabled) {
  if (enabled) {
    document.documentElement.removeAttribute('data-fade-done');
    localStorage.removeItem(FADE_DONE_KEY);
  } else {
    document.documentElement.dataset.fadeDone = 'off';
    localStorage.setItem(FADE_DONE_KEY, 'off');
  }
}

applyFade(getFadeDone());

export function showSettingsDialog() {
  new DialogBuilder()
    .title('Settings')
    .checkbox({
      id: 'fade-done',
      label: 'Fade completed and dropped items',
      value: getFadeDone(),
      onChange: applyFade,
    })
    .button('Close', { close: true })
    .show();
}
