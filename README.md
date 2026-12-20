<div align="center">

# 🎹 osu!mania Beatmap Diffusion Generator

**把譜面當成一張圖，用擴散模型從音樂「生圖」，生成可以遊玩的 osu!mania 4K 譜面**

**繁體中文** | [日本語](README.ja.md) | [English](README.en.md)

國立政治大學「生成式AI:文字與圖像生成的原理與實務」期末專案<br>
Generative AI: Text and Image Synthesis Principles and Practice (NCCU)

作者：國立清華大學 114061537 HibikiDad

<img src="docs/images/logo.png" width="720" alt="OSU! MANIA — Beatmap Diffusion AI Generator">

</div>

---

## 📖 專案簡介

這個專案的核心是**用擴散模型生「圖」**：把節奏遊戲的譜面當成一張圖片，用「生圖 AI」的方法生成。模型從一張純雜訊開始，一邊參考音樂一邊去除雜訊，最後得到一張可以玩的 osu!mania 4K（4 個按鍵）譜面。

為了讓生成的「圖」能馬上玩到，專案另外附上自製的[遊玩程式](#-遊玩程式)，電腦與 Android 手機都能用。輸出是標準的 `.osz` 檔，也可以直接匯入 [osu!](https://osu.ppy.sh/) 遊玩。

它改進自 [osu-mania-beatmap-generator](https://github.com/HibikiDad/osu-mania-beatmap-generator)，也就是國立清華大學「音樂資訊檢索（MIR）」課程 TEAM 20 的期末專題。兩個版本都使用 MERT 音樂特徵與條件式擴散 U-Net，這個版本重新設計了模型架構，也重新訓練，並做成不需要寫程式就能使用的電腦版與手機 app。

---

## ✨ 改進的點

| | 原版 | 這個版本 |
|---|---|---|
| **BPM** | 只支援固定 BPM，BPM 與起始時間要手動填寫 | 自動偵測節拍，支援中途變速的歌曲 |
| **Attention** | 只有 2 層 Cross-Attention，沒有位置編碼 | U-Net 每個解析度都有 Self-Attention 與 Cross-Attention（共 17 組），並加上 RoPE 位置編碼 |
| **音樂特徵** | MERT 最後一層 | MERT 4 層＋Mel 頻譜＋拍點位置，逐列對齊譜面 |
| **下採樣** | 96 → 48 → 24 列 | 依音樂單位：1/12 → 1/4 → 1/2 → 1 拍 |
| **擴散方法** | 線性排程、預測雜訊，1000 步 | Cosine 排程、v-prediction、self-conditioning、classifier-free guidance，50 步（CPU 為 16 步） |
| **整首歌** | 每 8 拍各自生成，再拼接 | 整首歌是同一張圖，重疊的視窗一起去噪，段落前後連貫 |
| **可調整的項目** | 無 | 音符密度（難度）與長按比例 |
| **訓練資料** | 707 張譜面，排除變速歌曲，沒有驗證集 | 964 張譜面，包含變速歌曲，依歌曲切分驗證集 |
| **模型大小** | 584 萬參數 | 3290 萬參數 |
| **使用方式** | Jupyter Notebook，輸出 `.osu` | 電腦版、免安裝版與 Android app，輸出 `.osz` |

---

## 🧠 運作原理

### 整體流程

橘色是這個版本新增或重新設計的部分。

```mermaid
flowchart LR
    A["🎵 歌曲<br/>mp3, m4a, wav, flac…"] --> B["節拍偵測<br/>Beat This! ＋ Viterbi"]
    A --> C["音樂特徵<br/>MERT 4 層 ＋ Mel"]
    B --> D["1/12 拍的格線<br/>每一列有自己的時間"]
    D --> E["依每一列的時間<br/>取出音樂特徵"]
    C --> E
    E --> F["擴散 U-Net<br/>純雜訊 → 譜面"]
    S["難度與長按比例"] --> F
    F --> G["📦 .osz"]
    G --> H["💻 電腦版遊玩"]
    G --> I["📱 手機 app 遊玩"]
    G --> J["🎮 匯入 osu!"]

    classDef new fill:#ffd8a8,stroke:#e8590c,color:#1a1a1a
    class B,C,D,E,F,S,H,I new
```

變速歌曲的處理方式，是讓格線的每一列記錄自己的時間。不論 BPM 怎麼變，模型看到的都是「第幾拍的第幾格」，所以變速歌曲可以和一般歌曲一起訓練。

### 把譜面當成圖片

- **高度是時間**：每一拍切成 12 列，一列是 1/12 拍。
- **寬度是軌道**：4K 共 4 欄，對應 4 個按鍵。
- **顏色是類別**：每一格是「空白」「點按或長按的開頭」「長按的持續」其中之一，以 3 個通道表示，就像圖片的 RGB。

下圖是去噪到第 41 步（共 50 步）的樣子。整首歌由左往右排列，每一直條由下往上，音符正從雜訊中浮現：

<div align="center">
<img src="docs/images/desktop-diffusion.png" width="720" alt="生成途中的擴散過程">
</div>

### U-Net 架構

```mermaid
%%{init: {"flowchart": {"rankSpacing": 28, "nodeSpacing": 40, "subGraphTitleMargin": {"top": 4, "bottom": 22}}}}%%
flowchart TB
    X["加噪譜面 ＋ 上次的預測<br/>6 通道 × 384 列 × 4 軌"] --> E1

    subgraph ENC["編碼器"]
        E1["1/12 拍｜384 列｜96 通道<br/>2 × (ResBlock + Attn)"]
        E2["1/4 拍｜128 列｜128 通道<br/>2 × (ResBlock + Attn)"]
        E3["1/2 拍｜64 列｜192 通道<br/>2 × (ResBlock + Attn)"]
        E4["1 拍｜32 列｜256 通道<br/>2 × (ResBlock + Attn)"]
        E1 -- "÷3" --> E2 -- "÷2" --> E3 -- "÷2" --> E4
    end

    E4 --> M["Bottleneck｜256 通道<br/>Res + Attn + Res"]
    M --> D4

    subgraph DEC["解碼器"]
        D4["1 拍｜32 列｜256 通道<br/>2 × (ResBlock + Attn)"]
        D3["1/2 拍｜64 列｜192 通道<br/>2 × (ResBlock + Attn)"]
        D2["1/4 拍｜128 列｜128 通道<br/>2 × (ResBlock + Attn)"]
        D1["1/12 拍｜384 列｜96 通道<br/>2 × (ResBlock + Attn)"]
        D4 -- "×2" --> D3 -- "×2" --> D2 -- "×3" --> D1
    end

    E1 -. "skip" .-> D1
    E2 -. "skip" .-> D2
    E3 -. "skip" .-> D3
    E4 -. "skip" .-> D4
    D1 --> Y["預測 v<br/>3 通道 × 384 列 × 4 軌"]

    classDef new fill:#ffd8a8,stroke:#e8590c,color:#1a1a1a
    class E1,E2,E3,E4,M,D1,D2,D3,D4 new
```

下採樣只縮短時間，4 個軌道始終保持分開。每一組「ResBlock ＋ Attention」的內容如下：

```mermaid
flowchart LR
    H["譜面特徵"] --> R["ResBlock"]
    R --> SA["Self-Attention<br/>譜面看譜面"]
    SA --> CA["Cross-Attention<br/>譜面看音樂"]
    CA --> P["MLP"] --> O["輸出"]

    N["同一列的聲音"] --> R
    T["時間步、密度、長按比例"] --> R
    T --> SA
    T --> CA
    T --> P
    AU["整段的音樂特徵"] --> CA
    RP["RoPE 位置編碼"] --> SA
    RP --> CA

    classDef new fill:#ffd8a8,stroke:#e8590c,color:#1a1a1a
    class SA,P,N,RP new
```

- **ResBlock** 直接加入同一列的聲音，告訴模型「這一刻」有什麼聲音。
- **Self-Attention** 讓譜面的不同段落互相參考，排列才會有前後一致的節奏與重複的段落。
- **Cross-Attention** 讓譜面參考前後的音樂，決定哪裡該放音符。
- **RoPE** 以「列」為單位標示位置，Attention 才知道音符與聲音的先後與距離。

### 生成整首歌

生成時以 384 列（32 拍）為一個視窗，每次前進 192 列。每個去噪步驟都會把重疊處的預測加權平均，因此整首歌是一起成形的，段落之間能自然銜接。

---

## 🎮 遊玩程式

模型生成的是一張圖，要配上音樂打打看，才知道它是不是一張好譜面。所以專案附上一個從頭製作的節奏遊戲，也保留了直接到 osu! 遊玩的方式：

| 在哪裡玩 | 操作方式 | 怎麼開始 |
|---|---|---|
| **電腦版** | 鍵盤 `D` `F` `J` `K` | 生成的譜面會自動出現在「遊玩」的歌單裡，選一個難度就能開始 |
| **Android app** | 直式 4 軌，多指觸控 | 把 `.osz` 傳到手機，用 app 匯入 |
| **osu!** | osu!mania 4K | 直接用 osu! 開啟 `.osz` |

<img src="docs/images/phone-play.png" width="240" align="right" alt="手機版遊玩畫面">

電腦版與手機版共用同一套遊玩程式：

- **判定**：分成 Perfect、Great、Good、Miss，結束後顯示準確率、最大連擊與平均誤差。
- **長按**：開頭與放開的時機各算一次判定，可以稍微提早放開。
- **可調整的設定**：流速、判定寬鬆度、判定線高度、音量與立體軌道。
- **延遲校正**：跟著節拍點幾下，就能測出喇叭或耳機的延遲。
- **自動演奏**：先看程式示範，再自己打。
- **匯入其他譜面**：除了本專案生成的，也能玩其他 osu!mania 4K 的 `.osz`。

手機版另外針對觸控調整：

- 手指滑過音符也算打中，不必每一顆都點。
- 按在兩軌的縫隙時，會自動判斷要打哪一顆。

程式不含任何歌曲，介面有繁體中文、日文與英文。

<br clear="right">

---

## 🚀 下載與使用

檔案放在 [Releases](../../releases) 頁面，依照電腦選擇版本：

| 版本 | 檔案 | 適用 |
|---|---|---|
| **Windows CPU 版** | `OSU-Mania-PLAYER-CPU.zip` | 沒有 NVIDIA 顯示卡的電腦。硬碟空間 3 GB |
| **Windows NVIDIA 版** | `OSU-Mania-PLAYER-NVIDIA-1.zip`<br>`OSU-Mania-PLAYER-NVIDIA-2.zip` | GTX 16 或 RTX 20 系列以上，驅動程式 580 以上，顯示記憶體 4 GB 以上。硬碟空間 8 GB |
| **Android app** | `OSU-Mania-PLAYER.apk` | Android 8.0 以上，用來遊玩生成好的譜面 |

電腦版需要 Windows 10 或 11（64 位元）與 8 GB 以上的記憶體，不必安裝 Python，也不會上傳歌曲。

### 電腦版：生成譜面

1. 把壓縮檔全部解壓縮。**NVIDIA 版的兩個檔案都要下載，並解壓縮到同一個位置**（例如都填 `D:\OSU-Mania-PLAYER`），兩邊的內容會自動合併。
2. 開啟 `OSU-Mania-PLAYER.exe`，選「生成譜面」，把歌曲拖進視窗。
3. 確認偵測到的節拍，按「生成譜面」。
4. 完成後可以預覽、直接遊玩，或到 `output_map` 資料夾拿 `.osz` 檔。

<div align="center">
<img src="docs/images/desktop-preview.png" width="720" alt="生成完成後的譜面預覽">
</div>

> [!NOTE]
> 程式沒有數位簽章，Windows 可能會顯示「Windows 已保護您的電腦」。確認檔案來自本頁後，按「其他資訊」→「仍要執行」。如果電腦開啟了「智慧型應用程式控制」，程式會被直接擋下，請改用另一台電腦。

### 手機版：遊玩譜面

1. 在手機上開啟 APK 並安裝。系統會詢問是否允許安裝來源不明的應用程式。
2. 把電腦生成的 `.osz` 傳到手機。
3. 開啟 app，選「匯入 .osz」，就能開始遊玩。

### 匯入 osu!

在裝有 osu! 的電腦上直接開啟 `.osz`，就會自動匯入。譜面會出現在 osu!mania 模式的選歌畫面，也可以用 osu! 的編輯器繼續修改。

---

## ⚙️ 從原始碼執行

開發環境為 Windows 11、Python 3.12、Node.js 24、RTX 4080 SUPER。模型權重以 [Git LFS](https://git-lfs.com/) 儲存，clone 之前要先安裝；另外也需要 [FFmpeg](https://ffmpeg.org/) 並加入 PATH。

```bash
git lfs install
git clone https://github.com/HibikiDad/osu-mania-beatmap-diffusion-generator.git
cd osu-mania-beatmap-diffusion-generator

conda create -n MIR_Final_Project python=3.12
conda activate MIR_Final_Project
pip install torch==2.12.0 --index-url https://download.pytorch.org/whl/cu130
pip install --no-deps -r model/portable/requirements.txt
```

MERT 與節拍偵測的模型會在第一次執行時自動下載。

### 生成譜面

```bash
python -X utf8 model/gui/main.py                              # 電腦版介面
python -X utf8 model/make_osz.py 歌曲.mp3                     # 命令列：生成普通與困難 → output_map/
python -X utf8 model/make_osz.py 歌曲.mp3 --bpm 138 --offset 1400   # 手動指定固定 BPM 與第一拍（毫秒）
```

如果 Anaconda 安裝在使用者資料夾的 `anaconda3`，也可以直接雙擊 `開啟電腦版.bat`。

### 重新訓練

訓練需要支援 bf16 的 NVIDIA 顯示卡（RTX 30 系列以上）。專案不提供資料集，請自行準備譜面，再依下面的方式擺放。

**1. 擺放資料集**

在專案資料夾裡建立 `Dataset/Raw_Beatmaps_Dataset/`，一個譜面包放一個資料夾：

```
osu-mania-beatmap-diffusion-generator/
└── Dataset/
    └── Raw_Beatmaps_Dataset/
        ├── 歌曲 A/               # 資料夾名稱不限
        │   ├── audio.mp3         # 譜面使用的音檔，檔名不要改
        │   ├── xxx [Normal].osu
        │   └── xxx [Hard].osu
        └── 歌曲 B/
            └── ...
```

- 譜面可以到 [osu! 官網](https://osu.ppy.sh/beatmapsets?m=3)下載（需要登入）。`.osz` 就是 ZIP 檔，把副檔名改成 `.zip` 再解壓縮即可。
- `.osu` 要直接放在歌曲的資料夾裡，再多一層就讀不到。
- 只會使用 osu!mania 4K 的譜面。其他模式、缺少音檔，或超過 10% 的音符對不上 1/12 拍的譜面會自動略過，不用先挑掉。
- 圖片、影片和音效檔用不到，可以刪除。
- 約 5% 的歌曲會自動分到驗證集，不用自己分。歌曲太少時可能分不出驗證集，建議至少 100 首；本專案使用了 964 張譜面。
- 資料集放在別的位置時，把環境變數 `AI_MANIA_DATASET` 設成那個 `Dataset` 資料夾的路徑。

**2. 前處理與訓練**

```bash
pip install matplotlib
python -X utf8 model/prepare.py                               # 前處理 → model/cache/（本專案的資料約 10 GB）
python -X utf8 model/train.py --name v2 --steps 40000         # RTX 4080 SUPER 約 2 小時
```

兩個步驟中斷後都可以用同樣的指令接續。更換資料集時，要先刪除 `model/cache/` 再重新前處理。

**3. 使用新的模型**

訓練結果在 `model/runs/v2/best.pt`。生成時固定讀取 `model/runs/v1/best.pt`，所以先備份原本的檔案，再把新的複製過去取代它。

### 編譯

```bash
cd app
npm ci
npm run build:desktop        # 電腦版介面 → model/gui/web/
npm run apk:public           # 不含歌曲的 APK，需要 JDK 21 與 Android SDK（JAVA_HOME、ANDROID_HOME）

cd ..
python -X utf8 model/build_portable.py cpu       # 免安裝版 → dist/
python -X utf8 model/build_portable.py nvidia
```

### 測試

```bash
python -X utf8 -m unittest discover -s model/tests
cd app && npm test
```

---

## 📁 專案結構

```
osu-mania-beatmap-diffusion-generator/
├── Dataset/                  # 訓練用的資料集，要自行準備
├── model/
│   ├── unet.py               # ⭐ 擴散 U-Net
│   ├── diffusion.py          # 擴散排程、訓練目標、取樣
│   ├── features.py           # MERT 與 Mel 特徵，依每一列的時間取樣
│   ├── beats.py              # 節拍偵測，支援變速
│   ├── chart.py              # .osu 解析、格線與譜面矩陣
│   ├── generate.py           # 整首歌生成
│   ├── make_osz.py           # 歌曲 → .osz
│   ├── prepare.py / train.py # 前處理與訓練
│   ├── runs/v1/best.pt       # 訓練好的權重（Git LFS，CC BY-NC 4.0）
│   ├── gui/                  # 電腦版的後端與視窗
│   ├── portable/             # 免安裝版的啟動程式與說明
│   └── build_portable.py     # 製作免安裝版
├── app/
│   ├── src/                  # 遊玩程式（TypeScript ＋ Canvas），手機與電腦版共用
│   └── android/              # Android 專案（Capacitor）
└── docs/images/              # 本頁的圖片
```

---

## 📊 資料集與訓練

- 從 1235 個 osu!mania 譜面檔中，使用 964 張 4K 譜面，共 795 個音檔，其中 127 張實際有速度變化。
- 譜面難度都在 1.7★～2.5★ 之間，歌曲長度 80～300 秒。
- 以歌曲為單位切分：訓練 914 張、驗證 50 張，同一首歌的不同譜面不會同時出現在兩邊。
- 訓練 40000 步，採用驗證 loss 最低的第 22000 步。

訓練與推論的主要設定：

| 項目 | 設定 |
|---|---|
| U-Net 通道數 | 96 / 128 / 192 / 256 |
| 條件維度 | 音訊 192、embedding 384，注意力每個 head 32 維 |
| 批次 | 32 個片段，每段 32 拍（384 列） |
| 最佳化 | AdamW，學習率 2e-4，weight decay 0.02，betas (0.9, 0.99) |
| 學習率排程 | 前 1000 步線性 warmup，之後以 cosine 降到 2% |
| 穩定訓練 | 梯度裁剪 1.0、EMA 0.9995、dropout 0.1、bf16 混合精度 |
| 擴散 | v-prediction、cosine 排程、self-conditioning（50%） |
| 條件丟棄 | 音訊 10%、密度與長按比例約 20%（供 classifier-free guidance）、小節內第幾拍 15% |
| 資料增強 | 左右鏡像 50%、時間抖動（標準差 4 ms） |
| 推論 | 50 步（CPU 16 步）、guidance 1.5，視窗 384 列、每次前進 192 列 |
| 訓練速度 | RTX 4080 SUPER 約 5.4 步/秒、顯存約 4.9 GB，40000 步約 2 小時 |

譜面與歌曲的著作權屬於原作者，因此版本庫不包含資料集與音檔。

---

## ⚠️ 限制與注意事項

- **變速歌曲的節拍偵測**：測試的 109 首變速歌曲中，約 70% 可以直接使用；固定 BPM 的 80 首則是 97%。速度自由的鋼琴曲、古典曲較容易失敗，可以在「節拍校正」手動修改。
- **難度範圍**：音符密度在每秒約 4.5～7 顆之間有效。訓練資料幾乎沒有更簡單的譜面，所以生成不出適合新手的難度。
- **顯示卡**：實際測試過 RTX 4080 SUPER 與 RTX 4070 Ti SUPER。沒有合適的顯示卡時會自動改用 CPU。
- **平台**：電腦版只支援 Windows。手機版只負責遊玩，生成要在電腦上進行。
- **非商業使用**：生成譜面要用到 MERT 與本專案的模型權重，兩者都是 CC BY-NC 4.0，所以只能用於非商業用途。詳見下方的「授權」。

---

## 👥 作者與致謝

| 學校 | 學號 | GitHub |
|---|---|---|
| 國立清華大學 | 114061537 | [HibikiDad](https://github.com/HibikiDad) |

**原版專案**：[osu-mania-beatmap-generator](https://github.com/HibikiDad/osu-mania-beatmap-generator)，國立清華大學「音樂資訊檢索」課程 TEAM 20，成員為 114062634 唐利樺、114061537 HibikiDad、114064528 呂芳廷。

**使用的模型、字型與程式**：

| 名稱 | 用途 | 授權 |
|---|---|---|
| [MERT-v1-95M](https://huggingface.co/m-a-p/MERT-v1-95M) | 音樂特徵 | CC BY-NC 4.0 |
| [Beat This!](https://github.com/CPJKU/beat_this) | 節拍偵測 | MIT |
| [Cubic 11](https://github.com/ACh-K/Cubic-11)、[Press Start 2P](https://fonts.google.com/specimen/Press+Start+2P) | 介面字型 | SIL OFL 1.1 |
| [FFmpeg](https://ffmpeg.org/) | 讀取與轉換音檔 | LGPL（免安裝版內附的版本） |

感謝 [osu!](https://osu.ppy.sh/) 與所有譜面作者。本專案與 osu! 官方沒有關聯。

---

## 📄 授權

| 範圍 | 授權 | 說明 |
|---|---|---|
| 程式碼 | [MIT](LICENSE) | 可以自由使用、修改與散布，要保留作者名稱與授權文字 |
| 訓練好的模型權重 `best.pt`（免安裝版裡的 `chart.pt`） | [CC BY-NC 4.0](model/runs/v1/LICENSE) | 要標示出處，不可商業使用 |
| 其他模型、字型與程式 | 依上表各自的授權 | |

程式碼本身是 MIT，但搭配 MERT 或本專案的權重使用時，仍然只能用於非商業用途。
