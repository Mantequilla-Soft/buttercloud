// Files shared into the installed app (see public/sw.js) wait in IndexedDB
// until the user uploads or discards them from the Files page. Each belongs to the
// account that was signed in when it was shared, so another account on the same
// device never sees it. The DB/store names must match the service worker.

const DB_NAME = 'buttercloud-share';
const DB_VERSION = 2;
const STORE = 'pending'; // { file, owner }
const META = 'meta';     // 'owner' → id of the account signed in on this device

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const names = req.result.objectStoreNames;
      if (!names.contains(STORE)) req.result.createObjectStore(STORE, { autoIncrement: true });
      if (!names.contains(META)) req.result.createObjectStore(META);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// Runs `work(tx)` in one transaction and resolves with what it returned once the
// transaction has committed.
async function withTransaction(stores, work) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(stores, 'readwrite');
      const result = work(tx);
      tx.oncomplete = () => resolve(result);
      tx.onabort = tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

// Tells the service worker whose files to save shares as; null when signed out.
export async function setShareOwner(userId) {
  if (typeof indexedDB === 'undefined') return;
  try {
    await withTransaction([META], tx => {
      if (userId) tx.objectStore(META).put(userId, 'owner');
      else tx.objectStore(META).delete('owner');
    });
  } catch {
    // Storage unavailable (private browsing): sharing doesn't work there either.
  }
}

// This account's waiting files as [{ key, file }]. Files shared while nobody was
// signed in have no owner; the first account to open the page takes them.
export async function getSharedFiles(userId) {
  if (typeof indexedDB === 'undefined' || !userId) return [];
  try {
    return await withTransaction([STORE], tx => {
      const found = [];
      tx.objectStore(STORE).openCursor().onsuccess = e => {
        const cursor = e.target.result;
        if (!cursor) return;
        // Records from before owners were stored are bare Files.
        const { file, owner } = cursor.value instanceof File ? { file: cursor.value, owner: null } : cursor.value;
        if (owner === null) cursor.update({ file, owner: userId });
        if (owner === null || owner === userId) found.push({ key: cursor.primaryKey, file });
        cursor.continue();
      };
      return found;
    });
  } catch {
    return [];
  }
}

export async function removeSharedFiles(keys) {
  if (typeof indexedDB === 'undefined') return;
  await withTransaction([STORE], tx => {
    for (const key of keys) tx.objectStore(STORE).delete(key);
  });
}

export function registerServiceWorker() {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}
