"""訓練。

python -X utf8 model/train.py --name v1                  # 開始，或從上次的進度接續
python -X utf8 model/train.py --name test --steps 300    # 快速測試
"""
import argparse
import copy
import math
import os
import time

import torch

from chart import ROWS_PER_BEAT
from data import ChartData, load_index, to_device
from diffusion import decode, encode, sample, training_loss
from preview import compare
from unet import MAX_BEAT, ChartUNet

HERE = os.path.dirname(os.path.abspath(__file__))


def parse_args():
    p = argparse.ArgumentParser()
    p.add_argument("--name", default="v1")
    p.add_argument("--steps", type=int, default=60000)
    p.add_argument("--batch", type=int, default=32)
    p.add_argument("--beats", type=int, default=32, help="每個片段的拍數")
    p.add_argument("--lr", type=float, default=2e-4)
    p.add_argument("--dropout", type=float, default=0.1)
    p.add_argument("--eval-every", type=int, default=2000)
    p.add_argument("--seed", type=int, default=0)
    p.add_argument("--limit", type=int, default=0, help="只用前幾張訓練譜面（測試能否過擬合用）")
    return p.parse_args()


def autocast():
    return torch.autocast("cuda", torch.bfloat16)


@torch.no_grad()
def validate(model, batches):
    """固定的片段、雜訊與時間步，讓不同時間點的數字可以比較。"""
    g = torch.Generator("cuda").manual_seed(1)
    total, count = 0.0, 0
    for matrix, cond in batches:
        matrix, cond = to_device(matrix, cond, "cuda")
        x0 = encode(matrix)
        for level in (0.3, 0.5, 0.7, 0.9):
            noise = torch.randn(x0.shape, device="cuda", generator=g)
            t = torch.full((len(x0),), level, device="cuda")
            with autocast():
                total += training_loss(model, x0, cond, t, noise, None).sum().item()
            count += len(x0)
    return total / count


def main():
    args = parse_args()
    torch.manual_seed(args.seed)
    torch.backends.cuda.matmul.allow_tf32 = True
    torch.backends.cudnn.benchmark = True
    folder = os.path.join(HERE, "runs", args.name)
    os.makedirs(folder, exist_ok=True)

    index = load_index()
    if args.limit:
        index = [c for c in index if c["split"] == "train"][:args.limit] + [c for c in index if c["split"] == "val"][:8]
    data = ChartData(index, args.beats * ROWS_PER_BEAT)
    for split, name in (("train", "訓練"), ("val", "驗證")):
        if split not in data.starts:
            raise SystemExit(f"沒有可用的{name}片段：歌曲太少，或都短於 {args.beats} 拍。請多放一些歌曲，再重新執行 prepare.py。")
    print(f"可用的片段起點：訓練 {len(data.starts['train'])}、驗證 {len(data.starts['val'])}")
    val = data.starts["val"]
    val = val[torch.linspace(0, len(val) - 1, min(256, len(val))).long()]
    val_batches = [data.batch(p) for p in val.split(32)]
    shown = data.batch(val[torch.linspace(0, len(val) - 1, 6).long()])

    model = ChartUNet(dropout=args.dropout).cuda()
    print(f"參數量 {sum(p.numel() for p in model.parameters()) / 1e6:.1f}M")
    ema = copy.deepcopy(model).eval().requires_grad_(False)
    opt = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=0.02, betas=(0.9, 0.99), fused=True)
    step, best = 0, math.inf

    last_path = os.path.join(folder, "last.pt")
    if os.path.exists(last_path):
        state = torch.load(last_path, map_location="cuda")
        model.load_state_dict(state["model"])
        ema.load_state_dict(state["ema"])
        opt.load_state_dict(state["opt"])
        step, best = state["step"], state["best"]
        print(f"從第 {step} 步接續")

    def save(path, full):
        out = {"ema": ema.state_dict(), "config": model.config, "step": step, "best": best,
               "pca": torch.load(os.path.join(HERE, "cache", "pca.pt")), "args": vars(args)}
        if full:
            out.update(model=model.state_dict(), opt=opt.state_dict())
        torch.save(out, path + ".tmp")
        os.replace(path + ".tmp", path)

    def log(text):
        print(text, flush=True)
        with open(os.path.join(folder, "log.txt"), "a", encoding="utf-8") as f:
            f.write(text + "\n")

    stream = data.stream(args.batch, args.seed + step)
    running, seen, began = torch.zeros((), device="cuda"), 0, time.time()
    model.train()
    while step < args.steps:
        lr = args.lr * min(1, (step + 1) / 1000) * (0.02 + 0.98 * 0.5 * (1 + math.cos(math.pi * step / args.steps)))
        for group in opt.param_groups:
            group["lr"] = lr
        matrix, cond = to_device(*next(stream), "cuda")
        b = len(matrix)
        mirror = torch.rand(b, device="cuda") < 0.5  # 左右鏡像後仍是合理的譜面
        matrix = torch.where(mirror[:, None, None], matrix.flip(2), matrix)
        hide = torch.rand(b, 1, device="cuda") < 0.15  # 有時不告訴模型小節位置，推論時重拍偵測錯了也能用
        cond["beat"] = torch.where(hide, MAX_BEAT, cond["beat"])
        # 音訊與難度條件各自隨機拿掉，才能做 classifier-free guidance
        u = torch.rand(b, device="cuda")
        x0 = encode(matrix)
        with autocast():
            loss = training_loss(model, x0, cond, torch.rand(b, device="cuda"), torch.randn_like(x0),
                                 torch.rand(b, device="cuda") < 0.5,
                                 drop_audio=u < 0.1, drop_style=(u < 0.05) | (u > 0.85)).mean()
        opt.zero_grad(set_to_none=True)
        loss.backward()
        torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
        opt.step()
        step += 1
        decay = min(0.9995, (1 + step) / (10 + step))
        with torch.no_grad():
            torch._foreach_lerp_(list(ema.parameters()), list(model.parameters()), 1 - decay)
        running += loss.detach()
        seen += 1
        if step % 200 == 0:
            speed = seen / (time.time() - began)
            value = running.item() / seen
            if not math.isfinite(value):
                raise RuntimeError("loss 變成 NaN，停止訓練")
            log(f"步 {step}/{args.steps} loss {value:.4f} lr {lr:.1e} {speed:.1f} 步/秒 "
                f"剩 {(args.steps - step) / speed / 60:.0f} 分 顯存 {torch.cuda.max_memory_allocated() / 2**30:.1f}GB")
            running.zero_()
            seen, began = 0, time.time()
        if step % args.eval_every == 0 or step == args.steps:
            score = validate(ema, val_batches)
            better = score < best
            best = min(best, score)
            log(f"== 步 {step} 驗證 loss {score:.4f}{'（目前最好）' if better else ''}")
            real, c = to_device(*shown, "cuda")
            with autocast():
                made = decode(sample(ema, c, generator=torch.Generator("cuda").manual_seed(0)))
            compare(real.cpu().numpy(), made.cpu().numpy(), os.path.join(folder, f"preview_{step:06d}.png"))
            save(last_path, True)
            if better:
                save(os.path.join(folder, "best.pt"), False)
            seen, began = 0, time.time()
            running.zero_()


if __name__ == "__main__":
    main()
