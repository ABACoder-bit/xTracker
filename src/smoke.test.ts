import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { useAppStore } from './store/appStore';

describe('scaffold smoke test', () => {
  afterEach(() => {
    useAppStore.setState({ appName: 'xTracker', status: 'ready' });
  });

  it('initializes and updates the zustand store', () => {
    expect(useAppStore.getState().appName).toBe('xTracker');
    expect(useAppStore.getState().status).toBe('ready');

    useAppStore.getState().setStatus('syncing');
    expect(useAppStore.getState().status).toBe('syncing');
  });

  it('reads and writes via fake-indexeddb', async () => {
    const dbName = 'xtracker-smoke-test';
    const storeName = 'kv';

    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(dbName, 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore(storeName);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });

    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).put('ok', 'health');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });

    const value = await new Promise<unknown>((resolve, reject) => {
      const tx = db.transaction(storeName, 'readonly');
      const getReq = tx.objectStore(storeName).get('health');
      getReq.onsuccess = () => resolve(getReq.result);
      getReq.onerror = () => reject(getReq.error);
    });

    expect(value).toBe('ok');

    db.close();
    await new Promise<void>((resolve, reject) => {
      const delReq = indexedDB.deleteDatabase(dbName);
      delReq.onsuccess = () => resolve();
      delReq.onerror = () => reject(delReq.error);
    });
  });
});
