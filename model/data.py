"""從 model/cache/ 取訓練片段。全部載入記憶體，每個 batch 直接用索引取出，不需要 DataLoader。"""
import json
import os
import queue
import threading

import numpy as np
import torch
from tqdm import tqdm

from features import sample_rows

CACHE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "cache")


def load_index():
    with open(os.path.join(CACHE, "index.json"), encoding="utf-8") as f:
        return json.load(f)


class ChartData:
    def __init__(self, index, rows=384):
        self.rows = rows
        arrays = np.load(os.path.join(CACHE, "charts.npz"))
        self.arrays = {k: torch.from_numpy(arrays[k]) for k in arrays.files}

        audios = sorted({c["audio"] for c in index})
        parts = [torch.load(os.path.join(CACHE, "audio", f"{a}.pt")) for a in tqdm(audios, desc="載入特徵")]
        self.feat, self.spans = {}, {}
        for k in ("mert", "mel"):
            lengths = torch.tensor([len(p[k]) for p in parts])
            self.spans[k] = (lengths.cumsum(0) - lengths, lengths)
            self.feat[k] = torch.cat([p[k] for p in parts])
            for p in parts:
                p[k] = None
        audio_number = {a: i for i, a in enumerate(audios)}

        # 可以當片段起點的列：都在拍點上。前後各放寬，讓模型也看過歌曲開頭與結尾的空白。
        self.starts = {"train": [], "val": []}
        phase = self.arrays["phase"].numpy()
        for number, c in enumerate(index):
            lo = max(0, c["first"] - rows // 2)
            hi = min(c["rows"] - rows, c["last"] - rows // 2)
            if hi < lo:
                continue
            s = np.flatnonzero(phase[c["start"] + lo:c["start"] + hi + 1] == 0) + c["start"] + lo
            self.starts[c["split"]].append(np.stack([s, np.full(len(s), number)], 1))
        self.starts = {k: torch.from_numpy(np.concatenate(v)) for k, v in self.starts.items() if v}
        self.audio_of = torch.tensor([audio_number[c["audio"]] for c in index])
        self.style = torch.tensor([[c["density"], c["hold_ratio"]] for c in index], dtype=torch.float32)

    def batch(self, picks, jitter_ms=0.0, generator=None):
        """picks: [B, 2] = (起始列, 譜面編號)"""
        rows = picks[:, :1] + torch.arange(self.rows)
        chart = picks[:, 1]
        a = {k: v[rows] for k, v in self.arrays.items()}
        time = a["time"]
        if jitter_ms:  # 各譜面的 offset 本來就有幾 ms 的差異，讓模型不要太依賴絕對對齊
            time = time + torch.randn(len(picks), 1, generator=generator).double() * jitter_ms
        audio = self.audio_of[chart]
        span = lambda k: tuple(s[audio][:, None] for s in self.spans[k])
        mert, mel = sample_rows(self.feat["mert"], self.feat["mel"], time, a["row_ms"], span("mert"), span("mel"))
        return a["matrix"], {
            "mert": mert.half(), "mel": mel.half(), "row_ms": a["row_ms"],
            "phase": a["phase"].long(), "beat": a["beat"].long().clamp(max=15), "style": self.style[chart],
        }

    def stream(self, batch_size, seed, jitter_ms=4.0, workers=3, depth=8):
        """背景執行緒持續準備訓練 batch"""
        q = queue.Queue(depth)
        starts = self.starts["train"]

        def work(k):
            g = torch.Generator().manual_seed(seed * 1000 + k)
            while True:
                picks = starts[torch.randint(len(starts), (batch_size,), generator=g)]
                matrix, cond = self.batch(picks, jitter_ms, g)
                q.put((matrix.pin_memory(), {n: v.pin_memory() for n, v in cond.items()}))

        for k in range(workers):
            threading.Thread(target=work, args=(k,), daemon=True).start()
        while True:
            yield q.get()


def to_device(matrix, cond, device):
    return matrix.to(device, non_blocking=True), {
        k: (v.to(device, non_blocking=True).float() if v.is_floating_point() else v.to(device, non_blocking=True))
        for k, v in cond.items()}
