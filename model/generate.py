"""為整首歌生成譜面。

python -X utf8 model/generate.py 歌曲.mp3 輸出.osu --timing 有紅線的.osu
python -X utf8 model/generate.py 歌曲.mp3 輸出.osu --bpm 138 --offset 1400   # offset 是實際聽到的起音

輸出的時間基準與輸入的拍點相同（--timing 是 osu! 的時間，--offset 是實際起音的時間）。
"""
import argparse
import os
from dataclasses import replace

import numpy as np
import torch

from chart import RedLine, build_grid, from_matrix, parse_osu, write_osu
from diffusion import alpha_sigma, decode
from features import (OSU_EARLY_MS, SR, FeatureExtractor, autocast, default_device, load_audio, model_file,
                      sample_rows)
from unet import ChartUNet

HERE = os.path.dirname(os.path.abspath(__file__))
WINDOW = 384   # 與訓練相同，32 拍
STRIDE = 192


class Generator:
    def __init__(self, checkpoint=None, device=None):
        """device 省略時，有 NVIDIA 顯卡就用顯卡，否則用 CPU。"""
        self.device = device or default_device()
        checkpoint = checkpoint or model_file("chart.pt", os.path.join(HERE, "runs", "v1", "best.pt"))
        state = torch.load(checkpoint, map_location="cpu")
        self.model = ChartUNet(**state["config"]).to(self.device).eval()
        self.model.load_state_dict(state["ema"])
        self.extractor = FeatureExtractor(self.device, state["pca"])

    def prepare(self, wav, **options):
        """wav 是 load_audio 的結果。特徵與節拍無關，改節拍或重新生成時可以重複使用。"""
        mert, mel = self.extractor(wav, **options)
        return mert, mel, len(wav) / SR * 1000

    def __call__(self, features, red_lines, density=5.5, hold_ratio=0.15, on_step=None, **options):
        """red_lines 使用 osu! 的時間；回傳音符 [(軌道, 開始 ms, 結束 ms)]。

        on_step(完成的步數, 總步數, 目前的圖 [3, 列, 4]) 每一步呼叫一次；在裡面丟出例外就會中止生成。
        """
        mert, mel, duration = features
        # 結尾多留一個視窗，再裁成視窗能剛好排滿的長度
        longest = max(r.beat_length for r in red_lines)
        grid = build_grid(red_lines, duration + longest * 2 * WINDOW / 12)
        need = int(np.searchsorted(grid.time, duration))
        rows = WINDOW + max(0, -(-(need - WINDOW) // STRIDE)) * STRIDE
        grid = replace(grid, **{k: getattr(grid, k)[:rows] for k in ("time", "row_ms", "phase", "beat")})

        time, row_ms = torch.from_numpy(grid.time), torch.from_numpy(grid.row_ms)
        a, b = sample_rows(mert, mel, time, row_ms)
        starts = range(0, rows - WINDOW + 1, STRIDE)
        cut = lambda x: torch.stack([x[s:s + WINDOW] for s in starts]).to(self.device)
        cond = {"mert": cut(a), "mel": cut(b), "row_ms": cut(row_ms),
                "phase": cut(torch.from_numpy(grid.phase).long()),
                "beat": cut(torch.from_numpy(grid.beat).long().clamp(max=15)),
                "style": torch.tensor([[density, hold_ratio]] * len(starts)).float().to(self.device)}
        show = on_step and (lambda done, steps, image: on_step(done, steps, image[:, :need]))
        matrix = sample_song(self.model, cond, rows, starts, on_step=show, **options).cpu().numpy()
        matrix[grid.time >= duration] = 0
        return from_matrix(matrix, grid)


@torch.no_grad()
def sample_song(model, cond, rows, starts, steps=50, guidance=1.5, eta=1.0, seed=0, batch=32, on_step=None):
    """整首歌共用同一張圖。每一步把重疊視窗的預測加權平均，所以段落之間會自然銜接。"""
    device = cond["phase"].device
    g = torch.Generator(device).manual_seed(seed)
    x = torch.randn(3, rows, 4, device=device, generator=g)
    # 視窗邊緣看不到前後文，權重較低
    ramp = torch.arange(WINDOW, device=device) + 0.5
    weight = torch.minimum(ramp, WINDOW - ramp)[:, None] / (WINDOW / 2)
    total = torch.zeros(rows, 1, device=device)
    for s in starts:
        total[s:s + WINDOW] += weight

    def predict(x, t, x0):
        out = torch.zeros_like(x)
        cut = lambda y: torch.stack([y[:, s:s + WINDOW] for s in starts])
        xs, x0s = cut(x), None if x0 is None else cut(x0)
        for i in range(0, len(starts), batch):
            part = slice(i, i + batch)
            c = {k: v[part] for k, v in cond.items()}
            n = len(c["phase"])
            args = (xs[part], t.expand(n), c, None if x0s is None else x0s[part])
            yes = torch.ones(n, dtype=torch.bool, device=device)
            with autocast(device, torch.bfloat16):
                v = model(*args)
                if guidance != 1:
                    free = model(*args, drop_audio=yes, drop_style=yes)
                    v = free + guidance * (v - free)
            for s, piece in zip(starts[part], v):
                out[:, s:s + WINDOW] += piece * weight
        return out / total

    ts = torch.linspace(1, 0, steps + 1, device=device)
    x0 = None
    if on_step:
        on_step(0, steps, x)
    for i in range(steps):
        a, s = (k.squeeze() for k in alpha_sigma(ts[i:i + 1]))
        x0 = a * x - s * predict(x, ts[i:i + 1], x0)
        if i == steps - 1:
            if on_step:
                on_step(steps, steps, x0)
            break
        x0 = x0.clamp(-1, 1)
        eps = (x - a * x0) / s
        a2, s2 = (k.squeeze() for k in alpha_sigma(ts[i + 1:i + 2]))
        std = eta * s2 / s * (1 - (a / a2) ** 2).clamp(min=0).sqrt()
        x = a2 * x0 + (s2 ** 2 - std ** 2).clamp(min=0).sqrt() * eps
        x = x + std * torch.randn(x.shape, device=device, generator=g)
        if on_step:
            on_step(i + 1, steps, x)
    return decode(x0[None])[0]


def main():
    p = argparse.ArgumentParser()
    p.add_argument("audio")
    p.add_argument("output")
    p.add_argument("--timing")
    p.add_argument("--bpm", type=float)
    p.add_argument("--offset", type=float, help="ms")
    p.add_argument("--density", type=float, default=5.5, help="每秒音符數，約 4.5～7 有效")
    p.add_argument("--hold", type=float, default=0.15, help="長按比例 0~1")
    p.add_argument("--version", default="AI")
    p.add_argument("--title", default="")
    p.add_argument("--artist", default="")
    p.add_argument("--seed", type=int, default=0)
    args = p.parse_args()
    if args.timing:
        lines, shift = parse_osu(args.timing).red_lines, 0.0
    elif args.bpm and args.offset is not None:
        lines, shift = [RedLine(args.offset, 60000 / args.bpm, 4)], OSU_EARLY_MS
    else:
        p.error("需要 --timing，或 --bpm 與 --offset")

    gen = Generator()
    notes = gen(gen.prepare(load_audio(args.audio)), [replace(r, time=r.time - shift) for r in lines],
                args.density, args.hold, seed=args.seed)
    notes = [(c, a + shift, b + shift) for c, a, b in notes]
    os.makedirs(os.path.dirname(os.path.abspath(args.output)), exist_ok=True)
    write_osu(args.output, notes, lines, os.path.basename(args.audio), args.title, args.artist, args.version)
    print(f"{args.output}: {len(notes)} 顆，長按 {np.mean([b > a for _, a, b in notes]):.0%}")


if __name__ == "__main__":
    main()
