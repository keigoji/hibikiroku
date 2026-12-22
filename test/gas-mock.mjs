// Apps Script のサービスを模した試験用の環境
import vm from 'node:vm'; import fs from 'node:fs';
export function makeGas(key) {
  const props = {}; let n = 0; const byId = {}; const calls = [];
  const iter = a => { let i = 0; return { hasNext: () => i < a.length, next: () => a[i++] }; };
  const blob = (b, mime, name) => ({ b, mime, name, getBytes: () => b, getContentType: () => mime, getDataAsString: () => b.toString('utf8') });
  const file = (name, b, mime) => { const f = { name, b, mime, trashed: false, getName: () => f.name, getBlob: () => blob(f.b, f.mime, f.name), setContent: s => { f.b = Buffer.from(s); }, setTrashed: t => { f.trashed = t; } }; return f; };
  const folder = name => { const id = 'F' + ++n, fo = { name, files: [], subs: [], getId: () => id, isTrashed: () => false, createFolder: s => { const x = folder(s); fo.subs.push(x); return x; }, getFilesByName: m => iter(fo.files.filter(f => f.name === m && !f.trashed)), getFiles: () => iter(fo.files.filter(f => !f.trashed)), createFile: (a, s, m) => { const f = typeof a === 'string' ? file(a, Buffer.from(s), m) : file(a.name, a.b, a.mime); fo.files.push(f); return f; } }; return byId[id] = fo; };
  const evs = [{ t: '一周忌', s: '2026-12-22T13:30:00+09:00', e: '2026-12-22T14:30:00+09:00', p: '国東市' }, { t: '冬合宿', s: '2026-12-21T00:00:00+09:00', e: '2026-12-24T00:00:00+09:00', a: true }, { t: '去年の法要', s: '2025-12-22T10:00:00+09:00', e: '2025-12-22T11:00:00+09:00' }];
  const cal = { getId: () => 'c1', getName: () => '法要', getColor: () => '#7b1fa2', isSelected: () => true, getEvents: (a, b) => evs.filter(x => new Date(x.s) < b && new Date(x.e) > a).map(x => ({ isAllDayEvent: () => !!x.a, getStartTime: () => new Date(x.s), getEndTime: () => new Date(x.e), getTitle: () => x.t, getLocation: () => x.p || '' })) };
  const ctx = vm.createContext({
    Logger: console, console,
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] ?? null, setProperty: (k, v) => { props[k] = String(v); }, getProperties: () => ({ ...props }) }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    DriveApp: { createFolder: folder, getFolderById: id => byId[id] },
    CalendarApp: { getAllCalendars: () => [cal] },
    Maps: { newGeocoder: () => ({ setLanguage() { return this; }, reverseGeocode: () => ({ results: [{ address_components: [{ long_name: '国東市', types: ['locality'] }, { long_name: '大分県', types: ['administrative_area_level_1'] }] }] }) }) },
    Utilities: { base64Decode: s => Buffer.from(s, 'base64'), base64Encode: b => b.toString('base64'), newBlob: blob, formatDate: (d, tz, f) => { const s = new Date(d.getTime() + 9 * 36e5).toISOString(); return f === 'HH:mm' ? s.slice(11, 16) : s.slice(0, 10); } },
    ContentService: { MimeType: { JSON: 'j' }, createTextOutput: s => ({ s, setMimeType() { return this; } }) }
  });
  vm.runInContext(fs.readFileSync(new URL('../gas/Code.gs', import.meta.url), 'utf8').replace('__KEY__', key), ctx);
  return { post(body) { calls.push(body.length); return ctx.doPost({ postData: { contents: body } }).s; }, props, byId, calls, biggest: () => Math.max(...calls) };
}
