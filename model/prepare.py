"""前處理：資料集 → model/cache/。

python -X utf8 model/prepare.py            # 可中斷，重跑會接續
"""
import glob
import hashlib
import json
import os
import random
import re

import numpy as np
import torch
from tqdm import tqdm

from chart import HOLD, KEYS, build_grid, parse_osu, to_matrix
from features import FeatureExtractor, load_audio

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
# 一首歌一個資料夾：Dataset/Raw_Beatmaps_Dataset/歌曲/*.osu。放在別處時用環境變數 AI_MANIA_DATASET 指定 Dataset 資料夾
DATASET = os.environ.get("AI_MANIA_DATASET") or os.path.join(ROOT, "Dataset")
BEATMAPS = os.path.join(DATASET, "Raw_Beatmaps_Dataset")
CACHE = os.path.join(ROOT, "model", "cache")
VAL_RATIO = 0.05
MAX_OFF_GRID = 0.10   # 超過 10% 的音符對不上 1/12 拍就不用
TEST_TITLES = ("tetoris", "override", "bad apple")  # 實際遊玩用的測試曲，不能出現在訓練資料


def song_key(title):
    """同一首歌的不同版本（Cut Ver.、TV Size…）視為同一首。"""
    t = re.sub(r"[\(\[~～-].*$", "", title.lower()).strip()
    return re.sub(r"\W+", "", t) or title.lower()


def is_val(key):
    if any(key.startswith(song_key(t)) for t in TEST_TITLES):
        return True
    return int(hashlib.md5(key.encode()).hexdigest(), 16) % 10000 < VAL_RATIO * 10000


def audio_id(path):
    with open(path, "rb") as f:
        return hashlib.md5(f.read()).hexdigest()[:16]


def collect():
    paths = sorted(glob.glob(os.path.join(glob.escape(BEATMAPS), "*", "*.osu")))
    if not paths:
        raise SystemExit(f"找不到譜面：{BEATMAPS}\n"
                         "請把 .osz 解壓縮，一首歌一個資料夾放在這裡，.osu 要直接在歌曲資料夾內。")
    charts, skipped = [], {}
    for path in tqdm(paths, desc="解析譜面"):
        c = parse_osu(path)
        reason = None
        if c.mode != 3 or c.keys != KEYS:
            reason = "不是 4K"
        elif not c.notes or not c.red_lines or not os.path.exists(c.audio):
            reason = "缺少音符、紅線或音檔"
        else:
            end = max(n[2] for n in c.notes)
            grid = build_grid(c.red_lines, end + 8000)
            matrix, error = to_matrix(c.notes, grid)
            if (error > 6).mean() > MAX_OFF_GRID:
                reason = "對不上格線"
        if reason:
            skipped[reason] = skipped.get(reason, 0) + 1
            continue
        seconds = max(1.0, (c.notes[-1][1] - c.notes[0][1]) / 1000)
        key = song_key(c.title)
        charts.append({
            "osu": os.path.relpath(path, DATASET), "audio": audio_id(c.audio), "audio_path": c.audio,
            "title": c.title, "version": c.version, "split": "val" if is_val(key) else "train",
            "density": len(c.notes) / seconds,
            "hold_ratio": float(np.mean([n[2] > n[1] for n in c.notes])),
            "grid": grid, "matrix": matrix,
        })
    print("跳過:", skipped)
    return charts


def check_split(charts):
    """訓練與驗證都要有譜面。分法由歌名決定，歌曲太少時可能全部落在同一邊。"""
    train, val = (sum(c["split"] == s for c in charts) for s in ("train", "val"))
    if not train or not val:
        raise SystemExit(f"可用的譜面不夠：訓練 {train} 張、驗證 {val} 張，兩邊都至少要有 1 張。\n"
                         "約 5% 的歌曲會自動分到驗證，請多放一些歌曲（建議 100 首以上）。")


def main():
    charts = collect()
    check_split(charts)
    os.makedirs(os.path.join(CACHE, "audio"), exist_ok=True)
    audios = {c["audio"]: c["audio_path"] for c in charts}
    train_audios = sorted({c["audio"] for c in charts if c["split"] == "train"})

    pca_path = os.path.join(CACHE, "pca.pt")
    pca = torch.load(pca_path) if os.path.exists(pca_path) else None
    extractor = FeatureExtractor(pca=pca)
    if pca is None:
        frames = []
        for a in tqdm(random.Random(0).sample(train_audios, min(120, len(train_audios))), desc="計算 PCA"):
            h = extractor.mert_layers(load_audio(audios[a]))
            frames.append(h[torch.randperm(len(h), device=h.device)[:1500]])
        torch.save(extractor.fit_pca(torch.cat(frames)), pca_path)

    failed = set()
    for a, path in tqdm(audios.items(), desc="抽取音訊特徵"):
        out = os.path.join(CACHE, "audio", f"{a}.pt")
        if os.path.exists(out):
            continue
        try:
            mert, mel = extractor(load_audio(path))
        except Exception as e:
            print("略過音檔", path, e)
            failed.add(a)
            continue
        torch.save({"mert": mert, "mel": mel}, out + ".tmp")
        os.replace(out + ".tmp", out)

    # 所有譜面串成一個檔案，index.json 記錄各自的範圍
    charts = [c for c in charts if c["audio"] not in failed]
    arrays = {k: [] for k in ("time", "row_ms", "phase", "beat", "matrix")}
    index, start = [], 0
    for c in charts:
        grid, matrix = c.pop("grid"), c.pop("matrix")
        c.pop("audio_path")
        used = np.flatnonzero((matrix > 0).any(1))
        c.update(start=start, rows=len(grid), first=int(used[0]), last=int(used[-1]))
        for k in ("time", "row_ms", "phase", "beat"):
            arrays[k].append(getattr(grid, k))
        arrays["matrix"].append(matrix)
        start += len(grid)
        index.append(c)
    np.savez(os.path.join(CACHE, "charts.npz"), **{k: np.concatenate(v) for k, v in arrays.items()})
    with open(os.path.join(CACHE, "index.json"), "w", encoding="utf-8") as f:
        json.dump(index, f, ensure_ascii=False, indent=1)
    count = lambda s: sum(c["split"] == s for c in index)
    m = np.concatenate(arrays["matrix"])
    print(f"訓練 {count('train')} 張、驗證 {count('val')} 張，音檔 {len(audios) - len(failed)} 個，"
          f"共 {start} 列；長按比例 {(m == HOLD).mean():.3f}")


if __name__ == "__main__":
    main()
