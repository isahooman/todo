const DB_NAME = 'pond-local';
const DB_VERSION = 1;

export const PROJECTS = 'projects';
export const META = 'meta';

export function localError(status, message) {
  const error = new Error(message);
  error.status = status;
  error.body = { error: message };
  return error;
}

function storageError(error) {
  if (error?.status) return error;
  if (error?.name === 'QuotaExceededError')
    return localError(507, 'Browser storage is full. Export and remove projects to free up space.');

  if (error?.name === 'VersionError')
    return localError(426, 'This data was saved by a newer version of Pond Todo. Update the app to open it.');

  return localError(500, `Browser storage failed: ${error?.message || error?.name || 'unknown error'}`);
}

function upgrade(db, oldVersion) {
  if (oldVersion < 1) {
    db.createObjectStore(PROJECTS, { keyPath: 'id' });
    db.createObjectStore(META);
  }
}

let dbPromise = null;
const openHooks = [];

export function onOpen(hook) {
  openHooks.push(hook);
}

export function openDb() {
  dbPromise ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = event => upgrade(request.result, event.oldVersion);
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
        window.dispatchEvent(new CustomEvent('pond:local-outdated'));
      };
      resolve(db);
    };
    request.onerror = () => reject(storageError(request.error));
  })
    .then(async db => {
      for (const hook of openHooks) await hook(db);
      return db;
    })
    .catch(error => {
      dbPromise = null;
      throw storageError(error);
    });
  return dbPromise;
}

const settle = request =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

export const getRecord = (tx, store, key) => settle(tx.objectStore(store).get(key));
export const getAllRecords = (tx, store) => settle(tx.objectStore(store).getAll());
export const putRecord = (tx, store, value, key) => settle(tx.objectStore(store).put(value, key));
export const deleteRecord = (tx, store, key) => settle(tx.objectStore(store).delete(key));

export async function transact(stores, mode, fn, { db: givenDb } = {}) {
  const db = givenDb ?? (await openDb());
  const tx = db.transaction(stores, mode);
  const done = new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new DOMException('Transaction aborted', 'AbortError'));
  });

  let result;
  try {
    result = await fn(tx);
  } catch (error) {
    try {
      tx.abort();
    } catch {}
    await done.catch(() => undefined);
    throw storageError(error);
  }

  await done.catch(error => {
    throw storageError(error);
  });
  return result;
}
