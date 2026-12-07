// Web storage opened by the worker belongs to the extension origin.
const privateDatabase = new Promise((resolve, reject) => {
  const request = indexedDB.open('hsg-book-it', 1);
  request.onupgradeneeded = () => request.result.createObjectStore('private');
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

async function withPrivateStorage(mode, operation) {
  const db = await privateDatabase;
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('private', mode);
    transaction.onabort = () => reject(transaction.error || new Error('Private storage could not be updated.'));
    transaction.oncomplete = () => resolve(result);
    const result = operation(transaction.objectStore('private'));
  });
}

const privateStorage = {
  get(keys) {
    return withPrivateStorage('readonly', store => {
      const values = {};
      for (const key of [keys].flat()) {
        const request = store.get(key);
        request.onsuccess = () => { values[key] = request.result; };
      }
      return values;
    });
  },
  set(values) {
    return withPrivateStorage('readwrite', store => {
      for (const [key, value] of Object.entries(values)) store.put(value, key);
    });
  },
  remove(keys) {
    return withPrivateStorage('readwrite', store => {
      for (const key of [keys].flat()) store.delete(key);
    });
  },
};

async function migratePrivateStorage() {
  const keys = ['token', 'pairingVersion', 'pending', 'tracking'];
  const legacy = await chrome.storage.local.get(keys);
  const current = await privateStorage.get('token');
  if (legacy.token && !current.token) await privateStorage.set(legacy);
  if (Object.keys(legacy).length) await chrome.storage.local.remove(keys);
  await chrome.storage.local.set({ paired: Boolean(current.token || legacy.token) });
}
