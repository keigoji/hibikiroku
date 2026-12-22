// 端末内データベース（IndexedDB）
let dbp;
const STORES = { entries: 'id', media: 'id', outbox: 'id', cal: 'date', meta: 'k' };
export function open() {
  return dbp ||= new Promise((ok, ng) => {
    const r = indexedDB.open('hibichou', 1);
    r.onupgradeneeded = () => { for (const [n, k] of Object.entries(STORES)) r.result.createObjectStore(n, { keyPath: k }); };
    r.onsuccess = () => ok(r.result);
    r.onerror = () => ng(r.error);
  });
}
const wrap = r => new Promise((ok, ng) => { r.onsuccess = () => ok(r.result); r.onerror = () => ng(r.error); });
export const get = async (s, id) => wrap((await open()).transaction(s).objectStore(s).get(id));
export const all = async s => wrap((await open()).transaction(s).objectStore(s).getAll());
export const keys = async s => wrap((await open()).transaction(s).objectStore(s).getAllKeys());
export async function put(s, items) {
  const tx = (await open()).transaction(s, 'readwrite');
  for (const x of [].concat(items)) tx.objectStore(s).put(x);
  return new Promise((ok, ng) => { tx.oncomplete = () => ok(); tx.onerror = tx.onabort = () => ng(tx.error || new Error('保存できませんでした')); });
}
export async function del(s, id) {
  const tx = (await open()).transaction(s, 'readwrite');
  tx.objectStore(s).delete(id);
  return new Promise((ok, ng) => { tx.oncomplete = () => ok(); tx.onerror = tx.onabort = () => ng(tx.error); });
}
export const meta = async (k, d) => (await get('meta', k))?.v ?? d;
export const setMeta = (k, v) => put('meta', { k, v });
