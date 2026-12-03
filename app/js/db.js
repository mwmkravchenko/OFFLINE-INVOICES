/* Offline Invoices — IndexedDB storage (all data stays on the phone). */
(function (root) {
  'use strict';
  const DB_NAME = 'offline-invoices', VERSION = 1;
  const STORES = ['settings', 'clients', 'docs', 'items', 'history'];
  let dbp = null;

  function open() {
    if (dbp) return dbp;
    dbp = new Promise((res, rej) => {
      const r = indexedDB.open(DB_NAME, VERSION);
      r.onupgradeneeded = () => {
        const db = r.result;
        STORES.forEach((s) => { if (!db.objectStoreNames.contains(s)) db.createObjectStore(s, { keyPath: 'id' }); });
      };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    return dbp;
  }
  function tx(store, mode, fn) {
    return open().then((db) => new Promise((res, rej) => {
      const t = db.transaction(store, mode);
      const st = t.objectStore(store);
      let out;
      Promise.resolve(fn(st)).then((v) => { out = v; });
      t.oncomplete = () => res(out);
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error);
    }));
  }
  const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

  const DB = {
    all: (store) => open().then((db) => req(db.transaction(store).objectStore(store).getAll())),
    get: (store, id) => open().then((db) => req(db.transaction(store).objectStore(store).get(id))),
    put: (store, obj) => tx(store, 'readwrite', (st) => { st.put(obj); return obj; }),
    putMany: (store, arr) => tx(store, 'readwrite', (st) => { arr.forEach((o) => st.put(o)); return arr.length; }),
    del: (store, id) => tx(store, 'readwrite', (st) => { st.delete(id); }),
    clear: (store) => tx(store, 'readwrite', (st) => { st.clear(); }),
    STORES,
    uid: () => (root.crypto && crypto.randomUUID ? crypto.randomUUID() : 'id-' + Date.now().toString(36) + Math.random().toString(36).slice(2))
  };
  root.DB = DB;
})(window);
