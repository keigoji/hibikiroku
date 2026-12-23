// 使い方: node test/e2e.mjs <取り込みZIPのあるフォルダ> <画面写真の保存先>
import { createRequire } from 'node:module'; import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import assert from 'node:assert';
import { makeGas } from './gas-mock.mjs';
const { chromium, devices } = createRequire('/')('playwright');
const root = path.resolve(import.meta.dirname, '..'), [data, shots] = process.argv.slice(2);
const mt = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const srv = http.createServer((q, r) => { let p = decodeURIComponent(q.url.split('?')[0]); if (p === '/') p = '/index.html'; const f = path.join(root, p); if (!fs.existsSync(f)) { r.writeHead(404); return r.end(); } r.writeHead(200, { 'content-type': mt[path.extname(f)] || 'text/plain' }); r.end(fs.readFileSync(f)); }).listen(0);
const base = `http://localhost:${srv.address().port}/`, b = await chromium.launch(), KEYURL = 'https://script.google.com/macros/s/TEST/exec';
let gas; const errs = [], ok = m => console.log('OK', m);
async function device() {
  const c = await b.newContext({ ...devices['iPhone 14'], defaultBrowserType: undefined, timezoneId: 'Asia/Tokyo', locale: 'ja-JP', geolocation: { latitude: 33.56, longitude: 131.73 }, permissions: ['geolocation', 'clipboard-read', 'clipboard-write'] });
  await c.route('https://script.google.com/**', async r => { if (!gas) { const t = await copied; gas = makeGas(t); } await r.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, contentType: 'application/json', body: gas.post(r.request().postData()) }); });
  await c.route('https://api.open-meteo.com/**', r => r.fulfill({ headers: { 'access-control-allow-origin': '*' }, json: { hourly: { temperature_2m: Array(24).fill(8.4), weather_code: Array(24).fill(2) } } }));
  const p = await c.newPage(); await p.clock.setFixedTime(new Date('2026-12-22T20:15:00+09:00')); p.on('pageerror', e => errs.push(e.message)); p.on('dialog', d => d.accept()); await p.goto(base); return p;
}
let setKey; const copied = new Promise(r => setKey = r);
const tab = (p, n) => p.click(`nav button:text-is("${n}")`);
const synced = p => p.waitForFunction(() => /同期ずみ|できていません/.test(document.querySelector('#sync')?.textContent), null, { timeout: 240000 }).then(() => p.textContent('#sync'));
try {
  const p = await device(), zips = fs.readdirSync(data).filter(f => /^nikki_.*zip$/.test(f)).map(f => path.join(data, f));
  await tab(p, '設定'); let t = Date.now();
  await p.setInputFiles('#imp', zips); await p.waitForFunction(() => /取り込みました/.test(document.querySelector('#imps')?.textContent), null, { timeout: 240000 });
  const msg = await p.textContent('#imps'); console.log(msg, Date.now() - t, 'ms'); assert.match(msg, /日記 3459件、写真 14125枚/); ok('全件取り込み');
  await tab(p, '日記'); assert.equal(await p.textContent('.yr.last b'), '2025'); assert.equal(await p.locator('.yr').count(), 10); await p.waitForTimeout(600); await p.screenshot({ path: shots + '/day.png' }); await p.click('[data-jump="2025"]'); await p.waitForFunction(() => Math.abs(document.querySelector('#y2025').getBoundingClientRect().top) < 40); await p.waitForTimeout(500); await p.screenshot({ path: shots + '/jump.png' }); ok('1年前の今日と10年分');
  await p.reload(); await p.waitForSelector('.yr.last'); ok('開き直しても残る');
  await tab(p, 'カレンダー'); await p.waitForTimeout(600); await p.screenshot({ path: shots + '/cal.png' });
  await tab(p, '検索'); await p.fill('#q', '餃子　ビール'); await p.waitForSelector('.hits li'); assert(await p.locator('mark').count() > 1); await p.screenshot({ path: shots + '/find.png' }); ok('検索 ' + await p.textContent('#hits .none'));
  await p.fill('#q', '<img src=x onerror=alert(1)>'); await p.waitForTimeout(300);
  // Google接続
  await tab(p, '設定'); await p.screenshot({ path: shots + '/set.png', fullPage: true }); await p.click('[data-act=copygas]'); await p.waitForTimeout(300);
  const code = await p.evaluate(() => navigator.clipboard.readText()); setKey(/const KEY = '([0-9a-f]{64})'/.exec(code)[1]);
  await p.fill('#url', KEYURL); t = Date.now(); await p.click('[data-act=connect]'); await p.waitForSelector('#sync'); assert.equal(await synced(p), '同期ずみ'); console.log('初回同期', Date.now() - t, 'ms 最大送信', (gas.biggest() / 1e6).toFixed(1), 'MB'); assert(gas.biggest() < 40e6); ok('初回同期');
  assert.match(gas.post(JSON.stringify({ key: 'x', action: 'pull' })), /合言葉/); assert.match(gas.post('{"action":"pull"}'), /合言葉/); ok('合言葉なしは拒否');
  // 予定と記入
  await tab(p, '日記'); await p.waitForSelector('.ev'); assert.match(await p.textContent('#view'), /一周忌.*去年の法要/s); assert.match(await p.textContent('#view'), /冬合宿/); ok('予定を表示');
  await tab(p, 'カレンダー'); await p.click('[data-day="2024-02-29"]').catch(() => {}); 
  await tab(p, '日記'); await tab(p, '日記'); 
  await p.click('[data-go="1"]'); await p.click('[data-go="-1"]');
  await p.click('#write'); await p.waitForSelector('#edit[open] [data-ev]'); const before = await p.inputValue('#et');
  await p.click('#here'); await p.waitForFunction(() => document.querySelector('#ep').value === '大分県 国東市'); assert.equal(await p.inputValue('#eo'), '8'); ok('場所と天気');
  await p.evaluate(() => { const t = document.querySelector('#et'); t.setSelectionRange(t.value.length, t.value.length); }); await p.click('#edit li:has-text("一周忌") [data-ev]'); assert.match(await p.inputValue('#et'), /\[13:30〜14:30\]一周忌/); assert((await p.inputValue('#et')).startsWith(before)); ok('予定を本文へ');
  const vid = shots + '/v.webm'; if (!fs.existsSync(vid)) { const s = await p.evaluate(async () => { const c = document.createElement('canvas'); c.width = 320; c.height = 240; const x = c.getContext('2d'), st = c.captureStream(20), r = new MediaRecorder(st, { mimeType: 'video/webm' }), ch = []; r.ondataavailable = e => ch.push(e.data); r.start(); for (let i = 0; i < 20; i++) { x.fillStyle = `hsl(${i * 15} 60% 50%)`; x.fillRect(0, 0, 320, 240); await new Promise(f => setTimeout(f, 50)); } r.stop(); await new Promise(f => r.onstop = f); const u = new Uint8Array(await new Blob(ch).arrayBuffer()); return btoa(String.fromCharCode(...u)); }); fs.writeFileSync(vid, Buffer.from(s, 'base64')); }
  const n0 = await p.locator('#em img').count(); await p.setInputFiles('#fi', [vid, root + '/icons/512.png']); await p.waitForFunction(n => document.querySelectorAll('#em img').length === n, n0 + 2, { timeout: 20000 }); assert.equal(await p.locator('#em i').count(), 1); ok('動画と写真');
  await p.fill('#ep', 'スタバ https://maps.app.goo.gl/abc123'); assert.equal(await p.inputValue('#ep'), 'スタバ'); assert.equal(await p.getAttribute('#ma', 'href'), 'https://maps.app.goo.gl/abc123'); ok('地図リンク');
  await p.screenshot({ path: shots + '/edit.png' }); await p.click('#done'); await p.waitForSelector('#edit', { state: 'hidden' }); assert.match(await p.textContent('#view'), /スタバ/);
  await tab(p, '設定'); await synced(p);
  // 2台目
  const c = await p.evaluate(async () => { const r = await new Promise(o => { const q = indexedDB.open('hibichou'); q.onsuccess = () => q.result.transaction('meta').objectStore('meta').get('conf').onsuccess = e => o(e.target.result.v); }); return r.url + '#' + r.key; });
  const q = await device(); await tab(q, '設定'); await q.fill('#url', c); await q.click('[data-act=connect]'); await q.waitForSelector('#sync'); assert.equal(await synced(q), '同期ずみ');
  assert.match(await q.textContent('main'), /日記 3,4\d\d件/); await tab(q, '日記'); assert.match(await q.textContent('#view'), /スタバ/); await q.locator('#view .yr').first().locator('[data-ph]:has(i)').click(); await q.waitForSelector('#show video'); await q.waitForFunction(() => document.querySelector('#show video').readyState > 0); await q.click('#show [data-c]'); ok('2台目に日記・昔の写真・動画が届く');
  assert.equal(await q.evaluate(() => new Promise(o => { indexedDB.open('hibichou').onsuccess = e => e.target.result.transaction('media').objectStore('media').count().onsuccess = x => o(x.target.result); })) >= 14126, true); ok('2台目の写真枚数');
  // 競合: 両方で同じ日記を書き換える
  const add = async (d, s) => { await tab(d, '日記'); await d.click('#write'); await d.waitForSelector('#et'); await d.fill('#et', s); };
  await p.context().setOffline(true); await add(p, 'Aの内容'); await p.click('#done'); await add(q, 'Bの内容'); await q.click('#done'); await tab(q, '設定'); await synced(q); await q.waitForTimeout(500);
  await p.context().setOffline(false); await p.evaluate(() => dispatchEvent(new Event('online'))); await p.waitForTimeout(2500); await tab(p, '日記'); const x = await p.textContent('#view'); assert(x.includes('Aの内容') && x.includes('Bの内容')); ok('同時編集でも両方残る');
  // 削除・年の移動
  await p.locator('.ent:has-text("Bの内容") button[data-edit]').click(); await p.click('#rm'); await p.waitForSelector('#edit', { state: 'hidden' }); const t0 = Date.now(); await p.waitForFunction(() => !document.querySelector('#view').textContent.includes('Bの内容'), null, { timeout: 3000 }); console.log('削除の反映', Date.now() - t0, 'ms');
  await p.waitForTimeout(2000); assert(!(await p.textContent('#view')).includes('Bの内容')); await p.reload(); await p.waitForSelector('.yr'); await p.waitForTimeout(1000); assert(!(await p.textContent('#view')).includes('Bの内容')); ok('削除（開き直しても戻らない）');
  await add(p, '移動する日記'); await p.fill('#ed', '2025-12-22'); await p.click('#done'); await p.waitForSelector('#edit', { state: 'hidden' }); await p.waitForTimeout(2000); assert.match(await p.textContent('.yr:first-child, .yr >> nth=0'), /移動する日記/);
  const drive = Object.values(gas.byId).find(f => f.name === '日記').files.filter(f => JSON.parse(f.b).entries.some(e => e.text === '移動する日記' && !e.deleted)).map(f => f.name); assert.deepEqual(drive, ['2025.json']); ok('年をまたぐ日付変更');
  // 書き出し→再取り込み
  await tab(p, '設定'); await p.selectOption('#exy', '2017'); await p.click('[data-act=export]'); const [dl] = await Promise.all([p.waitForEvent('download'), p.evaluate(async () => { while (!document.querySelector('#exs a')) await new Promise(r => setTimeout(r, 100)); Object.defineProperty(navigator, 'canShare', { value: null }); document.querySelector('#exs a').click(); })]); const ex = shots + '/ex.zip'; await dl.saveAs(ex);
  const r = await device(); await tab(r, '設定'); await r.setInputFiles('#imp', ex); await r.waitForFunction(() => /取り込みました/.test(document.querySelector('#imps')?.textContent)); assert.match(await r.textContent('#imps'), /日記 176件、写真 132枚/); ok('書き出しから復元');
  await r.waitForFunction(() => navigator.serviceWorker.controller); await r.context().setOffline(true); await r.reload(); await r.waitForSelector('.yr'); ok('電波なしで起動');
  assert.deepEqual(errs, []); ok('画面エラーなし');
} catch (e) { console.error('NG', e, errs); process.exitCode = 1; } finally { await b.close(); srv.close(); }
