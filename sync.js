// Google（Apps Script 経由）との同期
import * as db from './db.js';
import { readZip } from './zip.js';

let conf = null, running = null, again = false;
export async function loadConf() { return conf = await db.meta('conf', null); }
export const connected = () => !!conf;
export const getConf = () => conf;
export async function setConf(c) { conf = c; await db.setMeta('conf', c); if (!c) await db.setMeta('rev', 0); }

export async function call(action, params = {}, c = conf) {
  if (!c) throw new Error('Googleとつながっていません');
  // text/plain にすると事前確認(CORS preflight)が不要になる
  const r = await fetch(c.url, { method: 'POST', body: JSON.stringify({ key: c.key, action, ...params }), redirect: 'follow' });
  if (!r.ok) throw new Error('Googleに接続できません（' + r.status + '）');
  let j; try { j = await r.json(); } catch { throw new Error('Googleからの返事が読めません。公開範囲が「全員」か確かめてください'); }
  if (!j.ok) throw new Error(j.error);
  return j.data;
}
export function toB64(buf) {
  return new Promise((ok, ng) => { const f = new FileReader(); f.onload = () => ok(f.result.slice(f.result.indexOf(',') + 1)); f.onerror = () => ng(f.error); f.readAsDataURL(new Blob([buf])); });
}
export function fromB64(s) { const b = atob(s), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u.buffer; }
export const extOf = mime => ({ 'image/jpeg': 'jpg', 'image/png': 'png', 'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm', 'image/heic': 'heic', 'image/heif': 'heif', 'image/webp': 'webp', 'image/gif': 'gif' }[mime] || 'bin');
const fileName = m => m.id + '.' + extOf(m.mime);
export const origName = m => m.id + '-orig.' + extOf(m.orig.mime);
export async function fetchOrig(m) { // 元の画質。大きいので端末には残さない
  const w = await db.get('outbox', 'orig-' + m.id); if (w) return { buf: w.buf };
  const d = await call('getMedia', { name: origName(m) }); return d && { buf: fromB64(d.b64) };
}

// 取り込みZIPの写真だけを端末に入れる
export async function importMedia(zip, entries, onStep) {
  const have = new Set(await db.keys('media')); let batch = [], n = 0;
  for (const e of entries) for (const m of e.media) {
    if (have.has(m.id)) continue;
    const buf = await zip.read('media/' + fileName(m)); if (!buf) continue;
    batch.push({ id: m.id, mime: m.mime, buf, up: 1 }); n++;
    if (batch.length >= 60) { await db.put('media', batch); batch = []; onStep?.(n); }
  }
  if (batch.length) await db.put('media', batch);
  return n;
}
const pending = new Map();
export function fetchMedia(m) { // 端末にない写真・動画をGoogleから取る
  if (!conf || m.pack) return Promise.resolve(null);
  if (!pending.has(m.id)) pending.set(m.id, (async () => {
    const d = await call('getMedia', { name: fileName(m) }); if (!d) return null;
    const rec = { id: m.id, mime: m.mime, buf: fromB64(d.b64), up: 1 }; await db.put('media', rec); return rec;
  })().catch(() => null).finally(() => pending.delete(m.id)));
  return pending.get(m.id);
}

export async function shortcutUrl() { // 写真を入れることだけができる鍵つきのURL
  const enc = s => new TextEncoder().encode(s), k = await crypto.subtle.importKey('raw', enc(conf.key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return conf.url + '?add=' + [...new Uint8Array(await crypto.subtle.sign('HMAC', k, enc('shortcut')))].map(b => b.toString(16).padStart(2, '0')).join('');
}
// hooks: { entries: Map, status(text, isError), changed(), inbox(), news() }
export function sync(hooks) {
  if (!conf || !navigator.onLine) return Promise.resolve();
  if (running) { again = true; return running; }
  return running = (async () => {
    try { do { again = false; await run(hooks); } while (again); hooks.status('同期ずみ'); await db.setMeta('lastSync', Date.now()); }
    catch (e) { console.error(e); hooks.status('同期できていません：' + e.message, true); }
    finally { running = null; }
  })();
}
async function run({ entries, status, changed, inbox, news }) {
  // 1. 送る
  const dirty = [...entries.values()].filter(e => e.dirty).sort((a, b) => a.date < b.date ? -1 : 1);
  for (let i = 0; i < dirty.length; i += 400) {
    status(`日記を保存中 ${i}/${dirty.length}`);
    const part = dirty.slice(i, i + 400).map(e => ({ ...e })), stamp = new Map(part.map(e => [e.id, e.updated]));
    const res = await call('push', { entries: part.map(({ dirty, ...e }) => e) }), save = [];
    for (const r of res) { const e = entries.get(r.id); if (!e) continue; e.rev = r.rev; if (e.updated === stamp.get(r.id)) e.dirty = 0; save.push(e); }
    await db.put('entries', save);
  }
  // 2. 受け取る（すべて受け取ってから番号を進める）
  status('新しい日記を確認中');
  const since = await db.meta('rev', 0), first = await call('pull', { since }); let got = first.entries;
  for (const y of first.rest) got = got.concat((await call('pull', { since, year: y })).entries);
  const save = [];
  for (const e of got) { const mine = entries.get(e.id); if (mine && (mine.dirty || mine.rev >= e.rev)) continue; e.dirty = 0; entries.set(e.id, e); save.push(e); }
  if (save.length) { await db.put('entries', save); changed(); }
  await db.setMeta('rev', first.rev);
  if (await news()) changed();
  if (await inbox()) { again = true; changed(); }
  // 3. 写真・動画・取り込みファイル
  const box = await db.keys('outbox'); // 大きいので1件ずつ読む
  for (let i = 0; i < box.length; i++) {
    const o = await db.get('outbox', box[i]); if (!o) continue; status(`写真・動画を保存中 ${i + 1}/${box.length}`);
    if (o.kind === 'media') {
      const m = await db.get('media', o.id);
      if (m) { await call('putMedia', { name: fileName(m), mime: m.mime, b64: await toB64(m.buf) }); m.up = 1; await db.put('media', m); }
    } else if (o.kind === 'orig') await call('putMedia', { name: o.name, mime: o.mime, b64: await toB64(o.buf) });
    else if (o.kind === 'del') await call('delMedia', { name: o.name });
    else if (o.kind === 'archive') { await call('putArchive', { name: o.name, b64: await toB64(o.buf) }); await markArchive(o.name); }
    await db.del('outbox', o.id);
  }
  // 4. 別の端末で取り込んだ昔の写真
  const done = new Set(await db.meta('archives', []));
  for (const n of await call('listArchives')) {
    if (done.has(n)) continue;
    status(`昔の写真を受け取り中 ${n}`);
    const d = await call('getArchive', { name: n }); if (!d) continue;
    const z = await readZip(new Blob([fromB64(d.b64)])), j = JSON.parse(new TextDecoder().decode(await z.read('entries.json')));
    await importMedia(z, j.entries); await markArchive(n); changed();
  }
}
export async function markArchive(n) { const a = new Set(await db.meta('archives', [])); a.add(n); await db.setMeta('archives', [...a]); }
