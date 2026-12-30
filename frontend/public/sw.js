// Butter Cloud service worker.
//
// Deliberately does NOT cache the app: the server serves index.html with
// no-cache so every deploy is picked up immediately, and an offline cache here
// would undo that. Its only jobs are making the app installable and receiving
// files shared to it from other apps (Web Share Target, Android).

// Must match src/utils/sharedFiles.js, which reads what this writes.
const DB_NAME = 'buttercloud-share';
const DB_VERSION = 2;
const STORE = 'pending'; // { file, owner }
const META = 'meta';     // 'owner' → id of the account signed in on this device

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method === 'POST' && url.origin === self.location.origin && url.pathname === '/share-target') {
    event.respondWith(receiveShare(event.request));
  }
  // Everything else goes straight to the network as if there were no worker.
});

async function receiveShare(request) {
  try {
    // Read first: whoever is signed in now is who shared, even if that changes
    // while a large form is still being parsed.
    const owner = await readOwner();
    const form = await request.formData();
    const files = form.getAll('files').filter(f => f instanceof File && f.size >= 0);
    if (files.length) await savePending(files, owner);
    return Response.redirect('/files?shared=1', 303);
  } catch {
    // Device storage full, unreadable form…: the Files page tells the user.
    return Response.redirect('/files?shared=failed', 303);
  }
}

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

async function readOwner() {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const req = db.transaction(META, 'readonly').objectStore(META).get('owner');
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

async function savePending(files, owner) {
  const db = await openDb();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      for (const file of files) tx.objectStore(STORE).add({ file, owner });
      tx.oncomplete = resolve;
      // A full disk aborts the transaction without an error event on it.
      tx.onabort = tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}
