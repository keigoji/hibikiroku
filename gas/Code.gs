/**
 * 日々帳 — Google ドライブ保存・カレンダー連携
 * アプリの「設定 → Googleとつなぐ」でコピーしたコードを Apps Script に貼り付けて使います。
 * KEY は合言葉です。このコードと KEY を他の人に見せないでください。
 */
const KEY = '__KEY__';
const TZ = 'Asia/Tokyo';
const FOLDER = '日々帳データ';
const CODE_VERSION = 2;

/** 最初に一度だけ実行（権限の許可とフォルダ作成） */
function setup() {
  folder_('');
  CalendarApp.getAllCalendars().length;
  Maps.newGeocoder();
  Logger.log('準備ができました。次は「デプロイ → 新しいデプロイ → ウェブアプリ」です。');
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
