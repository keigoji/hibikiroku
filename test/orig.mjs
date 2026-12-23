// 元の画質の保存を確かめる短い試験: node test/orig.mjs <big.jpg（4032px）と small.jpg（200px）を置いたフォルダ>
import { createRequire } from 'node:module'; import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import assert from 'node:assert';
import { makeGas } from './gas-mock.mjs'; import { ZipWriter } from '../zip.js';
const { chromium, devices } = createRequire('/')('playwright'), root = path.resolve(import.meta.dirname, '..'), out = process.argv[2];
const mt = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' };
const srv = http.createServer((q, r) => { const f = path.join(root, q.url === '/' ? 'index.html' : q.url.split('?')[0]); if (!fs.existsSync(f)) { r.writeHead(404); return r.end(); } r.writeHead(200, { 'content-type': mt[path.extname(f)] || 'text/plain' }); r.end(fs.readFileSync(f)); }).listen(0);
const key = 'a'.repeat(64), gas = makeGas(key), b = await chromium.launch(), errs = [], ok = m => console.log('OK', m);
async function device(connect = true) {
  const c = await b.newContext({ ...devices['iPhone 14'], defaultBrowserType: undefined, timezoneId: 'Asia/Tokyo', locale: 'ja-JP', serviceWorkers: 'block' });
  await c.route('https://script.google.com/**', r => r.fulfill({ headers: { 'access-control-allow-origin': '*' }, contentType: 'application/json', body: gas.post(r.request().postData()) }));
  await c.route('https://api.open-meteo.com/**', r => r.abort());
  const p = await c.newPage(); p.on('pageerror', e => errs.push(e.message)); p.on('dialog', d => d.accept()); await p.goto(`http://localhost:${srv.address().port}/`);
  if (connect) await link(p); return p;
}
const tab = (p, n) => p.click(`nav button:text-is("${n}")`);
const synced = p => p.waitForFunction(() => /同期ずみ|できていません/.test(document.querySelector('#sync')?.textContent)).then(async () => assert.equal(await p.textContent('#sync'), '同期ずみ'));
async function link(p) { await tab(p, '設定'); await p.fill('#url', 'https://script.google.com/macros/s/T/exec#' + key); await p.click('[data-act=connect]'); await p.waitForSelector('#sync'); await synced(p); }
const box = p => p.evaluate(() => new Promise(o => { indexedDB.open('hibichou').onsuccess = e => e.target.result.transaction('outbox').objectStore('outbox').getAllKeys().onsuccess = x => o(x.target.result); }));
const drive = () => (Object.values(gas.byId).find(f => f.name === '写真と動画')?.files || []).filter(f => !f.trashed);
async function write(p, text, file) { await tab(p, '日記'); await p.click('#write'); await p.waitForSelector('#et'); await p.fill('#et', text); const n = await p.locator('#em img').count(); await p.setInputFiles('#fi', file); await p.waitForFunction(k => document.querySelectorAll('#em img').length === k, n + 1); await p.click('#done'); await p.waitForSelector('#edit', { state: 'hidden' }); }
try {
  const big = out + '/big.jpg', bytes = fs.readFileSync(big);
  // 未接続で書き、あとから接続
  const p = await device(false); await write(p, '大きい写真', big); assert((await box(p)).some(k => k.startsWith('orig-'))); await p.locator('[data-ph]').first().click();
  await p.click('[data-o]'); await p.waitForSelector('#show img[data-orig]'); assert.equal(await p.evaluate(() => document.querySelector('#show img').decode().then(() => document.querySelector('#show img').naturalWidth)), 4032); ok('送信前でも元の写真を見られる'); await p.click('[data-c]');
  await link(p); assert.deepEqual(await box(p), []); const o = drive().find(f => f.name.endsWith('-orig.jpg')); assert(o && Buffer.compare(o.b, bytes) === 0); ok('ドライブの写真が元と1バイトも違わない'); assert(drive().some(f => /^m-[\w-]{36}\.jpg$/.test(f.name))); ok('端末の控えは送信後に消える');
  // 2台目
  const q = await device(); await tab(q, '日記'); await q.locator('[data-ph] img:not([hidden])').first().waitFor(); await q.locator('[data-ph]').first().click(); await q.waitForSelector('#show img'); assert.equal(await q.evaluate(() => document.querySelector('#show img').decode().then(() => document.querySelector('#show img').naturalWidth)), 1600); await q.screenshot({ path: out + '/og.png' });
  await q.click('[data-o]'); await q.waitForSelector('#show img[data-orig]'); assert.equal(await q.evaluate(() => document.querySelector('#show img').decode().then(() => document.querySelector('#show img').naturalWidth)), 4032); assert.match(await q.textContent('[data-o]'), /保存・共有/); await q.click('[data-c]'); ok('別の端末でも元の画質で開ける');
  // 設定オフ
  await tab(q, '設定'); await q.locator('#korig').uncheck(); await q.screenshot({ path: out + '/oset.png', fullPage: true }); const n = drive().length; await write(q, '縮小だけ', root + '/icons/512.png'); await tab(q, '設定'); await synced(q); await q.waitForTimeout(500); assert.equal(drive().length, n + 1); await q.reload(); await tab(q, '設定'); assert.equal(await q.isChecked('#korig'), false); ok('オフなら縮小版だけ・設定を覚える');
  // 削除で両方消える
  await p.reload(); await p.waitForTimeout(800); await tab(p, '日記'); await p.locator('button[data-edit]').first().click(); await p.click('#em [data-rm="0"]'); await p.waitForTimeout(300); await p.click('#done'); await p.waitForTimeout(1200); assert(!drive().some(f => f.name.endsWith('-orig.jpg'))); ok('外すとドライブの元写真もごみ箱へ');
  // 昔の小さな写真の補正
  const z = new ZipWriter(), old = y => `imp-${y}1223-1`; z.add('entries.json', JSON.stringify({ format: 'hibichou', entries: ['2025'].map(y => ({ id: old(y), date: y + '-12-23', time: '09:00', text: '昔の写真', media: [{ id: old(y) + '-p01', type: 'image', mime: 'image/jpeg', w: 200, h: 200, pack: y }] })) })); z.add('media/' + old('2025') + '-p01.jpg', fs.readFileSync(out + '/small.jpg')); fs.writeFileSync(out + '/nikki_t.zip', Buffer.from(await z.blob().arrayBuffer()));
  const s = await device(false); await tab(s, '設定'); await s.setInputFiles('#imp', out + '/nikki_t.zip'); await s.waitForFunction(() => /写真 1枚を取り込みました/.test(document.querySelector('#imps')?.textContent)); await tab(s, '日記'); await s.locator('[data-ph]').first().click(); const t0 = Date.now(); await s.waitForSelector('#show img[data-sharp="1"]'); console.log('補正', Date.now() - t0, 'ms');
  const stat = () => s.evaluate(async () => { const i = document.querySelector('#show img'); await i.decode(); const c = document.createElement('canvas'); c.width = c.height = 50; const x = c.getContext('2d'); x.drawImage(i, 0, 0, 50, 50); const d = x.getImageData(0, 0, 50, 50).data; return [i.naturalWidth, d.reduce((a, b) => a + b) / d.length]; });
  const [w1, m1] = await stat(); await s.screenshot({ path: out + '/sharp.png' }); await s.click('[data-s]'); const [w0, m0] = await stat(); assert.equal(w1, 800); assert.equal(w0, 200); assert(Math.abs(m1 - m0) < 1.5, `${m1} ${m0}`); await s.click('[data-s]'); assert.equal((await stat())[0], 800); ok('昔の写真の補正と切り替え');
  assert.deepEqual(errs, []); ok('画面エラーなし');
} catch (e) { console.error('NG', e, errs); process.exitCode = 1; } finally { await b.close(); srv.close(); }
