import { content } from './generated-content';

const DB = 'daybreak-factory-v2';
const STORE = 'saves';
const params = new URLSearchParams(location.search);
export const reviewScene = params.get('review') ?? undefined;
const SAVE_KEY = reviewScene ? `review:${reviewScene}` : `campaign:${content.saveIdentity}`;

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => { request.result.createObjectStore(STORE); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function resumeSave(): Promise<ArrayBuffer | undefined> {
  if (reviewScene) {
    const file = new URL(`${import.meta.env.BASE_URL}review/${reviewScene}.dawn`, document.baseURI);
    try {
      const response = await fetch(file);
      if (response.ok) return await response.arrayBuffer();
    } catch { /* fall through to clean new game if review fixture absent */ }
    return undefined;
  }
  try {
    const db = await open();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly');
      const req = tx.objectStore(STORE).get(SAVE_KEY);
      req.onsuccess = () => resolve(req.result instanceof ArrayBuffer ? req.result : undefined);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return undefined;
  }
}

export async function persistSave(buffer: ArrayBuffer): Promise<void> {
  if (reviewScene) return;
  const db = await open();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(buffer, SAVE_KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export function downloadSave(buffer: ArrayBuffer) {
  const blob = new Blob([buffer], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `daybreak2-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.dawn`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
