// 依存ライブラリなしの ZIP 読み書き（書き込みは無圧縮）
const T = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
function crc(b) { let c = ~0; for (let i = 0; i < b.length; i++) c = T[(c ^ b[i]) & 255] ^ (c >>> 8); return ~c >>> 0; }

export async function readZip(blob) {
  const tail = new DataView(await blob.slice(Math.max(0, blob.size - 65557)).arrayBuffer());
  let e = tail.byteLength - 22;
  while (e >= 0 && tail.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error('ZIPファイルとして読めません');
  const n = tail.getUint16(e + 10, true), size = tail.getUint32(e + 12, true), off = tail.getUint32(e + 16, true);
  const cd = new DataView(await blob.slice(off, off + size).arrayBuffer()), files = new Map(), dec = new TextDecoder();
  for (let i = 0, p = 0; i < n; i++) {
    const nl = cd.getUint16(p + 28, true);
    files.set(dec.decode(new Uint8Array(cd.buffer, p + 46, nl)), { m: cd.getUint16(p + 10, true), size: cd.getUint32(p + 20, true), at: cd.getUint32(p + 42, true) });
    p += 46 + nl + cd.getUint16(p + 30, true) + cd.getUint16(p + 32, true);
  }
  return {
    names: [...files.keys()],
    async read(name) {
      const f = files.get(name); if (!f) return null;
      const h = new DataView(await blob.slice(f.at, f.at + 30).arrayBuffer());
      const s = f.at + 30 + h.getUint16(26, true) + h.getUint16(28, true), part = blob.slice(s, s + f.size);
      return f.m === 0 ? part.arrayBuffer() : new Response(part.stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();
    }
  };
}

export class ZipWriter {
  parts = []; cd = []; off = 0; n = 0;
  add(name, data) {
    const nb = new TextEncoder().encode(name), b = typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data), c = crc(b);
    const head = (len, sig) => { const v = new DataView(new ArrayBuffer(len)); v.setUint32(0, sig, true); return v; };
    const common = (v, o) => { v.setUint16(o, 20, true); v.setUint16(o + 2, 0x800, true); v.setUint16(o + 8, 0x21, true); v.setUint32(o + 10, c, true); v.setUint32(o + 14, b.length, true); v.setUint32(o + 18, b.length, true); v.setUint16(o + 22, nb.length, true); };
    const l = head(30, 0x04034b50); common(l, 4);
    const d = head(46, 0x02014b50); d.setUint16(4, 20, true); common(d, 6); d.setUint32(42, this.off, true);
    this.parts.push(l.buffer, nb, new Blob([b])); this.cd.push(d.buffer, nb);
    this.off += 30 + nb.length + b.length; this.n++;
    if (this.n > 65000 || this.off > 4e9) throw new Error('大きすぎます。年ごとに書き出してください');
  }
  blob() {
    const cd = new Blob(this.cd), v = new DataView(new ArrayBuffer(22));
    v.setUint32(0, 0x06054b50, true); v.setUint16(8, this.n, true); v.setUint16(10, this.n, true); v.setUint32(12, cd.size, true); v.setUint32(16, this.off, true);
    return new Blob([...this.parts, cd, v.buffer], { type: 'application/zip' });
  }
}
