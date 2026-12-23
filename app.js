import * as db from './db.js';
import { readZip, ZipWriter } from './zip.js';
import * as G from './sync.js';

const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const p2 = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
const today = () => ymd(new Date());
const parse = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return ymd(d); };
const WD = '日月火水木金土', wd = s => WD[parse(s).getDay()];
const WEATHER = ['', '☀️', '⛅', '☁️', '🌦️', '☔', '⛈️', '❄️', '🌫️'];
const E = new Map();              // すべての日記（端末内の控え）
let byDate = new Map(), byMD = new Map();
const S = { tab: 'day', date: today(), month: today().slice(0, 7), q: '', qy: '', status: '', err: false };
let auto = true, keepOrig = true, calIds = [], device = '';

/* ---------- 共通 ---------- */
let tt; function toast(s) { const t = $('#toast'); t.textContent = s; t.classList.add('on'); clearTimeout(tt); tt = setTimeout(() => t.classList.remove('on'), 3500); }
function index() {
  byDate = new Map(); byMD = new Map();
  for (const e of E.values()) {
    if (e.deleted) continue;
    (byDate.get(e.date) || byDate.set(e.date, []).get(e.date)).push(e);
    const k = e.date.slice(5); (byMD.get(k) || byMD.set(k, new Set()).get(k)).add(e.date.slice(0, 4));
  }
  for (const a of byDate.values()) a.sort((x, y) => (x.time || '') < (y.time || '') ? -1 : 1);
}
async function saveEntry(e) { e.updated = new Date().toISOString(); e.dev = device; e.dirty = 1; E.set(e.id, e); index(); await db.put('entries', e); }
const safeUrl = u => { try { const x = new URL(u); return /^https?:$/.test(x.protocol) ? x.href : ''; } catch { return ''; } };
const linkify = s => esc(s).replace(/https?:\/\/[^\s<>"'、。）」]+/g, u => `<a href="${u}" target="_blank" rel="noopener">${u}</a>`);
function mapLink(e) {
  if (e.mapUrl && safeUrl(e.mapUrl)) return safeUrl(e.mapUrl);
  const q = e.lat != null ? `${e.lat},${e.lng}` : e.place;
  return q ? 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(q) : '';
}
const syncNow = () => G.sync({ entries: E, status(t, err) { S.status = t; S.err = !!err; const x = $('#sync'); if (x) { x.textContent = t; x.classList.toggle('err', S.err); } }, changed() { index(); if (!$('#edit').open) render(); }, inbox, news: loadNews });

/* ---------- その日のニュース ---------- */
const news = new Map();
async function openNews() { for (const k of await db.keys('meta')) if (/^news-\d{4}$/.test(k)) for (const [d, a] of Object.entries(await db.meta(k, {}))) news.set(d, a); }
async function saveNews(days) {
  const by = {}; for (const [d, a] of Object.entries(days)) { if (!/^\d{4}-\d\d-\d\d$/.test(d) || !Array.isArray(a) || JSON.stringify(news.get(d)) === JSON.stringify(a)) continue; news.set(d, a); by[d.slice(0, 4)] = 1; }
  for (const y of Object.keys(by)) await db.setMeta('news-' + y, Object.fromEntries([...news].filter(([d]) => d.startsWith(y))));
  return Object.keys(by).length;
}
async function loadNews() {
  const last = await db.meta('newsLast'), t = today(); let r;
  try { r = await G.call('news', last ? { since: addDays(last, -2) } : {}); } catch (x) { if (/不明な操作/.test(x.message)) return 0; throw x; }
  const n = await saveNews(r.days); await db.setMeta('newsAt', r.at); if (r.at) await db.setMeta('newsLast', t); return n;
}
const newsHtml = d => news.has(d) ? `<div class="news"><h3>この日のニュース</h3>${news.get(d).map(x => `<details><summary><b>${esc(x.kind)}</b>${esc(x.title)}</summary><p>${esc(x.desc)} ${safeUrl(x.link) ? `<a href="${esc(safeUrl(x.link))}" target="_blank" rel="noopener">${esc(x.src)}の記事</a>` : esc(x.src)}</p></details>`).join('')}</div>` : '';

/* ---------- ショートカットから届いた写真 ---------- */
async function inbox() {
  let list, n = 0;
  try { list = await G.call('listInbox'); } catch (x) { if (/不明な操作/.test(x.message)) return 0; throw x; } // Google側が古いコードのとき
  for (const name of list) {
    if ($('#edit').open) break; // 書いている途中の日記を上書きしない
    const id = name.replace(/\.\w+$/, ''), d = id.slice(2, 10), date = `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}`;
    if (ymd(parse(date)) !== date) continue;
    let m = [...E.values()].flatMap(e => e.deleted ? [] : e.media).find(x => x.id === id);
    if (!m) {
      const got = await G.call('claimInbox', { name, dev: device }); if (!got) continue;
      const tmp = { media: [] };
      try { await addFile(tmp, new File([G.fromB64(got.b64)], name, { type: got.mime }), id); } catch (x) { console.error(name, x); continue; }
      if ($('#edit').open) { await db.del('outbox', id); break; }
      [m] = tmp.media; const a = byDate.get(date), auto = 'auto-' + d;
      const e = a ? structuredClone(a[a.length - 1]) : { id: E.has(auto) ? 'e-' + crypto.randomUUID() : auto, date, time: '', text: '', weather: '', mood: '', temp: null, place: '', media: [], created: new Date().toISOString() };
      e.media.push(m); await saveEntry(e); n++;
    }
    await G.call('doneInbox', { name, keep: !!m.orig });
  }
  if (n) toast(`写真 ${n}枚を日記に貼りました`);
  return n;
}

/* ---------- 写真・動画 ---------- */
let urls = new Map();
async function urlOf(m) {
  if (urls.has(m.id)) return urls.get(m.id);
  const r = await db.get('media', m.id) || await G.fetchMedia(m); if (!r) return null;
  const u = { full: URL.createObjectURL(new Blob([r.buf], { type: r.mime })) }; u.th = r.th ? URL.createObjectURL(new Blob([r.th], { type: 'image/jpeg' })) : (r.mime.startsWith('image/') ? u.full : '');
  if (urls.has(m.id)) { URL.revokeObjectURL(u.full); return urls.get(m.id); }
  urls.set(m.id, u); return u;
}
function freeUrls() { for (const u of urls.values()) { URL.revokeObjectURL(u.full); if (u.th && u.th !== u.full) URL.revokeObjectURL(u.th); } urls = new Map(); }
const thumbs = (e, del) => e.media.length ? `<div class="ph">${e.media.map((m, i) => `<div><button type="button" data-ph="${esc(e.id)}" data-i="${i}" aria-label="${m.type === 'video' ? '動画' : '写真'}を開く"><img data-m="${i}" data-e="${esc(e.id)}" alt="" hidden>${m.type === 'video' ? '<i>動画</i>' : ''}</button>${del ? `<button type="button" class="x" data-rm="${i}" aria-label="外す">×</button>` : ''}</div>`).join('')}</div>` : '';
function fillImgs(root, one) {
  for (const im of $$('img[data-m]', root)) {
    const m = (one || E.get(im.dataset.e))?.media[im.dataset.m]; if (!m) continue;
    urlOf(m).then(u => { if (u?.th && im.isConnected) { im.src = u.th; im.hidden = false; } });
  }
}
let origUrl = '';
const freeOrig = () => { if (origUrl) URL.revokeObjectURL(origUrl); origUrl = ''; };
const mb = n => n < 104858 ? Math.max(1, Math.round(n / 1024)) + 'KB' : (n / 1048576).toFixed(1) + 'MB';
async function showOrig(e, m, btn, img) {
  btn.disabled = true; btn.textContent = '読み込み中';
  try {
    const r = await G.fetchOrig(m); if (!r) throw new Error('まだ届いていません');
    if (!btn.isConnected) return;
    const f = new File([r.buf], `${e.date}_${m.id.slice(-6)}.${G.extOf(m.orig.mime)}`, { type: m.orig.mime });
    freeOrig(); origUrl = URL.createObjectURL(f); img.src = origUrl; img.dataset.orig = '1';
    btn.textContent = '元の写真を保存・共有';
    btn.onclick = () => { if (navigator.canShare?.({ files: [f] })) navigator.share({ files: [f] }).catch(() => {}); else { const a = document.createElement('a'); a.href = origUrl; a.download = f.name; a.click(); } };
  } catch (x) { btn.textContent = '元の画質で見る'; toast('元の写真を開けません：' + x.message); }
  btn.disabled = false;
}
// 昔の小さな写真を、見るときだけくっきり拡大する（保存してある写真は変えない）
let worker = null, jobs = new Map(), jobNo = 0;
function sharpen(img) {
  const W = img.naturalWidth, H = img.naturalHeight, px = k => { const c = document.createElement('canvas'); c.width = W * k; c.height = H * k; const x = c.getContext('2d', { willReadFrequently: true }); x.imageSmoothingQuality = 'high'; x.drawImage(img, 0, 0, c.width, c.height); return [c, x, x.getImageData(0, 0, c.width, c.height)]; };
  if (!worker) {
    worker = new Worker('enhance.js', { type: 'module' });
    worker.onmessage = ({ data }) => { const j = jobs.get(data.id); jobs.delete(data.id); if (j) data.error ? j[1](new Error(data.error)) : j[0](data.big); };
    worker.onerror = () => { for (const j of jobs.values()) j[1](new Error('補正できません')); jobs.clear(); worker = null; };
  }
  const small = px(1)[2].data, [c, x, b] = px(4), id = ++jobNo;
  return new Promise((ok, ng) => { jobs.set(id, [ok, ng]); worker.postMessage({ id, small, big: b.data, W, H }); }).then(big => { x.putImageData(new ImageData(big, W * 4, H * 4), 0, 0); return new Promise(ok => c.toBlob(ok, 'image/jpeg', .92)); });
}
async function showSharp(img, btn) {
  btn.disabled = true; btn.textContent = '補正しています';
  try {
    await img.decode(); const plain = img.src, b = await sharpen(img); if (!btn.isConnected) return;
    freeOrig(); const nice = origUrl = URL.createObjectURL(b); let on = true;
    const set = () => { img.src = on ? nice : plain; img.dataset.sharp = on ? '1' : ''; btn.textContent = on ? '補正前を見る' : '補正後を見る'; };
    btn.onclick = () => { on = !on; set(); }; set(); btn.disabled = false;
  } catch (x) { console.error(x); btn.hidden = true; }
}
async function openMedia(e, i) {
  freeOrig();
  const D = $('#show'), m = e.media[i], u = await urlOf(m);
  D.innerHTML = `<div class="top"><span>${esc(e.date.replaceAll('-', '/'))}　${i + 1} / ${e.media.length}</span><button class="ic" data-c aria-label="閉じる">×</button></div><div class="box"></div><div class="bot"><button class="ic" data-n="-1" aria-label="前へ" ${i ? '' : 'hidden'}>‹</button>${m.orig ? `<button class="og" data-o>元の画質で見る（${mb(m.orig.size)}）</button>` : m.type === 'image' && m.w * m.h <= 90000 ? '<button class="og" data-s></button>' : '<span></span>'}<button class="ic" data-n="1" aria-label="次へ" ${i < e.media.length - 1 ? '' : 'hidden'}>›</button></div>`;
  const box = $('.box', D);
  if (!u) box.textContent = 'この端末にありません。通信できるときに開いてください。';
  else { const x = document.createElement(m.type === 'video' ? 'video' : 'img'); x.src = u.full; if (m.type === 'video') { x.controls = true; x.playsInline = true; } box.append(x); }
  const sh = $('[data-s]', D); if (sh) { if (u) showSharp($('img', box), sh); else sh.hidden = true; }
  const og = $('[data-o]', D); if (og) { if (u) og.onclick = () => showOrig(e, m, og, $('img', box)); else og.hidden = true; }
  D.onclick = ev => { if (ev.target.closest('[data-c]') || ev.target === box) D.close(); const n = ev.target.closest('[data-n]'); if (n) openMedia(e, i + +n.dataset.n); };
  D.onclose = () => { freeOrig(); D.innerHTML = ''; };
  if (!D.open) D.showModal();
}
const canvasJpeg = (src, w, h, max, q) => new Promise((ok, ng) => {
  const k = Math.min(1, max / Math.max(w, h)), c = document.createElement('canvas'); c.width = Math.round(w * k); c.height = Math.round(h * k);
  c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
  c.toBlob(b => b ? b.arrayBuffer().then(buf => ok({ buf, w: c.width, h: c.height })) : ng(new Error('画像を変換できません')), 'image/jpeg', q);
});
const MAXV = 30 * 1024 * 1024;
async function addFile(e, f, given) { // given: ショートカットから届いた写真のID（元の写真はもうドライブにある）
  const id = given || 'm-' + crypto.randomUUID(), url = URL.createObjectURL(f); let rec;
  try {
    if (f.type.startsWith('video/')) {
      if (f.size > MAXV) throw new Error(`動画が大きすぎます（${Math.round(f.size / 1048576)}MB）。30MBまで、目安は20秒前後です`);
      const mime = f.type.split(';')[0], v = document.createElement('video'); v.muted = true; v.playsInline = true; v.preload = 'auto'; v.src = url;
      const th = await Promise.race([new Promise(ok => { v.onloadeddata = () => { v.currentTime = Math.min(.1, v.duration || 0); }; v.onseeked = () => canvasJpeg(v, v.videoWidth, v.videoHeight, 400, .8).then(ok, () => ok(null)); v.onerror = () => ok(null); v.load(); }), new Promise(ok => setTimeout(ok, 5000, null))]);
      rec = { id, mime, buf: await f.arrayBuffer(), th: th?.buf, up: 0 }; await db.put('media', rec); e.media.push({ id, type: 'video', mime });
    } else {
      const im = new Image(); im.src = url; await im.decode();
      const a = await canvasJpeg(im, im.naturalWidth, im.naturalHeight, 1600, .82), b = await canvasJpeg(im, im.naturalWidth, im.naturalHeight, 400, .8);
      const m = { id, type: 'image', mime: 'image/jpeg', w: a.w, h: a.h };
      if (keepOrig && f.size <= MAXV && f.type.startsWith('image/')) { // 元のファイルは送信が済むまで端末で預かり、その後はドライブだけに置く
        m.orig = { mime: f.type, size: f.size, w: im.naturalWidth, h: im.naturalHeight };
        if (!given) await db.put('outbox', { id: 'orig-' + id, kind: 'orig', name: G.origName(m), mime: f.type, buf: await f.arrayBuffer() });
      } else if (keepOrig) toast('この写真は大きすぎるため、縮小版だけを残します');
      await db.put('media', { id, mime: 'image/jpeg', buf: a.buf, th: b.buf, up: 0 }); e.media.push(m);
    }
    await db.put('outbox', { id, kind: 'media' });
  } finally { URL.revokeObjectURL(url); }
}

/* ---------- Googleカレンダー ---------- */
const calMem = new Map();
async function loadEvents(ranges, force) { // 端末の控えを先に使い、古ければ取り直す
  if (!G.connected()) return false;
  const now = Date.now(), need = [];
  for (const [a, b] of ranges) {
    let stale = force; for (let d = a; d <= b; d = addDays(d, 1)) {
      const c = calMem.get(d) || await db.get('cal', d); if (c) calMem.set(d, c);
      if (!c || now - c.at > (d < addDays(today(), -14) ? 30 * 864e5 : 6e5)) stale = true;
    }
    if (stale) need.push([a, b]);
  }
  if (!need.length || !navigator.onLine) return false;
  const r = await G.call('events', { ranges: need, ids: calIds }), rows = Object.entries(r).map(([date, ev]) => ({ date, ev, at: now }));
  rows.forEach(x => calMem.set(x.date, x)); await db.put('cal', rows); return true;
}
const eventsOn = d => calMem.get(d)?.ev || [];
const evTime = x => x.start ? x.start + (x.end && x.end !== x.start ? '〜' + x.end : '') : '終日';
const evList = (ev, btn) => ev.length ? `<ul class="ev">${ev.map((x, i) => `<li style="--c:${/^#[0-9a-f]{3,8}$/i.test(x.color) ? x.color : 'var(--main)'}"><time>${esc(evTime(x))}</time><span>${esc(x.title)}${x.place && !btn ? ` <a href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(x.place)}" target="_blank" rel="noopener">地図</a>` : ''}</span>${btn ? `<button type="button" class="pill" data-ev="${i}">本文へ</button>` : ''}</li>`).join('')}</ul>` : '';

/* ---------- 画面 ---------- */
function entryHtml(e) {
  const m = mapLink(e);
  return `<div class="ent">${e.conflict ? '<p class="err none">別の端末で書いた控えです。不要なら消してください。</p>' : ''}<div class="txt" data-edit="${esc(e.id)}">${linkify(e.text)}</div>${thumbs(e)}<div class="meta"><span>${esc([e.time, e.weather, e.mood, e.temp != null ? e.temp + '℃' : '', e.holiday].filter(Boolean).join(' '))}</span>${m ? `<a href="${esc(m)}" target="_blank" rel="noopener">${esc(e.place || '地図')}</a>` : ''}<button data-edit="${esc(e.id)}">直す</button></div></div>`;
}
function dayView() {
  const d = S.date, md = d.slice(5), y0 = +d.slice(0, 4), ty = +today().slice(0, 4), have = byMD.get(md) || new Set();
  const first = Math.min(y0, ...[...E.values()].length ? [minYear()] : [y0]), top = Math.max(y0, ...[...have].map(Number), md <= today().slice(5) ? ty : ty - 1);
  const ys = [y0]; for (let y = top; y >= first; y--) if (y !== y0) ys.push(y);
  const leap = md === '02-29', isLeap = y => new Date(y, 1, 29).getMonth() === 1;
  const rows = ys.filter(y => !leap || isLeap(y)).map(y => {
    const k = `${y}-${md}`, a = byDate.get(k) || [], n = y0 - y, ago = n === 0 ? wd(k) + '曜日' : n > 0 ? n + '年前' : -n + '年後';
    const seen = a.some(e => e.events?.length), ev = eventsOn(k).length || !seen ? eventsOn(k) : a.find(e => e.events?.length).events;
    return `<div class="yr ${n === 1 ? 'last' : ''}" id="y${y}"><div><b>${y}</b><span class="ago">${ago}${n ? '<br>' + wd(k) + '曜日' : ''}</span></div><div>${evList(ev)}${a.map(entryHtml).join('') || `<button class="pill" data-new="${k}">${n === 0 ? 'この日の日記を書く' : '記録なし・書き足す'}</button>`}${newsHtml(k)}</div></div>`;
  });
  const t = today();
  return `<header class="d"><button class="ic" data-go="-1" aria-label="前の日">‹</button><h1>${+md.slice(0, 2)}月${+md.slice(3)}日<small>${wd(d)}</small></h1><button class="ic" data-go="1" aria-label="次の日">›</button></header>${d !== t ? `<div class="mid"><button class="pill" data-today>今日へ戻る</button></div>` : ''}${E.size ? '' : '<p class="none">これまでの日記は「設定」から取り込めます。</p>'}${ys.length > 1 ? `<div class="jump">${ys.filter(y => y < y0 && byDate.has(`${y}-${md}`)).map(y => `<button class="pill ${y0 - y === 1 ? 'on' : ''}" data-jump="${y}">${y0 - y}年前</button>`).join('')}</div>` : ''}${rows.join('')}`;
}
function minYear() { let m = 9999; for (const k of byDate.keys()) m = Math.min(m, +k.slice(0, 4)); return m === 9999 ? +today().slice(0, 4) : m; }
const ranges = () => { const md = S.date.slice(5), r = []; for (let y = Math.max(+S.date.slice(0, 4), +today().slice(0, 4)); y >= minYear(); y--) { const k = `${y}-${md}`; if (ymd(parse(k)) === k) r.push([k, k]); } return r; };
function calView() {
  const [y, m] = S.month.split('-').map(Number), n = new Date(y, m, 0).getDate(), pad = new Date(y, m - 1, 1).getDay(); let h = '';
  for (const c of WD) h += `<span>${c}</span>`; h += '<span></span>'.repeat(pad);
  for (let i = 1; i <= n; i++) {
    const k = `${S.month}-${p2(i)}`, a = byDate.get(k) || [], e = a.find(x => x.media.length);
    h += `<button data-day="${k}" class="${a.length ? '' : 'no'} ${k === today() ? 'today' : ''}" aria-label="${i}日${a.length ? '、日記あり' : ''}">${i}${e ? `<img data-e="${esc(e.id)}" data-m="0" alt="" hidden>` : a.length ? '<em></em>' : ''}${eventsOn(k).length ? '<u></u>' : ''}</button>`;
  }
  return `<header class="d"><button class="ic" data-mo="-1" aria-label="前の月">‹</button><h1>${y}年${m}月</h1><button class="ic" data-mo="1" aria-label="次の月">›</button></header><div class="row" style="margin-bottom:12px"><input type="month" id="mon" aria-label="年月を選ぶ" value="${S.month}"><button class="pill" data-yr="-1">前年</button><button class="pill" data-yr="1">翌年</button></div><div class="cal">${h}</div><div class="key"><span><i></i>日記</span>${G.connected() ? '<span><i class="h"></i>予定</span>' : ''}</div>`;
}
const norm = s => s.normalize('NFKC').toLowerCase();
function findView() {
  const ys = [...new Set([...byDate.keys()].map(k => k.slice(0, 4)))].sort().reverse();
  return `<h2>日記を検索</h2><div class="row"><input type="search" id="q" placeholder="お店、人の名前、できごと" value="${esc(S.q)}" enterkeyhint="search" autocomplete="off"><select id="qy" style="width:auto" aria-label="年"><option value="">全部の年</option>${ys.map(y => `<option ${S.qy === y ? 'selected' : ''}>${y}</option>`).join('')}</select></div><div id="hits"></div>`;
}
let limit = 60;
function hits() {
  const words = norm(S.q).split(/\s+/).filter(Boolean), box = $('#hits'); if (!box) return;
  if (!words.length) { box.innerHTML = '<p class="none">空白で区切ると、すべての言葉を含む日記を探します。</p>'; return; }
  const r = [...E.values()].filter(e => !e.deleted && (!S.qy || e.date.startsWith(S.qy)) && (t => words.every(w => t.includes(w)))(norm([e.text, e.place, e.holiday, ...(e.events || []).map(x => x.title)].join('\n')))).sort((a, b) => a.date < b.date ? 1 : -1);
  const mark = s => { let o = ''; const cs = [...s]; let n = '', at = []; cs.forEach((c, i) => { for (const _ of norm(c)) at.push(i); n += norm(c); }); at = []; cs.forEach((c, i) => { for (let j = 0; j < norm(c).length; j++) at.push(i); }); const on = new Set(); for (const w of words) for (let p = n.indexOf(w); p >= 0; p = n.indexOf(w, p + w.length)) for (let j = p; j < p + w.length; j++) on.add(at[j]); cs.forEach((c, i) => { o += on.has(i) ? `<mark>${esc(c)}</mark>` : esc(c); }); return o.replaceAll('</mark><mark>', ''); };
  const snip = e => { const t = e.text.replace(/\s+/g, ' '), p = Math.max(0, norm(t).indexOf(words[0]) - 25); return (p ? '…' : '') + mark(t.slice(p, p + 95)) + (t.length > p + 95 ? '…' : ''); };
  box.innerHTML = `<p class="none">${r.length}件</p><ul class="hits">${r.slice(0, limit).map(e => `<li><button data-day="${e.date}"><b>${e.date.replaceAll('-', '/')}</b> <span class="none">${wd(e.date)} ${mark(e.place || '')}</span><p>${snip(e)}</p></button></li>`).join('')}</ul>${r.length > limit ? '<button class="btn" data-more>もっと見る</button>' : ''}`;
}
function setView() {
  const c = G.connected(), live = [...E.values()].filter(e => !e.deleted), ys = [...new Set(live.map(e => e.date.slice(0, 4)))].sort().reverse();
  return `<h2>記録</h2><section><p>日記 ${live.length.toLocaleString()}件、写真と動画 ${live.reduce((n, e) => n + e.media.length, 0).toLocaleString()}点</p><p id="use"></p></section>
<h2>これまでの日記を取り込む</h2><section><p>「nikki_all.zip」を選んでください（PDFは選べません）。同じものを二度取り込んでも重複しません。</p><button class="btn go" data-act="import">ファイルを選ぶ</button><input type="file" id="imp" accept=".zip,application/zip" multiple hidden><p id="imps" role="status"></p></section>
<h2>Google（保存とカレンダー）</h2><section>${c ? `<p id="sync" class="${S.err ? 'err' : ''}">${esc(S.status || '接続ずみ')}</p><button class="btn" data-act="sync">今すぐ同期</button><button class="btn" data-act="cals">表示するカレンダーを選ぶ</button><div id="cals"></div><button class="btn" data-act="copyconn">別の端末用の接続コードをコピー</button><p id="gver"></p><button class="btn" data-act="copygas">Google用の新しいコードをコピー</button><details><summary>iPhoneの写真を自動で貼る（試作）</summary><p>「ショートカット」アプリからその日の写真を送ると、次に日々帳を開いたときに日記へ貼られます。</p><button class="btn" data-act="copyshort">ショートカット用のURLをコピー</button></details><button class="btn bad" data-act="off">この端末の接続をやめる</button>` : `<p>自分のGoogleドライブに日記を保存し、Googleカレンダーの予定を表示します。今は<strong>この端末の中だけ</strong>に保存されています。</p>
<ol><li><button class="btn" data-act="copygas">専用コードをコピー</button></li><li><a href="https://script.google.com/home/projects/create" target="_blank" rel="noopener">Apps Script</a> を開き、最初からある文字を消して貼り付け、保存する</li><li>上の関数名で「setup」を選んで「実行」し、許可する</li><li>「デプロイ → 新しいデプロイ → ウェブアプリ」を選ぶ。実行するユーザーは「自分」、アクセスできるユーザーは「全員」</li><li>表示されたウェブアプリのURLを下に貼る</li></ol><p>「全員」でも、コードに入っている長い合言葉がないと読めません。</p><input id="url" placeholder="ウェブアプリのURL、または接続コード" autocapitalize="off" autocomplete="off"><button class="btn go" data-act="connect">つなぐ</button><p id="cerr" class="err" role="status"></p>`}</section>
<h2>書くとき</h2><section><label class="ck"><input type="checkbox" id="auto" ${auto ? 'checked' : ''}>今日の日記に、場所・天気・気温を自動で入れる</label><p>天気を調べるため、おおよその位置を Open-Meteo（天気サービス）に送ります。</p><label class="ck"><input type="checkbox" id="korig" ${keepOrig ? 'checked' : ''}>写真を元の画質でも残す</label><p>元の写真はGoogleドライブの「日々帳データ」→「写真と動画」に入ります。端末には軽い縮小版だけを置きます。元の写真には、撮影場所などの情報も残ります。</p>${c ? '' : '<p class="err">Googleとつなぐまでは、元の写真も端末に置かれます。</p>'}</section>
<h2>書き出し（控え）</h2><section><p>どのパソコンでも読める文章ファイル、写真、動画をZIPにまとめます。写真は縮小版です（元の画質はGoogleドライブにあります）。</p><div class="row"><select id="exy" aria-label="書き出す年">${ys.map(y => `<option>${y}</option>`).join('')}</select><button class="pill" data-act="export" ${ys.length ? '' : 'disabled'} style="white-space:nowrap">この年を書き出す</button></div><p id="exs" role="status"></p></section>`;
}
function render() {
  freeUrls();
  $$('nav button').forEach(b => b.dataset.tab === S.tab ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'));
  $('#write').hidden = S.tab === 'set' || S.tab === 'find';
  const v = $('#view'); v.innerHTML = { day: dayView, cal: calView, find: findView, set: setView }[S.tab](); fillImgs(v);
  if (S.tab === 'find') hits();
  const g = $('#gver'); if (g) (async () => {
    g.textContent = 'Google側のコードを確認中';
    try {
      const v = (await G.call('ping')).v || 1, at = await db.meta('newsAt', 0), old = v < 3; let t = old ? 'Google側のコードが古いため、貼り替えが必要です。' : 'Google側は新しいコードです。', bad = old;
      if (!old && !at) { t += 'ニュースはまだ集まっていません。'; } else if (!old) { t += `ニュースは ${new Date(at).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} に更新。`; if (Date.now() - at > 2 * 864e5) { t += '2日以上止まっています。'; bad = true; } }
      g.textContent = t; g.className = bad ? 'err' : '';
    } catch (x) { g.textContent = x.message; g.className = 'err'; }
  })();
  if (S.tab === 'set') navigator.storage?.estimate?.().then(async x => { const u = $('#use'), p = await navigator.storage.persisted?.(); if (u) u.textContent = `端末での使用量 ${Math.round(x.usage / 1048576)}MB${p ? '（消えにくい設定です）' : ''}`; });
}
function show(tab, o = {}) {
  Object.assign(S, { tab }, o); render(); scrollTo(0, 0);
  const at = S.tab + S.date + S.month, rs = tab === 'day' ? ranges() : tab === 'cal' ? [[S.month + '-01', ymd(new Date(+S.month.slice(0, 4), +S.month.slice(5), 0))]] : null;
  if (rs && G.connected()) {
    const before = JSON.stringify(rs.map(r => calMem.has(r[0])));
    const fresh = () => { if (S.tab + S.date + S.month === at && !$('#edit').open) { const y = scrollY; render(); scrollTo(0, y); } };
    loadEvents(rs).then(ch => { if (ch || before !== JSON.stringify(rs.map(r => calMem.has(r[0])))) fresh(); }).catch(e => { fresh(); toast('カレンダーを読めません：' + e.message); });
  }
}

/* ---------- 書く ---------- */
let stopVoice = null;
function edit(id, date = S.date) {
  const D = $('#edit'), old = id && E.get(id), n = new Date();
  const e = old ? structuredClone(old) : { id: 'e-' + crypto.randomUUID(), date, time: `${p2(n.getHours())}:${p2(n.getMinutes())}`, text: '', weather: '', mood: '', temp: null, place: '', media: [], created: n.toISOString() };
  let timer, chain = Promise.resolve(), closed = false, exists = !!old;
  D.innerHTML = `<form method="dialog"><div class="bar"><span id="est" role="status" style="text-align:left">${old ? '' : '書くと自動で保存します'}</span><button type="button" class="btn go" id="done">完了</button></div>
<div class="row"><input type="date" id="ed" aria-label="日付" value="${e.date}" required><input type="time" id="eti" aria-label="時刻" value="${esc(e.time)}"></div>
<textarea id="et" placeholder="今日はどんな日でしたか" aria-label="本文">${esc(e.text)}</textarea>
<div class="tools"><button type="button" class="pill" id="mic">声で入力</button><button type="button" class="pill" id="pic">写真・動画</button><button type="button" class="pill" id="here">今の場所と天気</button><input type="file" id="fi" accept="image/*,video/*" multiple hidden></div>
<div id="em"></div><div id="ee"></div>
<div class="fld"><label>天気<select id="ew">${[...new Set([...WEATHER, e.weather || ''])].map(w => `<option value="${w}" ${w === (e.weather || '') ? 'selected' : ''}>${w || 'なし'}</option>`).join('')}</select></label><label>気温（℃）<input id="eo" type="number" inputmode="text" value="${e.temp ?? ''}"></label>
<label class="w2">場所（お店の名前、またはGoogleマップの共有リンク）<input id="ep" value="${esc(e.place)}" autocomplete="off"></label><div class="w2 meta"><a id="ma" target="_blank" rel="noopener">Googleマップで見る</a><span id="mu"></span></div></div>
${old ? '<button type="button" class="btn bad" id="rm">この日記を消す</button>' : ''}</form>`;
  const st = t => { const x = $('#est', D); if (x) x.textContent = t; };
  const empty = () => !e.text.trim() && !e.media.length;
  const flush = () => { clearTimeout(timer); timer = null; return chain = chain.then(async () => { if (empty() && !exists) return; const ev = eventsOn(e.date); if (ev.length) e.events = ev; const cur = E.get(e.id); if (cur) e.rev = cur.rev;
    if (cur && cur.date.slice(0, 4) !== e.date.slice(0, 4)) { // 保存ファイルは年ごとなので、年が変わったら移し替える
      await saveEntry({ ...cur, deleted: true, text: '', place: '', media: [], events: [] }); e.id = 'e-' + crypto.randomUUID(); delete e.rev;
    }
    exists = true; await saveEntry(structuredClone(e)); st('保存しました'); }).catch(x => st('保存できません：' + x.message)); };
  const dirty = () => { clearTimeout(timer); timer = setTimeout(flush, 700); };
  const map = () => { const u = mapLink(e), a = $('#ma', D); a.hidden = !u; if (u) a.href = u; $('#mu', D).textContent = e.mapUrl ? 'リンク登録ずみ' : ''; };
  const media = () => { const b = $('#em', D); b.innerHTML = thumbs(e, true); fillImgs(b, e); };
  const cal = () => { const b = $('#ee', D); if (b) b.innerHTML = evList(eventsOn(e.date), true); };
  const ta = $('#et', D), grow = () => { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 4 + 'px'; };
  const insert = s => { const a = ta.selectionStart, b = ta.selectionEnd; ta.setRangeText(s, a, b, 'end'); e.text = ta.value; grow(); dirty(); };
  const place = async quiet => {
    try {
      if (!navigator.geolocation) throw new Error('この端末では位置を調べられません');
      if (!quiet) st('場所を調べています');
      const g = await new Promise((ok, ng) => navigator.geolocation.getCurrentPosition(ok, () => ng(new Error('位置情報が許可されていません')), { timeout: 12000, maximumAge: 3e5 }));
      const lat = +g.coords.latitude.toFixed(5), lng = +g.coords.longitude.toFixed(5); if (closed) return;
      const [w, name] = await Promise.allSettled([weather(lat, lng, e.date, e.time), G.connected() ? G.call('geocode', { lat, lng }) : Promise.resolve('')]);
      if (closed) return;
      if (!quiet || !e.place) { e.lat = lat; e.lng = lng; e.mapUrl = ''; e.place = name.value || e.place; $('#ep', D).value = e.place; }
      if (w.value) { if (!quiet || !e.weather) { e.weather = w.value.icon; $('#ew', D).value = e.weather; } if (!quiet || e.temp == null) { e.temp = w.value.temp; $('#eo', D).value = e.temp; } }
      map(); if (!quiet) { st(w.value ? '場所と天気を入れました' : '場所だけ入れました（天気は取れませんでした）'); }
      if (!empty()) dirty();
    } catch (x) { if (!quiet) st(x.message); }
  };
  $('#ed', D).onchange = v => { if (!v.target.value) { v.target.value = e.date; return; } e.date = v.target.value; loadEvents([[e.date, e.date]]).catch(() => {}).finally(cal); dirty(); };
  $('#eti', D).onchange = v => { e.time = v.target.value; dirty(); };
  ta.oninput = () => { e.text = ta.value; grow(); dirty(); };
  $('#ew', D).onchange = v => { e.weather = v.target.value; dirty(); };
  $('#eo', D).onchange = v => { e.temp = v.target.value === '' ? null : Math.round(+v.target.value); dirty(); };
  $('#ep', D).oninput = v => {
    const s = v.target.value, u = /https?:\/\/\S+/.exec(s)?.[0];
    if (u) { e.mapUrl = safeUrl(u); e.place = s.replace(u, '').trim(); v.target.value = e.place; st('地図のリンクを登録しました'); } else { e.place = s; }
    if (!e.mapUrl || !s) { if (!s) e.mapUrl = ''; }
    delete e.lat; delete e.lng; map(); dirty();
  };
  $('#here', D).onclick = () => place(false);
  $('#pic', D).onclick = () => $('#fi', D).click();
  $('#fi', D).onchange = async v => {
    const fs = [...v.target.files]; let bad = '';
    for (const [i, f] of fs.entries()) { st(`追加中 ${i + 1}/${fs.length}`); try { await addFile(e, f); } catch (x) { bad = x.message || 'この形式は追加できません'; } }
    v.target.value = ''; media(); await flush(); if (bad) { st(bad); toast(bad); }
  };
  $('#em', D).onclick = async v => {
    const x = v.target.closest('[data-rm]'), o = v.target.closest('[data-ph]');
    if (x) { if (!confirm('この写真・動画を外しますか？')) return; const [m] = e.media.splice(+x.dataset.rm, 1); media(); await flush(); await dropMedia(m); } else if (o) openMedia(e, +o.dataset.i);
  };
  $('#ee', D).onclick = v => { const b = v.target.closest('[data-ev]'); if (b) { const x = eventsOn(e.date)[b.dataset.ev]; insert(`${ta.selectionStart && ta.value[ta.selectionStart - 1] !== '\n' ? '\n' : ''}[${evTime(x)}]${x.title}\n`); } };
  $('#mic', D).onclick = v => voice(v.currentTarget, ta, insert, st);
  const rm = $('#rm', D); if (rm) rm.onclick = async () => {
    if (!confirm('この日記を消しますか？ 元に戻せません。')) return;
    clearTimeout(timer); await chain; const ms = e.media; Object.assign(e, { deleted: true, text: '', place: '', media: [], events: [], mapUrl: '' }); delete e.lat; delete e.lng;
    e.rev = E.get(e.id)?.rev; await saveEntry(structuredClone(e)); for (const m of ms) await dropMedia(m); closed = true; D.close(); };
  $('#done', D).onclick = async () => { stopVoice?.(); if (timer || !exists) await flush(); await chain; if (/^保存できません/.test($('#est', D).textContent)) return; closed = true; D.close(); };
  D.oncancel = v => { v.preventDefault(); $('#done', D).click(); };
  D.onclose = () => { closed = true; stopVoice?.(); D.innerHTML = ''; show(S.tab === 'cal' ? 'day' : S.tab, e.deleted || S.tab === 'find' ? {} : { date: e.date }); syncNow(); };
  D.flush = () => timer && flush();
  D.showModal(); grow(); media(); map(); cal();
  loadEvents([[e.date, e.date]]).then(cal).catch(() => {});
  if (!old) { ta.focus(); if (auto && e.date === today()) place(true); }
}
async function dropMedia(m) {
  await db.del('media', m.id); await db.del('outbox', m.id); await db.del('outbox', 'orig-' + m.id);
  if (m.pack || !G.connected()) return;
  await db.put('outbox', { id: 'del-' + m.id, kind: 'del', name: m.id + '.' + G.extOf(m.mime) });
  if (m.orig) await db.put('outbox', { id: 'del-orig-' + m.id, kind: 'del', name: G.origName(m) });
}
function voice(btn, ta, insert, st) {
  if (stopVoice) return stopVoice();
  const R = window.SpeechRecognition || window.webkitSpeechRecognition;
  const hint = () => { ta.focus(); toast('キーボードのマイクボタンを押して話してください'); };
  if (!R) return hint();
  const r = new R(); r.lang = 'ja-JP'; r.continuous = true; r.interimResults = true; let on = true, done = 0;
  stopVoice = () => { on = false; r.stop(); btn.classList.remove('rec'); btn.textContent = '声で入力'; stopVoice = null; st(''); };
  r.onresult = ev => { let tmp = ''; for (let i = done; i < ev.results.length; i++) { if (ev.results[i].isFinal) { insert(ev.results[i][0].transcript); done = i + 1; } else tmp += ev.results[i][0].transcript; } st(tmp || '聞いています'); };
  r.onend = () => { if (on) { done = 0; try { r.start(); } catch { stopVoice?.(); } } };
  r.onerror = ev => { if (['no-speech', 'aborted'].includes(ev.error)) return; stopVoice?.(); if (ev.error === 'not-allowed') st('マイクが許可されていません'); hint(); };
  try { r.start(); btn.classList.add('rec'); btn.textContent = '止める'; st('聞いています'); } catch { stopVoice?.(); hint(); }
}
async function weather(lat, lng, date, time) {
  const r = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(2)}&longitude=${lng.toFixed(2)}&hourly=temperature_2m,weather_code&timezone=Asia%2FTokyo&start_date=${date}&end_date=${date}`);
  if (!r.ok) throw new Error('天気を取得できません');
  const h = (await r.json()).hourly, i = +(time || '12').slice(0, 2), c = h.weather_code[i];
  if (h.temperature_2m[i] == null) throw new Error('天気を取得できません');
  return { temp: Math.round(h.temperature_2m[i]), icon: c <= 1 ? '☀️' : c === 2 ? '⛅' : c === 3 ? '☁️' : c <= 48 ? '🌫️' : c <= 57 ? '🌦️' : c <= 67 ? '☔' : c <= 77 ? '❄️' : c <= 82 ? '🌦️' : c <= 86 ? '❄️' : '⛈️' };
}

/* ---------- 取り込み・書き出し ---------- */
async function unpack(files, bad) { // 年ごとのZIPをまとめた1個のZIPなら、中身に分ける
  const r = [];
  for (const f of files) {
    try {
      const z = await readZip(f), inner = z.names.filter(n => /(^|\/)nikki_[\w-]+\.zip$/.test(n));
      if (!inner.length) { r.push(f); continue; }
      for (const n of inner) r.push(new File([await z.read(n)], n.split('/').pop()));
    } catch (x) { bad.push(`${f.name}：${x.message}`); }
  }
  return r;
}
async function importFiles(files) {
  const out = $('#imps'), say = t => { if (out.isConnected) out.textContent = t; }; let add = 0, ph = 0, bad = [];
  await navigator.storage?.persist?.();
  files = await unpack(files, bad);
  for (const [i, f] of files.entries()) {
    const head = `${i + 1}/${files.length} ${f.name}`; say(head + ' を読み込み中');
    try {
      const z = await readZip(f), raw = await z.read('entries.json'); if (!raw) throw new Error('日記データではありません');
      const j = JSON.parse(new TextDecoder().decode(raw)); if (j.format !== 'hibichou') throw new Error('日記データではありません');
      const es = j.entries.filter(e => /^\d{4}-\d\d-\d\d$/.test(e.date) && /^[\w-]+$/.test(e.id) && Array.isArray(e.media));
      if (j.news) await saveNews(Object.fromEntries(Object.entries(j.news).filter(([d]) => !news.has(d))));
      ph += await G.importMedia(z, es, n => say(`${head} 写真 ${n}枚`));
      const fresh = es.filter(e => !E.has(e.id)).map(({ rev, ...e }) => ({ ...e, dirty: 1 }));
      await db.put('entries', fresh); fresh.forEach(e => E.set(e.id, e)); add += fresh.length;
      const name = f.name.replace(/[^\w\-.\u3040-\u30ff\u4e00-\u9fff]/g, '_'), done = await db.meta('archives', []);
      if (/^nikki_[\w-]+\.zip$/.test(name)) { if (!done.includes(name)) await db.put('outbox', { id: 'a-' + name, kind: 'archive', name, buf: await f.arrayBuffer() }); }
      else for (const e of es) for (const m of e.media) if (!m.pack) await db.put('outbox', { id: m.id, kind: 'media' });
    } catch (x) { console.error(x); bad.push(`${f.name}：${x.message}`); }
  }
  index(); const msg = `日記 ${add}件、写真 ${ph}枚を取り込みました。${bad.length ? ' 取り込めなかったもの：' + bad.join('、') : ''}`;
  if (S.tab === 'set') { render(); $('#imps').textContent = msg; } else toast(msg);
  syncNow();
}
async function exportYear(y) {
  const out = $('#exs'), z = new ZipWriter(), es = [...E.values()].filter(e => !e.deleted && e.date.startsWith(y)).sort((a, b) => a.date + a.time < b.date + b.time ? -1 : 1); let lost = 0;
  z.add('entries.json', JSON.stringify({ format: 'hibichou', version: 1, year: y, news: Object.fromEntries([...news].filter(([d]) => d.startsWith(y))), entries: es.map(({ dirty, rev, dev, ...e }) => e) }, null, 1));
  z.add('日記.txt', es.map(e => `${e.date} ${[e.time, e.weather, e.temp != null ? e.temp + '℃' : '', e.place].filter(Boolean).join(' ')}\n${e.text}`).join('\n\n'));
  if ([...news.keys()].some(d => d.startsWith(y))) z.add('ニュース.txt', [...news].filter(([d]) => d.startsWith(y)).sort().map(([d, a]) => `${d}\n${a.map(x => `・[${x.kind}] ${x.title}（${x.src}）`).join('\n')}`).join('\n\n'));
  for (const [i, e] of es.entries()) { if (i % 20 === 0) out.textContent = `まとめています ${i}/${es.length}日`; for (const m of e.media) { const r = await db.get('media', m.id) || await G.fetchMedia(m); if (r) z.add(`media/${m.id}.${G.extOf(m.mime)}`, r.buf); else lost++; } }
  const f = new File([z.blob()], `hibichou_${y}.zip`, { type: 'application/zip' }), a = document.createElement('a');
  out.innerHTML = ''; a.className = 'btn go'; a.textContent = `保存する（${Math.max(1, Math.round(f.size / 1048576))}MB）`; a.href = URL.createObjectURL(f); a.download = f.name;
  a.onclick = ev => { if (navigator.canShare?.({ files: [f] }) && /iPhone|iPad/.test(navigator.userAgent)) { ev.preventDefault(); navigator.share({ files: [f] }).catch(() => {}); } };
  out.append(a); if (lost) out.append(`写真 ${lost}点はこの端末にないため入っていません。`);
}
const copy = async (t, m) => { try { await navigator.clipboard.writeText(t); toast(m); } catch { prompt('全部選んでコピーしてください', t); } };
const ACT = {
  import: () => $('#imp').click(),
  sync: async () => { calMem.clear(); await db.put('cal', (await db.all('cal')).map(x => ({ ...x, at: 0 }))); syncNow(); },
  async cals() { const b = $('#cals'); b.textContent = '読み込み中'; try { const cs = await G.call('calendars'); b.innerHTML = cs.map(c => `<label class="ck"><input type="checkbox" value="${esc(c.id)}" ${(calIds.length ? calIds.includes(c.id) : c.on) ? 'checked' : ''}>${esc(c.name)}</label>`).join(''); b.onchange = async () => { const ids = $$('input:checked', b).map(x => x.value); calIds = ids.length ? ids : ['none']; await db.setMeta('calIds', calIds); ACT.recal(); }; } catch (x) { b.textContent = x.message; } },
  async recal() { calMem.clear(); await db.put('cal', (await db.all('cal')).map(x => ({ ...x, at: 0 }))); },
  async copygas() {
    let k = G.getConf()?.key || await db.meta('newkey'); if (!k) { k = [...crypto.getRandomValues(new Uint8Array(32))].map(b => b.toString(16).padStart(2, '0')).join(''); await db.setMeta('newkey', k); }
    const code = (await (await fetch('gas/Code.gs')).text()).replace('__KEY__', k); await copy(code, 'コードをコピーしました');
  },
  async connect() {
    const er = $('#cerr'), [url, k] = $('#url').value.trim().split('#'), key = k || await db.meta('newkey'); er.textContent = '確認中';
    if (!/^https:\/\/script\.google\.com\/[\w\-./]+\/exec$/.test(url)) { er.textContent = '「https://script.google.com/」で始まり「/exec」で終わるURLを貼ってください'; return; }
    if (!key) { er.textContent = '先に「専用コードをコピー」から進めてください'; return; }
    try { await G.call('ping', {}, { url, key }); } catch (x) { er.textContent = 'つながりません：' + x.message; return; }
    await G.setConf({ url, key }); render(); syncNow();
  },
  copyshort: async () => copy(await G.shortcutUrl(), 'ショートカット用のURLをコピーしました'),
  copyconn: () => { const c = G.getConf(); copy(c.url + '#' + c.key, '接続コードをコピーしました。人に見せないでください'); },
  async off() { if (!confirm('この端末の接続をやめますか？ 日記は端末にもGoogleドライブにも残ります。')) return; await G.setConf(null); calMem.clear(); render(); },
  export: () => exportYear($('#exy').value).catch(x => { $('#exs').textContent = x.message; })
};

/* ---------- 操作 ---------- */
$('nav').onclick = e => { const t = e.target.dataset.tab; if (t) show(t, t === 'day' && S.tab === 'day' ? { date: today() } : {}); };
$('#write').onclick = () => { const d = S.tab === 'day' ? S.date : today(), a = byDate.get(d); edit(a?.[a.length - 1].id, d); };
$('#view').onclick = e => {
  const q = s => e.target.closest(`[data-${s}]`); let b;
  if (e.target.closest('a')) return;
  if (b = q('go')) show('day', { date: addDays(S.date, +b.dataset.go) });
  else if (b = q('jump')) $('#y' + b.dataset.jump).scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion:reduce)').matches ? 'auto' : 'smooth' });
  else if (q('today')) show('day', { date: today() });
  else if (b = q('ph')) openMedia(E.get(b.dataset.ph), +b.dataset.i);
  else if (b = q('edit')) { if (!getSelection().toString()) edit(b.dataset.edit); }
  else if (b = q('new')) edit(null, b.dataset.new);
  else if (b = q('day')) show('day', { date: b.dataset.day });
  else if (b = q('mo') || q('yr')) { const d = new Date(+S.month.slice(0, 4) + +(b.dataset.yr || 0), +S.month.slice(5) - 1 + +(b.dataset.mo || 0), 1); show('cal', { month: ymd(d).slice(0, 7) }); }
  else if (q('more')) { limit += 100; hits(); }
  else if (b = q('act')) ACT[b.dataset.act]();
};
let qt; $('#view').oninput = e => { if (e.target.id === 'q') { S.q = e.target.value; limit = 60; clearTimeout(qt); qt = setTimeout(hits, 150); } };
$('#view').onchange = e => {
  const t = e.target;
  if (t.id === 'qy') { S.qy = t.value; hits(); }
  if (t.id === 'mon' && t.value) show('cal', { month: t.value });
  if (t.id === 'auto') { auto = t.checked; db.setMeta('auto', auto); }
  if (t.id === 'korig') { keepOrig = t.checked; db.setMeta('keepOrig', keepOrig); }
  if (t.id === 'imp') { const f = [...t.files]; t.value = ''; if (f.length) importFiles(f); }
};
let sx, sy; $('#view').addEventListener('touchstart', e => { sx = e.touches[0].clientX; sy = e.touches[0].clientY; }, { passive: true });
$('#view').addEventListener('touchend', e => { const x = e.changedTouches[0].clientX - sx, y = e.changedTouches[0].clientY - sy; if (S.tab === 'day' && sx > 30 && Math.abs(x) > 80 && Math.abs(y) < 45) show('day', { date: addDays(S.date, x < 0 ? 1 : -1) }); }, { passive: true });
let opened = today();
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { $('#edit').flush?.(); return; }
  if (today() !== opened) { opened = today(); if (!$('#edit').open) show('day', { date: opened }); }
  syncNow();
});
addEventListener('online', syncNow);

(async () => {
  try {
    for (const e of await db.all('entries')) E.set(e.id, e);
    index(); await openNews(); await G.loadConf(); auto = await db.meta('auto', true); keepOrig = await db.meta('keepOrig', true); calIds = await db.meta('calIds', []);
    device = await db.meta('device'); if (!device) await db.setMeta('device', device = crypto.randomUUID());
    show('day'); syncNow();
  } catch (x) { $('#view').textContent = '日記を開けませんでした：' + (x?.message || x); }
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
