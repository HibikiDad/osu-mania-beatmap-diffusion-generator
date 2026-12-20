"""擴散過程：cosine 排程、v-prediction、DDIM/DDPM 取樣。"""
import math

import torch
import torch.nn.functional as F


def alpha_sigma(t):
    """t 在 0（乾淨）~ 1（純雜訊）之間"""
    a = t.clamp(0.001, 0.999) * math.pi / 2
    return torch.cos(a)[:, None, None, None], torch.sin(a)[:, None, None, None]


def encode(matrix):
    """[B, 列, 4] 的類別 → [B, 3, 列, 4] 的 one-hot，範圍 [-1, 1]"""
    return F.one_hot(matrix.long(), 3).permute(0, 3, 1, 2).float() * 2 - 1


def decode(x):
    return x.argmax(1).to(torch.int8)


def training_loss(model, x0, cond, t, noise, use_self_cond, drop_audio=None, drop_style=None):
    """回傳每個樣本的 loss [B]"""
    a, s = alpha_sigma(t)
    xt = a * x0 + s * noise
    drops = dict(drop_audio=drop_audio, drop_style=drop_style)
    self_cond = None
    if use_self_cond is not None and use_self_cond.any():
        with torch.no_grad():
            guess = (a * xt - s * model(xt, t, cond, **drops)).clamp(-1, 1)
        self_cond = guess * use_self_cond[:, None, None, None]
    v = model(xt, t, cond, self_cond, **drops)
    return (v - (a * noise - s * x0)).square().mean((1, 2, 3))


@torch.no_grad()
def sample(model, cond, steps=50, guidance=1.5, eta=1.0, generator=None):
    """cond 的每一項都是 [B, 列, ...]；回傳 [B, 3, 列, 4] 的乾淨譜面預測。

    guidance > 1 會加強音樂與難度條件；eta = 0 是 DDIM，1 是 DDPM。
    """
    b, rows = cond["phase"].shape
    device = cond["phase"].device
    x = torch.randn(b, 3, rows, 4, device=device, generator=generator)
    ts = torch.linspace(1, 0, steps + 1, device=device)
    yes = torch.ones(b, dtype=torch.bool, device=device)
    x0 = None
    for i in range(steps):
        t = ts[i].expand(b)
        a, s = alpha_sigma(t)
        v = model(x, t, cond, x0)
        if guidance != 1:
            free = model(x, t, cond, x0, drop_audio=yes, drop_style=yes)
            v = free + guidance * (v - free)
        x0 = a * x - s * v
        if i == steps - 1:
            break  # 最後一步不裁切，類別之間才不會同分
        x0 = x0.clamp(-1, 1)
        eps = (x - a * x0) / s
        a2, s2 = alpha_sigma(ts[i + 1].expand(b))
        std = eta * s2 / s * (1 - (a / a2) ** 2).clamp(min=0).sqrt()
        x = a2 * x0 + (s2 ** 2 - std ** 2).clamp(min=0).sqrt() * eps
        x = x + std * torch.randn(x.shape, device=device, generator=generator)
    return x0
