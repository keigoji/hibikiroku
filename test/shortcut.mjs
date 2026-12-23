// ショートカットからの写真: node test/shortcut.mjs <big.jpg と small.jpg のあるフォルダ>
import { createRequire } from 'node:module'; import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import assert from 'node:assert';
import { makeGas } from './gas-mock.mjs';
const { chromium, devices } = createRequire('/')('playwright'), root = path.resolve(import.meta.dirname, '..'), out = process.argv[2];
const mt = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' };
const srv = http.createServer((q, r) => { const f = path.join(root, q.url === '/' ? 'index.html' : q.url.split('?')[0]); if (!fs.existsSync(f)) { r.writeHead(404); return r.end(); } r.writeHead(200, { 'content-type': mt[path.extname(f)] || 'text/plain' }); r.end(fs.readFileSync(f)); }).listen(0);
const key = 'b'.repeat(64), gas = makeGas(key), b = await chromium.launch(), errs = [], ok = m => console.log('OK', m);
const tab = (p, n) => p.click(`nav button:text-is("${n}")`), synced = p => p.waitForFunction(() => /同期ずみ|できていません/.test(document.querySelector('#sync')?.textContent)).then(async () => assert.equal(await p.textContent('#sync'), '同期ずみ'));
async function device() {
  const c = await b.newContext({ ...devices['iPhone 14'], defaultBrowserType: undefined, timezoneId: 'Asia/Tokyo', locale: 'ja-JP', serviceWorkers: 'block', permissions: ['clipboard-read', 'clipboard-write'] });
  await c.route('https://script.google.com/**', r => r.fulfill({ headers: { 'access-control-allow-origin': '*' }, contentType: 'application/json', body: gas.post(r.request().postData()) }));
  const p = await c.newPage(); p.on('pageerror', e => errs.push(e.message)); p.on('dialog', d => d.accept()); await p.goto(`http://localhost:${srv.address().port}/`);
  await tab(p, '設定'); await p.fill('#url', 'https://script.google.com/macros/s/T/exec#' + key); await p.click('[data-act=connect]'); await p.waitForSelector('#sync'); await synced(p); return p;
}
const resync = async p => { await tab(p, '設定'); await p.click('[data-act=sync]'); await p.waitForTimeout(1500); await synced(p); };
const files = n => (Object.values(gas.byId).find(f => f.name === n)?.files || []).filter(f => !f.trashed);
const today = new Date(Date.now() + 9 * 36e5).toISOString().slice(0, 10), big = fs.readFileSync(out + '/big.jpg'), small = fs.readFileSync(out + '/small.jpg');
try {
  const p = await device(); await p.waitForFunction(() => /新しいコードです/.test(document.querySelector('#gver').textContent));
  await p.click('[data-act=copygas]'); await p.waitForTimeout(200); assert((await p.evaluate(() => navigator.clipboard.readText())).includes(`KEY = '${key}'`)); ok('貼り直し用コードは同じ合言葉のまま');
  await p.click('summary'); await p.click('[data-act=copyshort]'); await p.waitForTimeout(200); const token = new URL(await p.evaluate(() => navigator.clipboard.readText())).searchParams.get('add'); await p.screenshot({ path: out + '/short.png', fullPage: true });
  assert.notEqual(token, key); assert.match(gas.post(JSON.stringify({ key: token, action: 'pull' })), /合言葉/); assert.match(gas.add('x', { photo: 'AAAA' }), /URLが正しくありません/); assert.match(gas.add(token, { photo: 'AAAA' }), /写真として読めません/); assert.match(gas.add(token, {}), /写真が入っていません/); assert.match(gas.add(token, { photo: 'x', date: 'きのう' }), /日付は/); ok('専用の鍵では日記を読めない・誤りを知らせる');
  const lines = big.toString('base64').replace(/.{76}/g, '$&\r\n');
  assert.match(gas.add(token, { photo: lines }), /写真を送りました/); assert.match(gas.add(token, { photo: lines }), /もう入っています/); assert.match(gas.add(token, { photo: small.toString('base64'), date: '2025/3/5' }), /03\/05/);
  await resync(p); await tab(p, '日記'); assert.equal(await p.locator('#view [data-ph]').count(), 1); ok('日記がない日にも今日の写真が貼られる'); assert.equal(files('受け取り箱').length, 0);
  const o = files('写真と動画').find(f => f.name.startsWith('s-' + today.replaceAll('-', '')) && f.name.endsWith('-orig.jpg')); assert(o && Buffer.compare(Buffer.from(o.b), big) === 0); ok('元の画質もドライブに残る'); assert.match(gas.add(token, { photo: lines }), /もう入っています/);
  // 書いている途中に届いても消えない
  await p.click('#write'); await p.waitForSelector('#et'); await p.fill('#et', '今日の本文'); gas.add(token, { photo: fs.readFileSync(root + '/icons/512.png').toString('base64') }); await p.evaluate(() => dispatchEvent(new Event('online'))); await p.waitForTimeout(1500); assert.equal(files('受け取り箱').length, 1); await p.click('#done'); await p.waitForTimeout(2500);
  await tab(p, '日記'); assert.match(await p.textContent('#view'), /今日の本文/); assert.equal(await p.locator('#view [data-ph]').count(), 2); assert.equal(await p.locator('#view .ent').count(), 1); ok('書いている途中でも本文と写真が両方残る');
  // 2台同時
  const q = await device(); gas.add(token, { photo: fs.readFileSync(root + '/icons/192.png').toString('base64') }); await Promise.all([resync(p), resync(q)]); await resync(p); await resync(q);
  for (const d of [p, q]) { await tab(d, '日記'); assert.equal(await d.locator('#view [data-ph]').count(), 3); assert.equal(await d.locator('#view .ent').count(), 1); } ok('2台で同時に開いても重複しない');
  assert.deepEqual(errs, []); ok('画面エラーなし');
} catch (e) { console.error('NG', e, errs); process.exitCode = 1; } finally { await b.close(); srv.close(); }
