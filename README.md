# worklet-denoise

[English](README.en.md)

依存ゼロの AudioWorklet で動く、ブラウザ向けのスペクトル雑音除去。STFT 上で雑音の床を追い、Wiener 利得で下げる。ハイパス、ハム用ノッチ、声の強調、コンプを前後に付けたチェーンを 1 関数で作れる。

[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![javascript](https://img.shields.io/badge/ESM-JavaScript-F7DF1E.svg)](package.json)
[![dependencies](https://img.shields.io/badge/dependencies-0-brightgreen.svg)](package.json)

![処理前後のスペクトログラム](docs/images/hero_spectrogram.png)

*合成信号（調波音の声らしい音、白色雑音、50 Hz のハム、入力 SNR 8 dB）に、本ライブラリの DSP 核とチェーンと同じフィルタを Node で適用した結果。*

## 何が解けるのか

マイクや録音のサーッという雑音、ブーンというハム、低い唸りを、再生中や入力中の音からリアルタイムに取り除く。

- 依存ゼロ。FFT も自前（`src/fft.js`）。wasm もモデルも使わない。
- 学習済みモデルを使う方式（RNNoise など）と違い、重みの配布やビルドが要らない。代わりに、雑音が定常的なときに効く古典的な方式で、人の声と似た雑音や、刻々と変わる雑音は苦手（「制限」を参照）。
- 雑音の大きさが変わっても約 2 秒で追従する。
- ステレオを 1 回の FFT で処理し、左右に同じ利得をかけるので定位が崩れない。
- DSP の核（`src/core.js`）は AudioWorklet のグローバルを使わないので、Node でテストでき、オフラインの書き出しにも使える。

## インストール

npm には登録していない。GitHub から入れる。

```
npm install github:khrtz/worklet-denoise
```

バンドラを使わない場合は、リポジトリの `src/` をそのまま配信してもよい（ESM）。

## 最小の使用例

```js
import { registerDenoise, createDenoiseChain } from 'worklet-denoise';

const ctx = new AudioContext();
await registerDenoise(ctx); // worklet を読み込む。context ごとに 1 回

const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
const source = ctx.createMediaStreamSource(stream);

const chain = createDenoiseChain(ctx, { strength: 60, hum: 50 });
source.connect(chain.input);
chain.output.connect(ctx.destination);

chain.update({ strength: 80 }); // 実行中に変更できる
chain.setBypass(true); // 元の音（同じ遅れ）に切り替えて聞き比べる
```

動く例は `examples/basic.html`（音声ファイルを選んで再生、スライダーで調整）。リポジトリのルートを http で配信して開く。`file://` では worklet を読めない。

```
python -m http.server 8000   # http://localhost:8000/examples/basic.html
```

## API

| 名前 | 内容 |
|---|---|
| `registerDenoise(ctx, url?)` | worklet モジュールを読み込む。バンドラや別ホストで配るときは `url` を渡す |
| `workletUrl` | 既定の worklet の URL |
| `createDenoiseChain(ctx, options?)` | チェーンを作る。`input` と `output`（GainNode）をつなぐ |
| `chain.update(patch)` | オプションを実行中に変更する |
| `chain.setBypass(on)` | 処理前の音に切り替える（遅れは同じ） |
| `chain.stats` / `onStats` | 1 秒に約 4 回、`{ reductionDb, inputDb }` を受け取る |
| `chain.latencySeconds` | 処理経路の遅れ（秒） |
| `chain.dispose()` | 切断する |
| `DenoiseCore`（`worklet-denoise/core`） | AudioWorklet に依存しない DSP 核。Node でも動く |

### オプション

| 名前 | 既定 | 内容 |
|---|---|---|
| `strength` | `60` | 0〜100。0 で雑音除去を切る。60 で雑音だけの帯域を約 20 dB、100 で 30 dB 下げる |
| `highpass` / `highpassHz` | `true` / `80` | 低い唸りを切る |
| `hum` | `'off'` | `50` または `60`。電源ハムとその倍音 4 本（f, 2f, 3f, 4f）に -30 dB のノッチ |
| `voice` / `presenceHz` / `presenceDb` | `false` / `2800` / `4` | 声の帯域を持ち上げる |
| `level` | `false` | コンプ（しきい値 -30 dB、4:1）と +6 dB のメイクアップ |
| `onStats` | なし | 統計のコールバック |

型定義は `src/index.d.ts` と `src/core.d.ts`。`strength` は `strengthToParams()` で `reductionDb` と `overSub` に変換され、worklet へ `port.postMessage` で渡る（`DenoiseCore.setParams` に直接渡すこともできる）。

## 処理チェーン

![処理チェーン](docs/images/chain.png)

雑音除去の段は STFT（1024 点、ホップ 256、Hann 窓、75 % 重ね）の上で動く。

1. 雑音の床: 平滑化したパワーの、直近 1.6 秒（0.2 秒 x 8）の最小値を各周波数で取る（minimum statistics）。最小値は雑音の平均より低く出るので、`TRACKER_BIAS = 2.7`（定常な白色・ピンク雑音で測った平均パワー / 最小値）で補正する。
2. 利得: decision-directed 方式（Ephraim と Malah）で事前 SNR を求め、Wiener 利得 `xi / (1 + xi)` にする。
3. 利得を周波数方向に [1 2 1] / 4 でならす。孤立した周波数だけが残るピロピロした音（musical noise）を抑える。
4. 利得の下限（`reductionDb`）で切る。

### ステレオを 1 回の FFT で処理する

![ステレオを複素数に詰める](docs/images/stereo_packing.png)

L を実部、R を虚部に詰めて 1 回の複素 FFT にかけ、実数で対称な利得を掛けて逆変換すると、実部が L、虚部が R に戻る。左右に同じ利得がかかるので、各周波数での左右の比が変わらない（`test/core.test.mjs` で確かめている）。FFT は往復 1 回分で済む。

## 実測

すべて**合成信号での測定**。声は倍音の束（基本周波数 210 Hz 前後で揺らす）を 0.5 秒鳴らして 0.3 秒休む繰り返し、雑音は白色またはピンク。48 kHz、10 秒、最初の 2 秒（床の推定が落ち着くまで）は除く。再現は `PRINT_SNR=1 npm test` または `node scripts/render_demo.mjs`。

![SNR の改善](docs/images/snr_improvement.png)

| 雑音 | 声に対する雑音の設定 (dB) | strength | SNR 処理前 (dB) | SNR 処理後 (dB) | 休みの区間の下がり (dB) | 声の音量変化 (dB) |
|---|---|---|---|---|---|---|
| 白色 | 20 | 30 | 18.0 | 23.7 | -13.1 | -0.3 |
| 白色 | 20 | 60 | 18.0 | 23.5 | -19.8 | -0.3 |
| 白色 | 20 | 90 | 18.0 | 23.1 | -25.1 | -0.4 |
| 白色 | 10 | 30 | 8.0 | 14.1 | -13.2 | -1.1 |
| 白色 | 10 | 60 | 8.0 | 14.1 | -20.3 | -1.2 |
| 白色 | 10 | 90 | 8.0 | 13.6 | -27.0 | -1.4 |
| 白色 | 5 | 30 | 3.0 | 9.8 | -13.2 | -1.8 |
| 白色 | 5 | 60 | 3.0 | 9.8 | -20.4 | -2.1 |
| 白色 | 5 | 90 | 3.0 | 9.1 | -27.4 | -2.4 |
| ピンク | 20 | 30 | 17.9 | 20.7 | -12.7 | -0.5 |
| ピンク | 20 | 60 | 18.1 | 20.2 | -17.5 | -0.6 |
| ピンク | 20 | 90 | 18.0 | 19.5 | -21.7 | -0.7 |
| ピンク | 10 | 30 | 8.0 | 11.3 | -13.0 | -1.7 |
| ピンク | 10 | 60 | 8.0 | 10.8 | -18.5 | -2.0 |
| ピンク | 10 | 90 | 8.0 | 10.2 | -20.5 | -2.2 |
| ピンク | 5 | 30 | 3.0 | 7.1 | -12.8 | -3.2 |
| ピンク | 5 | 60 | 2.9 | 6.8 | -18.4 | -3.5 |
| ピンク | 5 | 90 | 3.0 | 6.2 | -23.7 | -4.2 |

「声に対する雑音の設定」は声の鳴っている区間の RMS に対する値。SNR の列は休みを含む全体で測る。この条件では SNR は全ケースで改善する（`npm test` が悪化を失敗として検出する）。strength を上げると休みの雑音はさらに下がるが、SNR の改善は頭打ちになり、どちらの雑音でもわずかに下がる（ピンクで大きい）。声のレベルも下がるので、強さ 100 近くは雑音だけの区間を静かにしたいときに使う。

その他の測定（合成信号）:

- 遅れ: 雑音除去 1024 サンプル（48 kHz で 21 ms）。チェーン全体は Chrome のコンプの先読み 6 ms を足して 27 ms。Chrome の OfflineAudioContext で処理経路と A/B 用の経路の遅れが一致することを確かめた（どちらも 1312 サンプル）。
- 雑音の大きさの変化: 白色雑音が 5 秒で +15 dB 変わったとき、変化前の下がりは -19.8 dB、変化直後の 0〜0.5 秒は -1.2 dB、1.5〜2 秒後は -6.3 dB、3〜5 秒後は -20.0 dB（`reductionDb` 20、`overSub` 1.6）。
- ハム: 50 Hz のハム（振幅 0.05）と 10 dB SNR の白色雑音を混ぜた声らしい信号で、チェーン全体（`hum: 50`）を Chrome の OfflineAudioContext で描画すると、50 Hz 成分は -53.5 dB、休みの区間は -24.2 dB（`test/offline.html`）。

## 設計の判断

- 雑音の床は VAD ではなく minimum statistics にした。声の有無を判定する段を持たず、休みのない区間でも床が追従する。代償は、鳴りっぱなしの音を雑音と見なすこと。
- 最小値の偏りは理論式ではなく、定常雑音での実測（2.7）で補正した。
- 利得の平滑は周波数方向だけ。時間方向に平滑すると立ち上がりが鈍る。
- ステレオはチャンネルごとに別の利得を持たない。定位を保つ代わりに、片側だけにある雑音は別々には下げられない。
- 起動直後の数フレームは、入力バッファが埋まるまで床を取らない（最初のフレームは無音が混ざってパワーが低く出て、床を低く見積もるため）。
- ハムとこもりはスペクトル処理ではなく Web Audio の標準ノード（ノッチ、ハイパス）に任せた。狭い線スペクトルは IIR のほうが少ない遅れで深く落とせる。

## 制限

- 鳴りっぱなしの音楽や伸ばした母音を雑音と見なして削ることがある。音楽には `strength` を下げるか切る。
- 雑音そのものが変わり続ける録音（人混み、走行中の車内）では、床の推定が追いつかず効きが弱い。
- 人の声のような雑音（周囲の会話）は除けない。
- 遅れは 21〜27 ms あるので、自分の声を聞きながら話す用途（モニター）には向かない。
- コンプの先読み（6 ms）は Chrome の値。他のブラウザでは A/B 経路の遅れが少しずれる。
- ブラウザでの確認は Chrome のみ。
- 実際の録音での主観評価や PESQ などの客観指標は取っていない。数値は合成信号のもの。

## テスト

```
npm test
```

Node の `node:test`。FFT（素朴な DFT との一致、逆変換、サイズ検査）、ステレオの詰め方、Wiener 利得と平滑、`strengthToParams`、無効時の遅れと素通し、追跡の偏り、L = R のとき L = R、左右比の維持、SNR が悪化しないこと（18 条件）、雑音の大きさの変化への追従、起動直後の効きを検査する。ブラウザでチェーン全体を確かめるには、ルートを http で配信して `test/offline.html` を開く。

## 画像の再生成

```
pip install numpy matplotlib
npm run figures
```

## 例: Chrome 拡張

`examples/chrome-extension/` は、タブで再生中の音を取り込んで処理する拡張。`npm run build:example` で `src/` を拡張の `lib/` にコピーしてから、`chrome://extensions` で読み込む。詳しくは [examples/chrome-extension/README.md](examples/chrome-extension/README.md)。

## ライセンス

MIT。依存、モデル、データはない。例の拡張のアイコンも本リポジトリのもの。

| 構成要素 | ライセンス |
|---|---|
| 本リポジトリ | MIT |
| 依存パッケージ | なし |
| 学習済みモデル | 使わない |
