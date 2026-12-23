// 小さな写真をくっきり拡大する（Web Worker）。FSRCNN x4 の重みを使い、明るさの成分だけを4倍に復元する。
// 重み: https://github.com/Saafke/FSRCNN_Tensorflow (Apache License 2.0) / 論文: Dong et al., 2016
// 顔や文字を「描き足す」種類のAIではない。
const LAYERS = [[1, 56, 5], [56, 12, 1], [12, 12, 3], [12, 12, 3], [12, 12, 3], [12, 12, 3], [12, 56, 1], [56, 16, 1]];
let weights;
const load = () => weights ||= fetch('fsrcnn.bin').then(r => { if (!r.ok) throw new Error('補正データがありません'); return r.arrayBuffer(); }).then(b => new Float32Array(b)).catch(e => { weights = null; throw e; });

function conv(x, W, H, [ni, no, k], w, p) {
  const r = k >> 1, S = W * H, out = new Float32Array(no * S);
  for (let o = 0; o < no; o++) for (let i = 0; i < ni; i++) for (let ky = 0; ky < k; ky++) for (let kx = 0; kx < k; kx++) {
    const c = w[p + ((o * ni + i) * k + ky) * k + kx], dy = ky - r, dx = kx - r, y1 = Math.min(H, H - dy), x0 = Math.max(0, -dx), x1 = Math.min(W, W - dx);
    for (let y = Math.max(0, -dy); y < y1; y++) { let a = o * S + y * W + x0, b = i * S + (y + dy) * W + x0 + dx; for (const e = o * S + y * W + x1; a < e; a++, b++) out[a] += c * x[b]; }
  }
  return out;
}
export function upscaleY(Y, W, H, w) {
  let x = Y, p = 0; const S = W * H;
  LAYERS.forEach((L, n) => {
    x = conv(x, W, H, L, w, p); p += L[0] * L[1] * L[2] * L[2];
    const no = L[1];
    if (n === LAYERS.length - 1) { for (let i = 0; i < x.length; i++) x[i] += w[p]; return; }
    for (let o = 0; o < no; o++) { const b = w[p + o], a = w[p + no + o]; for (let i = o * S, e = i + S; i < e; i++) { const v = x[i] + b; x[i] = v > 0 ? v : a * v; } }
    p += 2 * no;
  });
  const out = new Float32Array(S * 16);
  for (let c = 0; c < 16; c++) for (let y = 0; y < H; y++) for (let i = 0; i < W; i++) out[(y * 4 + (c >> 2)) * W * 4 + i * 4 + (c & 3)] = x[c * S + y * W + i];
  return out;
}
// small: 元の画素, big: ブラウザで4倍に滑らかに拡大した画素（色の成分に使う）
export function enhance(small, big, W, H, w) {
  const S = W * H, Y = new Float32Array(S), lum = (d, i) => .299 * d[i] + .587 * d[i + 1] + .114 * d[i + 2];
  for (let i = 0; i < S; i++) Y[i] = lum(small, i * 4) / 255;
  const y = upscaleY(Y, W, H, w), BW = W * 4, BH = H * 4;
  // 端はモデルの苦手な部分なので、滑らかな拡大のままにする
  for (let r = 0; r < BH; r++) for (let c = 0; c < BW; c++) {
    const i = r * BW + c, j = i * 4, old = lum(big, j), edge = Math.min(r, c, BH - 1 - r, BW - 1 - c), t = Math.min(1, edge / 8);
    let v = y[i];
    if (edge > 2) { const m = (y[i - 2] + y[i + 2] + y[i - 2 * BW] + y[i + 2 * BW]) / 4; v += .35 * (v - m); } // ごく弱い輪郭の強調
    const d = (v * 255 - old) * t; big[j] += d; big[j + 1] += d; big[j + 2] += d;
  }
  return big;
}
if (typeof WorkerGlobalScope !== 'undefined') onmessage = async e => {
  const { id, small, big, W, H } = e.data;
  try { enhance(small, big, W, H, await load()); postMessage({ id, big }, [big.buffer]); } catch (x) { postMessage({ id, error: x.message }); }
};
