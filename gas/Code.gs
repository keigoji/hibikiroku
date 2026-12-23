/**
 * 日々帳 — Google ドライブ保存・カレンダー連携
 * アプリの「設定 → Googleとつなぐ」でコピーしたコードを Apps Script に貼り付けて使います。
 * KEY は合言葉です。このコードと KEY を他の人に見せないでください。
 */
const KEY = '__KEY__';
const TZ = 'Asia/Tokyo';
const FOLDER = '日々帳データ';
const CODE_VERSION = 3;

/** 最初と、コードを貼り替えたときに実行（権限の許可、フォルダ作成、ニュースの予約） */
function setup() {
  folder_('');
  CalendarApp.getAllCalendars().length;
  Maps.newGeocoder();
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'collectNews').forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('collectNews').timeBased().everyHours(1).create();
  collectNews();
  Logger.log('準備ができました。次は「デプロイ」です。初めてなら「新しいデプロイ → ウェブアプリ」、貼り替えなら「デプロイを管理 → 鉛筆 → 新バージョン」。');
}

function doGet() { return ContentService.createTextOutput('日々帳は動いています。'); }

function doPost(e) {
  if (e.parameter && e.parameter.add) return fromShortcut_(e);
  let out;
  try {
    const q = JSON.parse(e.postData.contents);
    if (KEY.length < 32 || q.key !== KEY) throw new Error('合言葉が違います');
    if (!Object.prototype.hasOwnProperty.call(ACTIONS, q.action)) throw new Error('不明な操作です');
    out = { ok: true, data: ACTIONS[q.action](q) };
  } catch (err) { out = { ok: false, error: String(err.message || err) }; }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

const ACTIONS = {
  ping: () => ({ rev: rev_(), v: CODE_VERSION }),

  // 日記の送信。別の端末が先に書き換えていた場合は、両方を残す。
  push: q => locked_(() => {
    const years = {}, result = [];
    q.entries.forEach(e => { const y = year_(e.date); (years[y] = years[y] || []).push(e); });
    let rev = rev_();
    const p = PropertiesService.getScriptProperties();
    // 途中で失敗しても番号が重ならないよう、先に番号を確保する
    p.setProperty('rev', String(rev + q.entries.length * 2));
    Object.keys(years).forEach(y => {
      const map = readYear_(y);
      years[y].forEach(e => {
        const cur = map[e.id], base = e.rev || 0;
        if (cur && !cur.deleted && cur.rev > base && cur.dev !== e.dev && cur.text !== e.text) {
          const copy = Object.assign({}, cur, { id: cur.id + '-c' + cur.rev, rev: ++rev, conflict: true });
          map[copy.id] = copy;
        }
        e.rev = ++rev; map[e.id] = e;
        result.push({ id: e.id, rev: e.rev });
      });
      writeYear_(y, map);
      p.setProperty('y' + y, String(rev));
    });
    return result;
  }),

  pull: q => {
    const props = PropertiesService.getScriptProperties().getProperties(), since = q.since || 0, entries = [];
    const ys = Object.keys(props).filter(k => /^y\d{4}$/.test(k) && Number(props[k]) > since).map(k => k.slice(1)).sort();
    // 1回につき3年分まで。残りは years で知らせる
    const use = q.year ? [year_(q.year + '-')] : ys.slice(0, 3);
    use.forEach(y => { const m = readYear_(y); Object.keys(m).forEach(k => { if (m[k].rev > since) entries.push(m[k]); }); });
    return { entries: entries, rev: Number(props.rev || 0), rest: q.year ? [] : ys.slice(3) };
  },

  putMedia: q => put_('写真と動画', name_(q.name), q.mime, q.b64),
  getMedia: q => get_('写真と動画', name_(q.name)),
  delMedia: q => { const f = find_('写真と動画', name_(q.name)); if (f) f.setTrashed(true); return true; },
  putArchive: q => put_('取り込んだ日記', name_(q.name), 'application/zip', q.b64),
  getArchive: q => get_('取り込んだ日記', name_(q.name)),
  listArchives: () => { const r = [], it = folder_('取り込んだ日記').getFiles(); while (it.hasNext()) r.push(it.next().getName()); return r.sort(); },

  news: q => {
    const days = {}, it = folder_(NEWS).getFiles();
    while (it.hasNext()) { const f = it.next(); if (!/^\d{4}\.json$/.test(f.getName()) || f.getName().slice(0, 4) < (q.since || '').slice(0, 4)) continue; const d = JSON.parse(f.getBlob().getDataAsString('UTF-8')); Object.keys(d).forEach(k => { if (k >= (q.since || '')) days[k] = d[k]; }); }
    return { days: days, at: Number(PropertiesService.getScriptProperties().getProperty('newsAt') || 0) };
  },

  // ショートカットから届いた写真（受け取り箱）
  listInbox: () => { const r = [], it = folder_(INBOX).getFiles(); while (it.hasNext()) r.push(it.next().getName()); return r.filter(n => /^s-\d{8}-[0-9a-f]+\.\w+$/.test(n)).sort(); },
  // 2台が同時に同じ写真を貼らないよう、先に取った端末だけに渡す（10分で無効）
  claimInbox: q => locked_(() => {
    const p = PropertiesService.getScriptProperties(), k = 'claim_' + name_(q.name), c = (p.getProperty(k) || '').split('|');
    if (c[1] && c[0] !== q.dev && Date.now() - Number(c[1]) < 6e5) return null;
    const d = get_(INBOX, q.name); if (d) p.setProperty(k, q.dev + '|' + Date.now());
    return d;
  }),
  doneInbox: q => {
    const f = find_(INBOX, name_(q.name));
    if (f) { if (q.keep) { f.setName(q.name.replace(/(\.\w+)$/, '-orig$1')); f.moveTo(folder_('写真と動画')); } else f.setTrashed(true); }
    PropertiesService.getScriptProperties().deleteProperty('claim_' + q.name);
    return true;
  },

  calendars: () => CalendarApp.getAllCalendars().map(c => ({ id: c.getId(), name: c.getName(), color: c.getColor(), on: c.isSelected() })),

  // ranges: [['2026-12-23','2026-12-23'], ...]
  events: q => {
    const cals = CalendarApp.getAllCalendars().filter(c => q.ids && q.ids.length ? q.ids.indexOf(c.getId()) >= 0 : c.isSelected());
    const days = {};
    const fmt = d => Utilities.formatDate(d, TZ, 'yyyy-MM-dd');
    q.ranges.slice(0, 80).forEach(r => {
      const from = new Date(r[0] + 'T00:00:00+09:00'), to = new Date(new Date(r[1] + 'T00:00:00+09:00').getTime() + 864e5);
      for (let t = from.getTime(); t < to.getTime(); t += 864e5) days[fmt(new Date(t))] = [];
      cals.forEach(c => c.getEvents(from, to).forEach(ev => {
        const all = ev.isAllDayEvent(), s = ev.getStartTime(), en = ev.getEndTime();
        const x = { title: ev.getTitle(), start: all ? '' : Utilities.formatDate(s, TZ, 'HH:mm'), end: all ? '' : Utilities.formatDate(en, TZ, 'HH:mm'), place: ev.getLocation() || '', color: c.getColor() };
        const last = Math.max(s.getTime(), en.getTime() - 1);
        for (let t = Math.max(from.getTime(), new Date(fmt(s) + 'T00:00:00+09:00').getTime()); t <= last && t < to.getTime(); t += 864e5) days[fmt(new Date(t))].push(x);
      }));
    });
    Object.keys(days).forEach(d => days[d].sort((a, b) => a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
    return days;
  },

  geocode: q => {
    const r = Maps.newGeocoder().setLanguage('ja').reverseGeocode(Number(q.lat), Number(q.lng));
    if (!r.results || !r.results.length) return '';
    const c = r.results[0].address_components, pick = t => (c.filter(x => x.types.indexOf(t) >= 0)[0] || {}).long_name || '';
    return [pick('administrative_area_level_1'), pick('locality'), pick('sublocality_level_1') || pick('sublocality_level_2')].filter((s, i, a) => s && a.indexOf(s) === i).join(' ');
  }
};

const INBOX = '受け取り箱';
const hex_ = b => b.map(x => ('0' + (x & 255).toString(16)).slice(-2)).join('');

/** iPhoneのショートカットから写真を1枚受け取る。この鍵では写真を入れることしかできない。 */
function fromShortcut_(e) {
  let msg;
  try {
    if (KEY.length < 32 || e.parameter.add !== hex_(Utilities.computeHmacSha256Signature('shortcut', KEY))) throw new Error('URLが正しくありません');
    const q = JSON.parse(e.postData.contents), m = /^(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})/.exec(q.date || '');
    if (q.date && !m) throw new Error('日付は 2026-12-23 の形にしてください');
    const day = m ? m[1] + ('0' + m[2]).slice(-2) + ('0' + m[3]).slice(-2) : Utilities.formatDate(new Date(), TZ, 'yyyyMMdd');
    const s = String(q.photo || '').replace(/^data:[^,]*,/, '').replace(/\s/g, '');
    if (!s) throw new Error('写真が入っていません');
    if (s.length > 40e6) throw new Error('写真が大きすぎます（30MBまで）');
    const b = Utilities.base64Decode(s), at = i => b[i] & 255;
    const t = at(0) === 0xff && at(1) === 0xd8 ? ['jpg', 'image/jpeg'] : at(0) === 0x89 && at(1) === 0x50 ? ['png', 'image/png'] : at(4) === 0x66 && at(5) === 0x74 && at(6) === 0x79 && at(7) === 0x70 ? ['heic', 'image/heic'] : null;
    if (!t) throw new Error('写真として読めません');
    const id = 's-' + day + '-' + hex_(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, b));
    msg = locked_(() => {
      if (find_(INBOX, id + '.' + t[0]) || find_('写真と動画', id + '-orig.' + t[0])) return 'この写真はもう入っています';
      let n = 0; const it = folder_(INBOX).getFiles(); while (it.hasNext()) if (it.next().getName().indexOf('s-' + day) === 0) n++;
      if (n >= 20) throw new Error('この日の写真がたまっています。日々帳を一度開いてください');
      folder_(INBOX).createFile(Utilities.newBlob(b, t[1], id + '.' + t[0]));
      return '写真を送りました（' + day.slice(4, 6) + '/' + day.slice(6) + '）';
    });
  } catch (err) { msg = '送れませんでした：' + (err.message || err); }
  return ContentService.createTextOutput(msg);
}

// ---------- 毎日のニュース（1時間ごとに集め、その日の3本を残す） ----------
// 配信元の条件により個人利用に限る。
const NEWS = 'ニュース';
const FEEDS = [
  { src: 'NHK', url: 'https://news.web.nhk/n-data/conf/na/rss/cat0.xml', main: true },
  { src: 'NHK', url: 'https://news.web.nhk/n-data/conf/na/rss/cat5.xml' },
  { src: 'Yahoo!ニュース', url: 'https://news.yahoo.co.jp/rss/topics/top-picks.xml', main: true },
  { src: 'Yahoo!ニュース', url: 'https://news.yahoo.co.jp/rss/topics/business.xml' }
];
const ECONOMY = /日銀|円安|円高|円相場|株価|株式|平均株|利上げ|利下げ|金利|金融|物価|インフレ|GDP|予算|減税|増税|税制|税収|関税|賃上げ|賃金|雇用|年金|決算|利益|赤字|買収|提携|統合|再編|上場|倒産|破綻|値上げ|値下げ|原油|ガソリン|電気代|為替|経済|景気|市場|投資|貿易|輸出|輸入|生産|価格|半導体/;
const MACRO = /日銀.*(決定|利上げ|利下げ|据え置)|利上げ|利下げ|予算案|関税|GDP|最高値|暴落|急落|急騰|過去最大|過去最高|過去最低|歴史的|経済対策|増税|減税/;
const BIG = /成立|可決|首相|内閣|衆院選|参院選|総選挙|大統領|震度|地震|津波|戦争|停戦|攻撃|テロ|感染拡大|ノーベル賞|特別警報/;
const MINOR = /小幅な|様子見|天気|気温|さん死去|ドラマ|映画|俳優|女優|タレント|アイドル|熱愛|結婚|優勝|勝利|敗れ|本塁打|選手|試合|W杯/;
const CRIME = /逮捕|起訴|容疑|盗撮|遺体|懲戒|停職|書類送検|あおり運転/;

function collectNews() {
  const now = new Date(), today = Utilities.formatDate(now, TZ, 'yyyy-MM-dd'), seen = [];
  let ok = 0;
  FEEDS.forEach(f => {
    try {
      const r = UrlFetchApp.fetch(f.url, { muteHttpExceptions: true });
      if (r.getResponseCode() !== 200) throw new Error(r.getResponseCode());
      const list = parseRss_(r.getContentText('UTF-8')); if (list.length) ok++;
      list.forEach((x, i) => { if (Utilities.formatDate(x.at, TZ, 'yyyy-MM-dd') === today) seen.push(Object.assign(x, { src: f.src, main: !!f.main, pt: f.main ? Math.max(2, 12 - i) : Math.max(1, 6 - i * 0.5) })); });
    } catch (e) { Logger.log(f.url + ' ' + e); }
  });
  if (!ok) return;
  locked_(() => {
    const all = readNews_('候補.json'), groups = all[today] || [];
    groups.forEach(g => { g.now = {}; });
    seen.forEach(x => {
      let g = groups.filter(g => g.titles.some(t => alike_(t, x.title)))[0];
      if (!g) { g = { titles: [], best: 0, hours: 0, now: {} }; groups.push(g); }
      if (g.titles.indexOf(x.title) < 0) g.titles.push(x.title);
      const k = x.src + (x.main ? '主' : '経'); g.now[k] = Math.max(g.now[k] || 0, x.pt);
      if (x.main) g.main = true; else g.eco = true;
      if (!g.title || (x.src === 'NHK' && g.src !== 'NHK')) { g.title = x.title; g.desc = x.desc; g.link = x.link; g.src = x.src; }
    });
    groups.forEach(g => { const s = Object.keys(g.now).reduce((n, k) => n + g.now[k], 0); if (s) { g.best = Math.max(g.best, s); g.hours++; } delete g.now; });
    const y = Utilities.formatDate(new Date(now.getTime() - 864e5), TZ, 'yyyy-MM-dd');
    const before = readNews_(y.slice(0, 4) + '.json')[y] || [], file = today.slice(0, 4) + '.json', book = readNews_(file);
    const picks = pickNews_(groups, before);
    if (picks.length) { book[today] = picks; writeNews_(file, book); }
    writeNews_('候補.json', { [today]: groups });
    PropertiesService.getScriptProperties().setProperty('newsAt', String(now.getTime()));
  });
}
/** 経済を2本まで、残りは世の中の大きな話題。合計3本まで */
function pickNews_(groups, before) {
  const score = g => g.best + Math.min(g.hours, 6) * 0.7 - (before.some(b => g.titles.some(t => alike_(t, b.title))) ? 6 : 0) - (g.titles.some(t => MINOR.test(t)) ? 10 : 0) + (g.titles.some(t => MACRO.test(t)) ? 8 : 0);
  const eco = g => g.eco && g.titles.some(t => ECONOMY.test(t)), by = f => (a, b) => f(b) - f(a), out = [];
  const add = (g, kind) => out.push({ kind: kind, title: g.title, desc: g.desc, link: g.link, src: g.src });
  // 同じ会社や人の話が並ばないよう、カタカナの名前が重なる2本目は避ける
  const names = g => g.titles.join(' ').match(/[\u30a1-\u30fa\u30fc]{3,}/g) || [], e = [];
  groups.filter(eco).sort(by(score)).forEach(g => { if (e.length < 2 && !e.some(x => names(x).some(n => names(g).indexOf(n) >= 0))) e.push(g); });
  e.forEach(g => add(g, '経済'));
  const big = g => score(g) + (g.titles.some(t => BIG.test(t)) ? 4 : 0) - (g.titles.some(t => CRIME.test(t)) ? 6 : 0);
  groups.filter(g => g.main && e.indexOf(g) < 0).sort(by(big)).slice(0, 3 - Math.max(e.length, 1)).forEach(g => add(g, '話題'));
  return out;
}
function parseRss_(xml) {
  const un = s => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]*>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
  return (xml.match(/<item[\s>][\s\S]*?<\/item>/g) || []).map(i => {
    const v = t => { const m = new RegExp('<' + t + '[^>]*>([\\s\\S]*?)</' + t + '>').exec(i); return m ? un(m[1]) : ''; };
    return { title: v('title').slice(0, 120), desc: v('description').slice(0, 200), link: v('link').replace(/\?source=rss$/, ''), at: new Date(v('pubDate')) };
  }).filter(x => x.title && /^https:\/\//.test(x.link) && !isNaN(x.at));
}
/** 見出しが同じ話題か（漢字・カタカナ・英数字の2文字の並びの重なりで見る） */
function alike_(a, b) {
  const g = s => { const r = {}; (s.normalize('NFKC').match(/[\u4e00-\u9fff々]+|[\u30a1-\u30fa\u30fc]+|[A-Za-z]+|\d+/g) || []).forEach(w => { for (let i = 0; i < w.length - 1; i++) r[w.slice(i, i + 2)] = 1; }); return Object.keys(r); };
  const x = g(a), y = g(b), n = x.filter(k => y.indexOf(k) >= 0).length;
  return a === b || (n >= 3 && n / Math.min(x.length, y.length) >= 0.4);
}
function readNews_(name) { const f = find_(NEWS, name); return f ? JSON.parse(f.getBlob().getDataAsString('UTF-8')) : {}; }
function writeNews_(name, o) { const s = JSON.stringify(o, null, 1), f = find_(NEWS, name); if (f) f.setContent(s); else folder_(NEWS).createFile(name, s, 'application/json'); }

function locked_(fn) { const l = LockService.getScriptLock(); l.waitLock(30000); try { return fn(); } finally { l.releaseLock(); } }
function rev_() { return Number(PropertiesService.getScriptProperties().getProperty('rev') || 0); }
function year_(d) { const m = /^(\d{4})-/.exec(d); if (!m) throw new Error('日付が正しくありません'); return m[1]; }
function name_(n) { if (!/^[\w\-.\u3040-\u30ff\u4e00-\u9fff]{1,120}$/.test(n)) throw new Error('ファイル名が正しくありません'); return n; }

function folder_(sub) {
  const p = PropertiesService.getScriptProperties(), k = 'folder_' + sub, id = p.getProperty(k);
  if (id) { try { const f = DriveApp.getFolderById(id); if (!f.isTrashed()) return f; } catch (e) { /* 作り直す */ } }
  const f = sub ? folder_('').createFolder(sub) : DriveApp.createFolder(FOLDER);
  p.setProperty(k, f.getId());
  return f;
}
function find_(sub, name) { const it = folder_(sub).getFilesByName(name); return it.hasNext() ? it.next() : null; }
function put_(sub, name, mime, b64) {
  if (!find_(sub, name)) folder_(sub).createFile(Utilities.newBlob(Utilities.base64Decode(b64), mime, name));
  return true;
}
function get_(sub, name) {
  const f = find_(sub, name); if (!f) return null;
  const b = f.getBlob(); return { mime: b.getContentType(), b64: Utilities.base64Encode(b.getBytes()) };
}
function readYear_(y) {
  const f = find_('日記', y + '.json'), map = {};
  if (f) JSON.parse(f.getBlob().getDataAsString('UTF-8')).entries.forEach(e => { map[e.id] = e; });
  return map;
}
function writeYear_(y, map) {
  const list = Object.keys(map).map(k => map[k]).sort((a, b) => a.date + a.time < b.date + b.time ? -1 : 1);
  const s = JSON.stringify({ format: 'hibichou', version: 1, year: y, entries: list }, null, 1), f = find_('日記', y + '.json');
  if (f) f.setContent(s); else folder_('日記').createFile(y + '.json', s, 'application/json');
}
