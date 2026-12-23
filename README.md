# 日々帳

同じ月日を年ごとに重ねて読む、個人用の日記アプリ（PWA）。広告・月額なし。

- 日記の中身はこのリポジトリに**入れない**。端末の IndexedDB と、本人の Google ドライブ「日々帳データ」に保存する。
- Google 側は `gas/Code.gs`（Apps Script のウェブアプリ）。アプリの「設定」で合言葉入りのコードをコピーして使う。
- ドライブには `日記/2026.json` のような年ごとのファイル、写真・動画そのもの、取り込んだ ZIP がそのまま残る。
- 改修したら `sw.js` の `VERSION` を上げる。`Code.gs` を変えたときは Apps Script 側も貼り直して再デプロイが必要。
- 動画は1本30MBまで。写真は長辺1600pxの縮小版を端末とドライブに、元のファイルを `*-orig.*` としてドライブだけに置く（設定で切れる）。

試験: `node test/e2e.mjs <取り込みZIPのフォルダ> <画面写真の保存先>`

昔の小さな写真（200px）は、開いたときだけ `enhance.js` で4倍に拡大する。保存データは変えない。重み `fsrcnn.bin` は [Saafke/FSRCNN_Tensorflow](https://github.com/Saafke/FSRCNN_Tensorflow) の FSRCNN_x4 を抜き出したもの（Apache License 2.0、`LICENSE-FSRCNN.txt`）。
