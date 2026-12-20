<div align="center">

# 🎹 osu!mania Beatmap Diffusion Generator

**A beatmap is an image: a diffusion model "paints" playable osu!mania 4K beatmaps from music**

[繁體中文](README.md) | [日本語](README.ja.md) | **English**

Final project for "Generative AI: Text and Image Synthesis Principles and Practice"<br>
(生成式AI:文字與圖像生成的原理與實務), National Chengchi University (NCCU), Taiwan

Author: HibikiDad (114061537), National Tsing Hua University, Taiwan

<img src="docs/images/logo.png" width="720" alt="OSU! MANIA — Beatmap Diffusion AI Generator">

</div>

---

## 📖 Overview

At its core, this project is about **generating images with a diffusion model**. It treats a rhythm game beatmap as an image and generates it the way image models do. The model starts from pure noise, removes the noise step by step while listening to the music, and ends with a playable osu!mania 4K (four-key) beatmap.

So that you can play the generated "image" right away, the project also comes with its own [player](#-the-player) for PC and Android phones. The output is a standard `.osz` file, so you can import it straight into [osu!](https://osu.ppy.sh/) as well.

The project improves on [osu-mania-beatmap-generator](https://github.com/HibikiDad/osu-mania-beatmap-generator), the final project of TEAM 20 in the Music Information Retrieval (MIR) course at National Tsing Hua University, Taiwan. Both versions use MERT music features and a conditional diffusion U-Net. This version has a redesigned and retrained model, and comes as a desktop app and a phone app that need no programming to use.

---

## ✨ What Improved

| | Original | This version |
|---|---|---|
| **BPM** | Fixed BPM only, with BPM and start time entered by hand | Detects beats automatically and supports songs that change tempo |
| **Attention** | Only 2 cross-attention layers, without positional encoding | Self-attention and cross-attention at every U-Net resolution (17 blocks in total), with RoPE positional encoding |
| **Music features** | Last MERT layer | 4 MERT layers, a Mel spectrogram and beat positions, aligned with each row of the beatmap |
| **Downsampling** | 96 → 48 → 24 rows | Follows musical units: 1/12 → 1/4 → 1/2 → 1 beat |
| **Diffusion** | Linear schedule, noise prediction, 1000 steps | Cosine schedule, v-prediction, self-conditioning, classifier-free guidance, 50 steps (16 on CPU) |
| **Whole songs** | Generates every 8 beats separately, then joins them | Treats the song as one image and denoises overlapping windows together, so sections connect |
| **Controls** | None | Note density (difficulty) and share of holds |
| **Training data** | 707 beatmaps, no tempo changes, no validation set | 964 beatmaps including tempo changes, with a validation set split by song |
| **Model size** | 5.84 million parameters | 32.9 million parameters |
| **How to use it** | Jupyter Notebook, outputs `.osu` | Desktop app, portable build and Android app, outputs `.osz` |

---

## 🧠 How It Works

### Pipeline

Orange marks the parts that are new or redesigned in this version.

```mermaid
flowchart LR
    A["🎵 Song<br/>mp3, m4a, wav, flac…"] --> B["Beat detection<br/>Beat This! + Viterbi"]
    A --> C["Music features<br/>4 MERT layers + Mel"]
    B --> D["1/12-beat grid<br/>each row has its own time"]
    D --> E["Sample the features<br/>at the time of each row"]
    C --> E
    E --> F["Diffusion U-Net<br/>noise → beatmap"]
    S["Difficulty and<br/>share of holds"] --> F
    F --> G["📦 .osz"]
    G --> H["💻 Play on desktop"]
    G --> I["📱 Play on the phone"]
    G --> J["🎮 Import into osu!"]

    classDef new fill:#ffd8a8,stroke:#e8590c,color:#1a1a1a
    class B,C,D,E,F,S,H,I new
```

Tempo changes work because each row of the grid stores its own time. Whatever the BPM does, the model only sees "which slot of which beat", so songs with tempo changes can be trained together with all the others.

### A beatmap as an image

- **Height is time**: each beat is split into 12 rows, so one row is 1/12 of a beat.
- **Width is the lane**: 4K has 4 columns, one for each key.
- **Color is the type**: each cell is empty, a tap or the start of a hold, or the rest of a hold. These are stored in 3 channels, like the RGB of a picture.

The screenshot below shows step 41 of 50. The whole song runs from left to right, each column from bottom to top, and the notes are emerging from the noise:

<div align="center">
<img src="docs/images/desktop-diffusion.png" width="720" alt="The diffusion process during generation">
</div>

### U-Net architecture

```mermaid
%%{init: {"flowchart": {"rankSpacing": 28, "nodeSpacing": 40, "subGraphTitleMargin": {"top": 4, "bottom": 22}}}}%%
flowchart TB
    X["Noisy beatmap<br/>+ previous prediction<br/>6 ch × 384 rows × 4 lanes"] --> E1

    subgraph ENC["Encoder"]
        E1["1/12 beat, 384 rows, 96 ch<br/>2 × (ResBlock + Attn)"]
        E2["1/4 beat, 128 rows, 128 ch<br/>2 × (ResBlock + Attn)"]
        E3["1/2 beat, 64 rows, 192 ch<br/>2 × (ResBlock + Attn)"]
        E4["1 beat, 32 rows, 256 ch<br/>2 × (ResBlock + Attn)"]
        E1 -- "÷3" --> E2 -- "÷2" --> E3 -- "÷2" --> E4
    end

    E4 --> M["Bottleneck | 256 ch<br/>Res + Attn + Res"]
    M --> D4

    subgraph DEC["Decoder"]
        D4["1 beat, 32 rows, 256 ch<br/>2 × (ResBlock + Attn)"]
        D3["1/2 beat, 64 rows, 192 ch<br/>2 × (ResBlock + Attn)"]
        D2["1/4 beat, 128 rows, 128 ch<br/>2 × (ResBlock + Attn)"]
        D1["1/12 beat, 384 rows, 96 ch<br/>2 × (ResBlock + Attn)"]
        D4 -- "×2" --> D3 -- "×2" --> D2 -- "×3" --> D1
    end

    E1 -. "skip" .-> D1
    E2 -. "skip" .-> D2
    E3 -. "skip" .-> D3
    E4 -. "skip" .-> D4
    D1 --> Y["Predicted v<br/>3 ch × 384 rows × 4 lanes"]

    classDef new fill:#ffd8a8,stroke:#e8590c,color:#1a1a1a
    class E1,E2,E3,E4,M,D1,D2,D3,D4 new
```

Downsampling only shortens time, so the 4 lanes always stay separate. Each "ResBlock + Attention" pair looks like this inside:

```mermaid
flowchart LR
    H["Beatmap features"] --> R["ResBlock"]
    R --> SA["Self-attention<br/>beatmap looks at beatmap"]
    SA --> CA["Cross-attention<br/>beatmap looks at music"]
    CA --> P["MLP"] --> O["Output"]

    N["Sound of the same row"] --> R
    T["Timestep, density,<br/>share of holds"] --> R
    T --> SA
    T --> CA
    T --> P
    AU["Music features of<br/>the whole window"] --> CA
    RP["RoPE positional<br/>encoding"] --> SA
    RP --> CA

    classDef new fill:#ffd8a8,stroke:#e8590c,color:#1a1a1a
    class SA,P,N,RP new
```

- **ResBlock** adds the sound of the same row directly, telling the model what is playing at that moment.
- **Self-attention** lets distant parts of the beatmap refer to each other, which keeps rhythms and repeated patterns consistent.
- **Cross-attention** looks at the music before and after to decide where notes belong.
- **RoPE** marks positions in rows, so attention knows the order of notes and sounds and how far apart they are.

### Generating a whole song

Generation uses windows of 384 rows (32 beats) and moves forward 192 rows at a time. Every denoising step takes a weighted average of the predictions where windows overlap. The whole song therefore takes shape together, and its sections connect naturally.

---

## 🎮 The Player

The model produces an image, but the only way to tell whether it is a good beatmap is to play it along with the music. The project therefore includes a rhythm game built from scratch, and the beatmaps also work in osu! itself:

| Where | Controls | How to start |
|---|---|---|
| **Desktop app** | `D` `F` `J` `K` on the keyboard | Generated beatmaps appear in the song list under "Play". Pick a difficulty to start |
| **Android app** | Four vertical lanes with multi-touch | Send the `.osz` file to your phone and import it in the app |
| **osu!** | osu!mania 4K | Open the `.osz` file with osu! |

<img src="docs/images/phone-play.png" width="240" align="right" alt="Playing on a phone">

The desktop and phone apps share the same player:

- **Judgment**: Perfect, Great, Good and Miss, with accuracy, max combo and average timing error shown at the end.
- **Holds**: the start and the release are judged separately, and you can let go a little early.
- **Settings**: scroll speed, timing window, judgment line height, volume and 3D lanes.
- **Latency calibration**: tap along to a beat to measure the delay of your speakers or headphones.
- **Autoplay**: watch the beatmap being played before you try it.
- **Other beatmaps**: you can also play osu!mania 4K `.osz` files that were not made by this project.

The phone app is also tuned for touch:

- Sliding a finger across a note counts as a hit, so you do not have to tap every one.
- When you press the gap between two lanes, the app works out which note you meant.

No songs are included. The interface is available in Traditional Chinese, Japanese and English.

<br clear="right">

---

## 🚀 Download and Use

Files are on the [Releases](../../releases) page. Pick the one for your device:

| Version | Files | For |
|---|---|---|
| **Windows, CPU** | `OSU-Mania-PLAYER-CPU.zip` | PCs without an NVIDIA graphics card. 3 GB of disk space |
| **Windows, NVIDIA** | `OSU-Mania-PLAYER-NVIDIA-1.zip`<br>`OSU-Mania-PLAYER-NVIDIA-2.zip` | GTX 16 or RTX 20 series and newer, driver 580 or later, at least 4 GB of VRAM. 8 GB of disk space |
| **Android app** | `OSU-Mania-PLAYER.apk` | Android 8.0 or later, for playing generated beatmaps |

The desktop app needs 64-bit Windows 10 or 11 and at least 8 GB of memory. You do not need to install Python, and your songs are never uploaded.

### Desktop: generate a beatmap

1. Extract everything from the zip. **For the NVIDIA version, download both files and extract them to the same location** (for example, `D:\OSU-Mania-PLAYER` for both). Their contents merge automatically.
2. Open `OSU-Mania-PLAYER.exe`, go to "Generate", and drag a song into the window.
3. Check the detected beat and press "Generate".
4. When it is done, watch the preview, play it right away, or take the `.osz` file from the `output_map` folder.

<div align="center">
<img src="docs/images/desktop-preview.png" width="720" alt="Preview of a finished beatmap">
</div>

> [!NOTE]
> The program has no digital signature, so Windows may show "Windows protected your PC". After checking that the file came from this page, choose "More info" → "Run anyway". If Smart App Control is turned on, Windows blocks the program completely, and you will need to use another PC.

### Phone: play beatmaps

1. Open the APK on your phone and install it. Android asks whether to allow apps from unknown sources.
2. Send the `.osz` file generated on your PC to the phone.
3. Open the app, choose "Import .osz", and start playing.

### Import into osu!

On a PC with osu! installed, open the `.osz` file and osu! imports it automatically. The beatmap appears in song select under the osu!mania mode, and you can keep editing it in the osu! editor.

---

## ⚙️ Run from Source

Developed on Windows 11 with Python 3.12, Node.js 24 and an RTX 4080 SUPER. The model weights are stored with [Git LFS](https://git-lfs.com/), so install it before cloning. You also need [FFmpeg](https://ffmpeg.org/) on your PATH.

```bash
git lfs install
git clone https://github.com/HibikiDad/osu-mania-beatmap-diffusion-generator.git
cd osu-mania-beatmap-diffusion-generator

conda create -n MIR_Final_Project python=3.12
conda activate MIR_Final_Project
pip install torch==2.12.0 --index-url https://download.pytorch.org/whl/cu130
pip install --no-deps -r model/portable/requirements.txt
```

The MERT and beat detection models are downloaded automatically on the first run.

### Generate beatmaps

```bash
python -X utf8 model/gui/main.py                              # open the desktop app
python -X utf8 model/make_osz.py song.mp3                     # command line: Normal and Hard → output_map/
python -X utf8 model/make_osz.py song.mp3 --bpm 138 --offset 1400   # set a fixed BPM and the first beat (ms) by hand
```

If Anaconda is installed as `anaconda3` in your user folder, you can also double-click `開啟電腦版.bat`.

### Retrain

Training needs an NVIDIA graphics card with bf16 support (RTX 30 series or newer). The dataset is not provided, so collect your own beatmaps and arrange them as follows.

**1. Arrange the dataset**

Create `Dataset/Raw_Beatmaps_Dataset/` in the project folder, with one folder per beatmap set:

```
osu-mania-beatmap-diffusion-generator/
└── Dataset/
    └── Raw_Beatmaps_Dataset/
        ├── Song A/               # any folder name works
        │   ├── audio.mp3         # the audio the beatmap uses; keep its file name
        │   ├── xxx [Normal].osu
        │   └── xxx [Hard].osu
        └── Song B/
            └── ...
```

- You can download beatmaps from the [osu! website](https://osu.ppy.sh/beatmapsets?m=3) (login required). An `.osz` file is a ZIP file: change its extension to `.zip` and extract it.
- Put the `.osu` files directly inside each song's folder. Files one level deeper are not found.
- Only osu!mania 4K beatmaps are used. Other modes, beatmaps without audio, and beatmaps with more than 10% of notes off the 1/12-beat grid are skipped automatically, so you don't need to remove them first.
- Images, videos and hit sounds are not used, so you can delete them.
- About 5% of the songs automatically become the validation set. With too few songs, it can end up empty, so aim for at least 100 songs. This project used 964 beatmaps.
- To keep the dataset somewhere else, set the environment variable `AI_MANIA_DATASET` to the path of that `Dataset` folder.

**2. Preprocess and train**

```bash
pip install matplotlib
python -X utf8 model/prepare.py                               # preprocessing → model/cache/ (about 10 GB for this project's data)
python -X utf8 model/train.py --name v2 --steps 40000         # about 2 hours on an RTX 4080 SUPER
```

If either step is interrupted, run the same command again to continue. When you change the dataset, delete `model/cache/` before preprocessing again.

**3. Use the new model**

The result is saved as `model/runs/v2/best.pt`. Generation always loads `model/runs/v1/best.pt`, so back up the original file and then replace it with the new one.

### Build

```bash
cd app
npm ci
npm run build:desktop        # desktop interface → model/gui/web/
npm run apk:public           # APK without songs; needs JDK 21 and the Android SDK (JAVA_HOME, ANDROID_HOME)

cd ..
python -X utf8 model/build_portable.py cpu       # portable builds → dist/
python -X utf8 model/build_portable.py nvidia
```

### Test

```bash
python -X utf8 -m unittest discover -s model/tests
cd app && npm test
```

---

## 📁 Project Structure

```
osu-mania-beatmap-diffusion-generator/
├── Dataset/                  # training dataset, which you provide
├── model/
│   ├── unet.py               # ⭐ Diffusion U-Net
│   ├── diffusion.py          # Noise schedule, training target, sampling
│   ├── features.py           # MERT and Mel features, sampled at the time of each row
│   ├── beats.py              # Beat detection, including tempo changes
│   ├── chart.py              # .osu parsing, grid and beatmap matrix
│   ├── generate.py           # Whole-song generation
│   ├── make_osz.py           # Song → .osz
│   ├── prepare.py / train.py # Preprocessing and training
│   ├── runs/v1/best.pt       # Trained weights (Git LFS, CC BY-NC 4.0)
│   ├── gui/                  # Desktop app server and window
│   ├── portable/             # Launcher and instructions for the portable build
│   └── build_portable.py     # Makes the portable builds
├── app/
│   ├── src/                  # The game (TypeScript + Canvas), shared by phone and desktop
│   └── android/              # Android project (Capacitor)
└── docs/images/              # Images on this page
```

---

## 📊 Dataset and Training

- From 1235 osu!mania beatmap files, 964 4K beatmaps were used, covering 795 audio files. Of these, 127 actually change tempo.
- All beatmaps are rated between 1.7★ and 2.5★, and the songs are 80 to 300 seconds long.
- The split is by song: 914 beatmaps for training and 50 for validation, so different beatmaps of one song never appear on both sides.
- Training ran for 40000 steps. The weights come from step 22000, which had the lowest validation loss.

Main training and inference settings:

| Item | Setting |
|---|---|
| U-Net channels | 96 / 128 / 192 / 256 |
| Condition sizes | audio 192, embedding 384, 32 dimensions per attention head |
| Batch | 32 clips of 32 beats (384 rows) each |
| Optimizer | AdamW, learning rate 2e-4, weight decay 0.02, betas (0.9, 0.99) |
| Learning-rate schedule | linear warmup for 1000 steps, then cosine decay to 2% |
| Stability | gradient clipping 1.0, EMA 0.9995, dropout 0.1, bf16 mixed precision |
| Diffusion | v-prediction, cosine schedule, self-conditioning (50%) |
| Condition dropout | audio 10%, density and long-note ratio about 20% (for classifier-free guidance), beat-in-bar 15% |
| Augmentation | left-right mirroring 50%, timing jitter (4 ms standard deviation) |
| Inference | 50 steps (16 on CPU), guidance 1.5, 384-row window advancing 192 rows at a time |
| Training speed | about 5.4 steps/s on an RTX 4080 SUPER, about 4.9 GB of VRAM, about 2 hours for 40000 steps |

The beatmaps and songs belong to their creators, so the repository does not include the dataset or any audio.

---

## ⚠️ Limitations

- **Beat detection with tempo changes**: the result was usable as is for about 70% of 109 songs with tempo changes, and for 97% of 80 songs with a fixed BPM. Piano and classical pieces with free tempo fail more often. You can fix the beat by hand under "Beat correction".
- **Difficulty range**: note density works between about 4.5 and 7 notes per second. The training data has almost no easier beatmaps, so the model cannot make beginner difficulties.
- **Graphics cards**: tested on an RTX 4080 SUPER and an RTX 4070 Ti SUPER. Without a suitable card, the app switches to the CPU automatically.
- **Platforms**: the desktop app runs only on Windows. The phone app is for playing, and generation happens on a PC.
- **Non-commercial use**: generating beatmaps needs MERT and this project's model weights. Both are licensed under CC BY-NC 4.0, so generation is for non-commercial use only. See "License" below.

---

## 👥 Author and Credits

| University | Student ID | GitHub |
|---|---|---|
| National Tsing Hua University, Taiwan | 114061537 | [HibikiDad](https://github.com/HibikiDad) |

**Original project**: [osu-mania-beatmap-generator](https://github.com/HibikiDad/osu-mania-beatmap-generator), by TEAM 20 of the Music Information Retrieval course at National Tsing Hua University: 114062634 唐利樺, 114061537 HibikiDad and 114064528 呂芳廷.

**Models, fonts and software used**:

| Name | Used for | License |
|---|---|---|
| [MERT-v1-95M](https://huggingface.co/m-a-p/MERT-v1-95M) | Music features | CC BY-NC 4.0 |
| [Beat This!](https://github.com/CPJKU/beat_this) | Beat detection | MIT |
| [Cubic 11](https://github.com/ACh-K/Cubic-11), [Press Start 2P](https://fonts.google.com/specimen/Press+Start+2P) | Interface fonts | SIL OFL 1.1 |
| [FFmpeg](https://ffmpeg.org/) | Reading and converting audio | LGPL (the build included in the portable version) |

Thanks to [osu!](https://osu.ppy.sh/) and every beatmap creator. This project is not affiliated with osu!.

---

## 📄 License

| Covers | License | Notes |
|---|---|---|
| Source code | [MIT](LICENSE) | Free to use, modify and share. Keep the copyright notice and license text |
| Trained model weights `best.pt` (`chart.pt` in the portable version) | [CC BY-NC 4.0](model/runs/v1/LICENSE) | Credit is required, and commercial use is not allowed |
| Other models, fonts and software | Their own licenses, listed above | |

The source code itself is MIT, but using it with MERT or this project's weights is still limited to non-commercial purposes.
