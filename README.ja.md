<div align="center">

# 🎹 osu!mania Beatmap Diffusion Generator

**譜面を 1 枚の画像とみなし、拡散モデルが音楽から「画像生成」。実際に遊べる osu!mania 4K 譜面を作ります**

[繁體中文](README.md) | **日本語** | [English](README.en.md)

国立政治大学（台湾）「生成式AI:文字與圖像生成的原理與實務」期末プロジェクト<br>
Generative AI: Text and Image Synthesis Principles and Practice (NCCU)

作者：国立清華大学（台湾）114061537 HibikiDad

<img src="docs/images/logo.png" width="720" alt="OSU! MANIA — Beatmap Diffusion AI Generator">

</div>

---

## 📖 概要

このプロジェクトの中心は、**拡散モデルによる「画像」の生成**です。音楽ゲームの譜面を 1 枚の画像とみなし、「画像生成 AI」の手法で生成します。モデルは純粋なノイズから始め、音楽を参照しながらノイズを取り除き、最後に遊べる osu!mania 4K（4 キー）譜面を作ります。

生成した「画像」をすぐに遊べるように、自作の[プレイ用プログラム](#-プレイ用プログラム)も付属しています。PC と Android スマートフォンで使えます。出力は標準的な `.osz` ファイルなので、[osu!](https://osu.ppy.sh/) にそのまま読み込んで遊ぶこともできます。

ベースは [osu-mania-beatmap-generator](https://github.com/HibikiDad/osu-mania-beatmap-generator) で、国立清華大学（台湾）の「音楽情報検索（MIR）」の授業で TEAM 20 が制作した期末プロジェクトです。どちらも MERT の音楽特徴量と条件付き拡散 U-Net を使いますが、このバージョンではモデルの構造を設計し直して再学習し、プログラミングなしで使える PC 版とスマートフォンアプリにまとめました。

---

## ✨ 改良点

| | 元のバージョン | このバージョン |
|---|---|---|
| **BPM** | 固定 BPM のみ。BPM と開始時刻は手入力 | 拍を自動検出し、途中でテンポが変わる曲にも対応 |
| **Attention** | Cross-Attention が 2 層のみ、位置エンコーディングなし | U-Net のすべての解像度に Self-Attention と Cross-Attention（計 17 組）を配置し、RoPE 位置エンコーディングを追加 |
| **音楽特徴量** | MERT の最終層 | MERT の 4 層＋Mel スペクトログラム＋拍の位置を、譜面の行ごとに対応付け |
| **ダウンサンプリング** | 96 → 48 → 24 行 | 音楽の単位に合わせて 1/12 → 1/4 → 1/2 → 1 拍 |
| **拡散の手法** | 線形スケジュール、ノイズ予測、1000 ステップ | Cosine スケジュール、v-prediction、self-conditioning、classifier-free guidance、50 ステップ（CPU は 16 ステップ） |
| **曲全体の生成** | 8 拍ごとに別々に生成して連結 | 曲全体を 1 枚の画像とし、重なり合うウィンドウを同時にノイズ除去するため、前後がつながる |
| **調整できる項目** | なし | ノーツ密度（難易度）とロングの割合 |
| **学習データ** | 707 譜面。テンポが変わる曲は除外、検証データなし | 964 譜面。テンポが変わる曲も含み、曲単位で検証データを分割 |
| **モデルの規模** | 584 万パラメータ | 3290 万パラメータ |
| **使い方** | Jupyter Notebook、`.osu` を出力 | PC 版、インストール不要版、Android アプリ。`.osz` を出力 |

---

## 🧠 仕組み

### 全体の流れ

オレンジ色は、このバージョンで追加または設計し直した部分です。

```mermaid
flowchart LR
    A["🎵 曲<br/>mp3, m4a, wav, flac…"] --> B["拍の検出<br/>Beat This! ＋ Viterbi"]
    A --> C["音楽特徴量<br/>MERT 4 層 ＋ Mel"]
    B --> D["1/12 拍のグリッド<br/>行ごとに時刻を持つ"]
    D --> E["各行の時刻に合わせて<br/>特徴量を取り出す"]
    C --> E
    E --> F["拡散 U-Net<br/>ノイズ → 譜面"]
    S["難易度とロングの割合"] --> F
    F --> G["📦 .osz"]
    G --> H["💻 PC 版で遊ぶ"]
    G --> I["📱 アプリで遊ぶ"]
    G --> J["🎮 osu! に読み込む"]

    classDef new fill:#ffd8a8,stroke:#e8590c,color:#1a1a1a
    class B,C,D,E,F,S,H,I new
```

テンポが変わる曲に対応するため、グリッドの各行が自分の時刻を持っています。BPM がどう変わっても、モデルから見えるのは「何拍目の何番目のマスか」なので、テンポが変わる曲も普通の曲と一緒に学習できます。

### 譜面を画像として扱う

- **高さは時間**：1 拍を 12 行に分け、1 行が 1/12 拍です。
- **幅はレーン**：4K なので 4 列、4 つのキーに対応します。
- **色は種類**：各マスは「空白」「タップまたはロングの始点」「ロングの途中」のいずれかで、画像の RGB のように 3 チャンネルで表します。

下の図は、50 ステップのうち 41 ステップまでノイズを除去したところです。曲全体が左から右へ並び、各列は下から上へ進みます。ノイズの中からノーツが浮かび上がっています：

<div align="center">
<img src="docs/images/desktop-diffusion.png" width="720" alt="生成途中の拡散過程">
</div>

### U-Net の構造

```mermaid
%%{init: {"flowchart": {"rankSpacing": 28, "nodeSpacing": 40, "subGraphTitleMargin": {"top": 4, "bottom": 22}}}}%%
flowchart TB
    X["ノイズ入りの譜面<br/>＋ 前回の予測<br/>6 ch × 384 行 × 4 列"] --> E1

    subgraph ENC["エンコーダー"]
        E1["1/12 拍｜384 行｜96 ch<br/>2 × (ResBlock + Attn)"]
        E2["1/4 拍｜128 行｜128 ch<br/>2 × (ResBlock + Attn)"]
        E3["1/2 拍｜64 行｜192 ch<br/>2 × (ResBlock + Attn)"]
        E4["1 拍｜32 行｜256 ch<br/>2 × (ResBlock + Attn)"]
        E1 -- "÷3" --> E2 -- "÷2" --> E3 -- "÷2" --> E4
    end

    E4 --> M["Bottleneck｜256 ch<br/>Res + Attn + Res"]
    M --> D4

    subgraph DEC["デコーダー"]
        D4["1 拍｜32 行｜256 ch<br/>2 × (ResBlock + Attn)"]
        D3["1/2 拍｜64 行｜192 ch<br/>2 × (ResBlock + Attn)"]
        D2["1/4 拍｜128 行｜128 ch<br/>2 × (ResBlock + Attn)"]
        D1["1/12 拍｜384 行｜96 ch<br/>2 × (ResBlock + Attn)"]
        D4 -- "×2" --> D3 -- "×2" --> D2 -- "×3" --> D1
    end

    E1 -. "skip" .-> D1
    E2 -. "skip" .-> D2
    E3 -. "skip" .-> D3
    E4 -. "skip" .-> D4
    D1 --> Y["v を予測<br/>3 ch × 384 行 × 4 列"]

    classDef new fill:#ffd8a8,stroke:#e8590c,color:#1a1a1a
    class E1,E2,E3,E4,M,D1,D2,D3,D4 new
```

ダウンサンプリングで縮めるのは時間だけで、4 つのレーンは常に分けたままです。「ResBlock ＋ Attention」1 組の中身は次のとおりです：

```mermaid
flowchart LR
    H["譜面の特徴量"] --> R["ResBlock"]
    R --> SA["Self-Attention<br/>譜面が譜面を見る"]
    SA --> CA["Cross-Attention<br/>譜面が音楽を見る"]
    CA --> P["MLP"] --> O["出力"]

    N["同じ行の音"] --> R
    T["時間ステップ、密度、<br/>ロングの割合"] --> R
    T --> SA
    T --> CA
    T --> P
    AU["区間全体の音楽特徴量"] --> CA
    RP["RoPE 位置エンコーディング"] --> SA
    RP --> CA

    classDef new fill:#ffd8a8,stroke:#e8590c,color:#1a1a1a
    class SA,P,N,RP new
```

- **ResBlock** には同じ行の音を直接加え、「今この瞬間」に鳴っている音をモデルに伝えます。
- **Self-Attention** は譜面の離れた部分どうしを参照し合い、リズムや繰り返しに一貫性を持たせます。
- **Cross-Attention** は前後の音楽を参照し、どこにノーツを置くかを決めます。
- **RoPE** は「行」を単位に位置を示します。これにより Attention がノーツと音の前後関係や距離を把握できます。

### 曲全体の生成

生成時は 384 行（32 拍）を 1 つのウィンドウとし、192 行ずつ進めます。ノイズ除去の各ステップで重なった部分の予測を加重平均するため、曲全体が同時に形になり、区間どうしが自然につながります。

---

## 🎮 プレイ用プログラム

モデルが生成するのは 1 枚の画像です。良い譜面かどうかは、音楽に合わせて実際に叩いてみないとわかりません。そこで、一から作った音楽ゲームを付属させました。もちろん osu! でも遊べます：

| 遊ぶ場所 | 操作方法 | 始め方 |
|---|---|---|
| **PC 版** | キーボードの `D` `F` `J` `K` | 生成した譜面は「プレイ」の曲リストに自動で並びます。難易度を選ぶだけで始められます |
| **Android アプリ** | 縦画面の 4 レーン、マルチタッチ | `.osz` をスマートフォンに送り、アプリで読み込みます |
| **osu!** | osu!mania 4K | `.osz` を osu! で開きます |

<img src="docs/images/phone-play.png" width="240" align="right" alt="スマートフォン版のプレイ画面">

PC 版とスマートフォン版は、同じプレイ用プログラムを使っています：

- **判定**：Perfect、Great、Good、Miss の 4 段階。終了後に精度、最大コンボ、平均誤差を表示します。
- **ロング**：始点と離すタイミングをそれぞれ判定します。少し早めに離しても大丈夫です。
- **調整できる設定**：ノーツの速さ、判定の広さ、判定ラインの高さ、音量、立体レーン。
- **遅延の調整**：拍に合わせて数回タップするだけで、スピーカーやイヤホンの遅延を測れます。
- **オートプレイ**：まずお手本を見てから、自分で遊べます。
- **ほかの譜面の読み込み**：このプロジェクトで生成したもの以外の osu!mania 4K の `.osz` も遊べます。

スマートフォン版は、タッチ操作に合わせて調整しています：

- 指を滑らせてもノーツを取れるので、1 つずつタップする必要はありません。
- レーンの境目を押したときは、どちらのノーツかを自動で判断します。

プログラムに曲は入っていません。画面は繁体字中国語、日本語、英語に対応しています。

<br clear="right">

---

## 🚀 ダウンロードと使い方

ファイルは [Releases](../../releases) ページにあります。お使いの環境に合わせて選んでください：

| バージョン | ファイル | 対象 |
|---|---|---|
| **Windows CPU 版** | `OSU-Mania-PLAYER-CPU.zip` | NVIDIA のグラフィックボードがない PC。空き容量 3 GB |
| **Windows NVIDIA 版** | `OSU-Mania-PLAYER-NVIDIA-1.zip`<br>`OSU-Mania-PLAYER-NVIDIA-2.zip` | GTX 16 または RTX 20 シリーズ以降、ドライバー 580 以降、VRAM 4 GB 以上。空き容量 8 GB |
| **Android アプリ** | `OSU-Mania-PLAYER.apk` | Android 8.0 以降。生成した譜面を遊ぶためのアプリ |

PC 版には Windows 10 または 11（64 ビット）と 8 GB 以上のメモリが必要です。Python のインストールは不要で、曲がアップロードされることもありません。

### PC 版：譜面を生成する

1. ZIP ファイルをすべて展開します。**NVIDIA 版は 2 つのファイルを両方ダウンロードし、同じ場所に展開してください**（例：どちらも `D:\OSU-Mania-PLAYER`）。中身は自動的に 1 つにまとまります。
2. `OSU-Mania-PLAYER.exe` を開き、「譜面生成」の画面に曲をドラッグします。
3. 検出された拍を確認し、「譜面生成」を押します。
4. 完成したら、プレビューを見る、そのまま遊ぶ、または `output_map` フォルダーから `.osz` を取り出すことができます。

<div align="center">
<img src="docs/images/desktop-preview.png" width="720" alt="生成した譜面のプレビュー">
</div>

> [!NOTE]
> このプログラムにはデジタル署名がないため、「Windows によって PC が保護されました」と表示されることがあります。このページから入手したファイルであることを確認し、「詳細情報」→「実行」を選んでください。「スマート アプリ コントロール」が有効な PC では完全にブロックされるので、別の PC を使ってください。

### スマートフォン版：譜面を遊ぶ

1. スマートフォンで APK を開いてインストールします。提供元不明のアプリを許可するか確認されます。
2. PC で生成した `.osz` をスマートフォンに送ります。
3. アプリを開き、「.osz を読み込む」を選ぶと遊べます。

### osu! に読み込む

osu! をインストールした PC で `.osz` を開くと、自動的に読み込まれます。譜面は osu!mania モードの選曲画面に表示され、osu! のエディターで編集することもできます。

---

## ⚙️ ソースコードから実行する

開発環境は Windows 11、Python 3.12、Node.js 24、RTX 4080 SUPER です。モデルの重みは [Git LFS](https://git-lfs.com/) で管理しているため、clone の前にインストールしてください。[FFmpeg](https://ffmpeg.org/) も必要で、PATH に追加しておきます。

```bash
git lfs install
git clone https://github.com/HibikiDad/osu-mania-beatmap-diffusion-generator.git
cd osu-mania-beatmap-diffusion-generator

conda create -n MIR_Final_Project python=3.12
conda activate MIR_Final_Project
pip install torch==2.12.0 --index-url https://download.pytorch.org/whl/cu130
pip install --no-deps -r model/portable/requirements.txt
```

MERT と拍検出のモデルは、初回の実行時に自動でダウンロードされます。

### 譜面を生成する

```bash
python -X utf8 model/gui/main.py                              # PC 版の画面を開く
python -X utf8 model/make_osz.py song.mp3                     # コマンドライン：ノーマルとハードを生成 → output_map/
python -X utf8 model/make_osz.py song.mp3 --bpm 138 --offset 1400   # 固定 BPM と最初の拍（ミリ秒）を手動で指定
```

Anaconda がユーザーフォルダーの `anaconda3` にある場合は、`開啟電腦版.bat` をダブルクリックしても起動できます。

### 再学習

学習には bf16 に対応した NVIDIA のグラフィックボード（RTX 30 シリーズ以降）が必要です。データセットは配布していません。譜面を自分で用意し、次のように配置してください。

**1. データセットを配置する**

プロジェクトのフォルダーに `Dataset/Raw_Beatmaps_Dataset/` を作り、譜面パックごとに 1 つのフォルダーを置きます。

```
osu-mania-beatmap-diffusion-generator/
└── Dataset/
    └── Raw_Beatmaps_Dataset/
        ├── 曲 A/                 # フォルダー名は自由
        │   ├── audio.mp3         # 譜面が使う音源。ファイル名は変えない
        │   ├── xxx [Normal].osu
        │   └── xxx [Hard].osu
        └── 曲 B/
            └── ...
```

- 譜面は [osu! 公式サイト](https://osu.ppy.sh/beatmapsets?m=3)からダウンロードできます（ログインが必要）。`.osz` の中身は ZIP なので、拡張子を `.zip` に変えれば展開できます。
- `.osu` は曲のフォルダーの直下に置いてください。さらに下の階層に入れると読み込まれません。
- 使われるのは osu!mania 4K の譜面だけです。ほかのモード、音源のない譜面、ノーツの 10% 超が 1/12 拍に合わない譜面は自動で除外されるため、事前に取り除く必要はありません。
- 画像、動画、効果音のファイルは使わないので、削除してもかまいません。
- 約 5% の曲が自動で検証用になるため、自分で分ける必要はありません。曲が少ないと検証用が 1 曲もない場合があるので、100 曲以上を目安にしてください。このプロジェクトでは 964 譜面を使いました。
- データセットを別の場所に置く場合は、環境変数 `AI_MANIA_DATASET` にその `Dataset` フォルダーのパスを設定します。

**2. 前処理と学習**

```bash
pip install matplotlib
python -X utf8 model/prepare.py                               # 前処理 → model/cache/（このプロジェクトのデータで約 10 GB）
python -X utf8 model/train.py --name v2 --steps 40000         # RTX 4080 SUPER で約 2 時間
```

どちらも中断したあと、同じコマンドで続きから再開できます。データセットを入れ替えるときは、先に `model/cache/` を削除してから前処理をやり直してください。

**3. 新しいモデルを使う**

学習結果は `model/runs/v2/best.pt` に保存されます。生成時に読み込むのは常に `model/runs/v1/best.pt` なので、元のファイルをバックアップしてから、新しいファイルで置き換えてください。

### ビルド

```bash
cd app
npm ci
npm run build:desktop        # PC 版の画面 → model/gui/web/
npm run apk:public           # 曲を含まない APK。JDK 21 と Android SDK が必要（JAVA_HOME、ANDROID_HOME）

cd ..
python -X utf8 model/build_portable.py cpu       # インストール不要版 → dist/
python -X utf8 model/build_portable.py nvidia
```

### テスト

```bash
python -X utf8 -m unittest discover -s model/tests
cd app && npm test
```

---

## 📁 プロジェクトの構成

```
osu-mania-beatmap-diffusion-generator/
├── Dataset/                  # 学習用のデータセット（各自で用意）
├── model/
│   ├── unet.py               # ⭐ 拡散 U-Net
│   ├── diffusion.py          # ノイズスケジュール、学習目標、サンプリング
│   ├── features.py           # MERT と Mel の特徴量を各行の時刻で取り出す
│   ├── beats.py              # 拍の検出（テンポの変化に対応）
│   ├── chart.py              # .osu の解析、グリッドと譜面の行列
│   ├── generate.py           # 曲全体の生成
│   ├── make_osz.py           # 曲 → .osz
│   ├── prepare.py / train.py # 前処理と学習
│   ├── runs/v1/best.pt       # 学習済みの重み（Git LFS、CC BY-NC 4.0）
│   ├── gui/                  # PC 版のサーバーとウィンドウ
│   ├── portable/             # インストール不要版の起動プログラムと説明書
│   └── build_portable.py     # インストール不要版の作成
├── app/
│   ├── src/                  # プレイ画面（TypeScript ＋ Canvas）。スマートフォン版と PC 版で共用
│   └── android/              # Android プロジェクト（Capacitor）
└── docs/images/              # このページの画像
```

---

## 📊 データセットと学習

- osu!mania の譜面ファイル 1235 個のうち、4K の 964 譜面（音源 795 個）を使用しました。そのうち 127 譜面は実際にテンポが変化します。
- 譜面の難易度はすべて 1.7★～2.5★、曲の長さは 80～300 秒です。
- 曲単位で学習用 914 譜面と検証用 50 譜面に分けたため、同じ曲の別譜面が両方に入ることはありません。
- 40000 ステップ学習し、検証 loss が最も低かった 22000 ステップ目の重みを採用しました。

学習と推論の主な設定：

| 項目 | 設定 |
|---|---|
| U-Net のチャンネル数 | 96 / 128 / 192 / 256 |
| 条件の次元 | 音声 192、embedding 384、Attention の head あたり 32 次元 |
| バッチ | 32 区間、1 区間 32 拍（384 行） |
| 最適化 | AdamW、学習率 2e-4、weight decay 0.02、betas (0.9, 0.99) |
| 学習率スケジュール | 最初の 1000 ステップは線形 warmup、その後 cosine で 2% まで下げる |
| 学習の安定化 | 勾配クリッピング 1.0、EMA 0.9995、dropout 0.1、bf16 混合精度 |
| 拡散 | v-prediction、cosine スケジュール、self-conditioning（50%） |
| 条件のドロップ | 音声 10%、密度とロングノーツ比率 約 20%（classifier-free guidance 用）、小節内の拍位置 15% |
| データ拡張 | 左右反転 50%、時間のゆらぎ（標準偏差 4 ms） |
| 推論 | 50 ステップ（CPU は 16 ステップ）、guidance 1.5、384 行のウィンドウを 192 行ずつ進める |
| 学習速度 | RTX 4080 SUPER で約 5.4 ステップ/秒、VRAM 約 4.9 GB、40000 ステップで約 2 時間 |

譜面と曲の著作権はそれぞれの作者にあるため、データセットと音源はリポジトリに含めていません。

---

## ⚠️ 制限と注意点

- **テンポが変わる曲の拍検出**：テンポが変わる 109 曲では約 70%、固定 BPM の 80 曲では 97% が、そのまま使える結果でした。テンポの自由なピアノ曲やクラシックは失敗しやすいため、「拍の調整」で直してください。
- **難易度の範囲**：ノーツ密度の指定が効くのは毎秒約 4.5～7 ノーツです。学習データにこれより簡単な譜面がほとんどないため、初心者向けの難易度は生成できません。
- **グラフィックボード**：実機で確認したのは RTX 4080 SUPER と RTX 4070 Ti SUPER です。対応するものがない場合は自動で CPU に切り替わります。
- **対応環境**：PC 版は Windows のみです。スマートフォン版はプレイ専用で、生成は PC で行います。
- **非商用利用**：譜面の生成には MERT とこのプロジェクトの学習済みの重みが必要で、どちらも CC BY-NC 4.0 のため、非商用目的でのみ利用できます。詳しくは下の「ライセンス」をご覧ください。

---

## 👥 作者と謝辞

| 大学 | 学籍番号 | GitHub |
|---|---|---|
| 国立清華大学（台湾） | 114061537 | [HibikiDad](https://github.com/HibikiDad) |

**元のプロジェクト**：[osu-mania-beatmap-generator](https://github.com/HibikiDad/osu-mania-beatmap-generator)。国立清華大学「音楽情報検索」TEAM 20、メンバーは 114062634 唐利樺、114061537 HibikiDad、114064528 呂芳廷。

**使用しているモデル、フォント、プログラム**：

| 名称 | 用途 | ライセンス |
|---|---|---|
| [MERT-v1-95M](https://huggingface.co/m-a-p/MERT-v1-95M) | 音楽特徴量 | CC BY-NC 4.0 |
| [Beat This!](https://github.com/CPJKU/beat_this) | 拍の検出 | MIT |
| [Cubic 11](https://github.com/ACh-K/Cubic-11)、[Press Start 2P](https://fonts.google.com/specimen/Press+Start+2P) | 画面のフォント | SIL OFL 1.1 |
| [FFmpeg](https://ffmpeg.org/) | 音声の読み込みと変換 | LGPL（インストール不要版に同梱のもの） |

[osu!](https://osu.ppy.sh/) とすべての譜面作者に感謝します。このプロジェクトは osu! 公式とは関係ありません。

---

## 📄 ライセンス

| 対象 | ライセンス | 説明 |
|---|---|---|
| ソースコード | [MIT](LICENSE) | 自由に利用、改変、再配布できます。著作権表示とライセンス文を残してください |
| 学習済みの重み `best.pt`（インストール不要版では `chart.pt`） | [CC BY-NC 4.0](model/runs/v1/LICENSE) | 出典の表示が必要で、商用利用はできません |
| その他のモデル、フォント、プログラム | 上の表にある各ライセンス | |

ソースコード自体は MIT ですが、MERT やこのプロジェクトの重みと組み合わせて使う場合は、非商用目的に限られます。
