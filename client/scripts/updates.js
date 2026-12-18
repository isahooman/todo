import { getClientVersion } from './api/auth.js';
import { DialogBuilder } from './ui/dialog-builder.js';

const env = import.meta.env ?? {};
const CLIENT_VERSION = env.CLIENT_VERSION || null;

const CHECK_INTERVAL_MS = 30 * 60 * 1000;
const DOWNLOAD_TIMEOUT_MS = 5 * 60 * 1000;
const RELOAD_CHANNEL = 'pond-updates';

const serviceWorker = 'serviceWorker' in navigator ? navigator.serviceWorker : null;
const reloadChannel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(RELOAD_CHANNEL) : null;

let lastCheck = 0;
let checking = null;
let asked = false;

async function removeWorkers() {
  if (!serviceWorker) return;
  for (const registration of await serviceWorker.getRegistrations()) await registration.unregister();
  for (const name of await caches.keys()) if (name.startsWith('pond-')) await caches.delete(name);
}

async function activeWorker() {
  if (!serviceWorker) return null;
  return (await serviceWorker.getRegistration())?.active ?? null;
}

function ask(worker, message) {
  return new Promise((resolve, reject) => {
    const { port1, port2 } = new MessageChannel();
    const timer = setTimeout(() => reject(new Error('The update service did not answer')), DOWNLOAD_TIMEOUT_MS);
    port1.onmessage = ({ data }) => {
      clearTimeout(timer);
      if (data?.ok) resolve(data);
      else reject(new Error(data?.error || 'Update failed'));
    };
    worker.postMessage(message, [port2]);
  });
}

async function hasUpdate() {
  const { version } = await getClientVersion();
  return Boolean(version) && version !== CLIENT_VERSION;
}

async function checkForUpdate() {
  if (asked || checking) return;
  lastCheck = Date.now();
  checking = hasUpdate()
    .catch(() => false)
    .finally(() => {
      checking = null;
    });
  if ((await checking) && !asked) showUpdateDialog();
}

async function applyUpdate() {
  const worker = await activeWorker();
  if (worker) await ask(worker, { type: 'update' });
  reloadChannel?.postMessage({ type: 'reload' });
  window.location.reload();
}

function showUpdateDialog() {
  asked = true;
  new DialogBuilder()
    .title('Update available')
    .description('A new version of Todo is ready. You can either update now or continue running the stored version')
    .width(440)
    .button(null)
    .button('Later', { close: true, style: 'secondary' })
    .button('Update now', {
      submit: true,
      onClick: async instance => {
        instance.setError('');
        try {
          await applyUpdate();
        } catch (err) {
          instance.setError(`Couldn't update: ${err.message}`);
        }
      },
    })
    .show();
}

export function initUpdates() {
  if (!CLIENT_VERSION) {
    removeWorkers().catch(err => console.error('Failed to remove the service worker', err));
    return;
  }

  reloadChannel?.addEventListener('message', ({ data }) => {
    if (data?.type === 'reload') window.location.reload();
  });

  serviceWorker
    ?.register('/sw.js', { updateViaCache: 'none' })
    .catch(err => console.error('Failed to register the service worker', err));

  checkForUpdate();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && Date.now() - lastCheck >= CHECK_INTERVAL_MS) checkForUpdate();
  });
}
