"""條件式 U-Net：把譜面當成 [3 類別, 列, 4 軌] 的圖片生成。

與舊版的差異：
- 每一層都有 self-attention 與 cross-attention，時間位置用 RoPE（旋轉位置編碼）。
- 音訊特徵與譜面逐列對齊，先直接加進 ResBlock（告訴模型「這一列」的聲音），
  cross-attention 再負責看前後文。
- 下採樣依音樂單位：1/12 拍 → 1/4 拍 → 1/2 拍 → 1 拍。
- 可指定音符密度（難度）與長按比例。
"""
import math

import torch
import torch.nn as nn
import torch.nn.functional as F

from chart import KEYS, ROWS_PER_BEAT
from features import MEL_DIM, MEL_SUB, MERT_DIM

FACTORS = (3, 2, 2)                       # 每次下採樣的倍率
ROWS_MULTIPLE = math.prod(FACTORS)        # 輸入列數必須是它的倍數（剛好一拍）
MAX_BEAT = 16


def sinusoidal(x, dim, max_period=10000.0):
    freq = torch.exp(-math.log(max_period) * torch.arange(dim // 2, device=x.device) / (dim // 2))
    a = x.float().unsqueeze(-1) * freq
    return torch.cat([a.cos(), a.sin()], -1)


def rope(x, pos):
    """x: [B, 頭, N, D]；pos: [N]，單位是列，所以不同解析度的位置可以互相比較。"""
    half = x.shape[-1] // 2
    freq = 2 * math.pi / torch.logspace(math.log10(4), math.log10(1536), half, device=x.device)
    a = pos.float()[:, None] * freq
    cos, sin = a.cos().to(x.dtype), a.sin().to(x.dtype)
    p, q = x.chunk(2, -1)
    return torch.cat([p * cos - q * sin, p * sin + q * cos], -1)


class Attention(nn.Module):
    def __init__(self, dim, context_dim=None, head_dim=32):
        super().__init__()
        self.heads = dim // head_dim
        self.q = nn.Linear(dim, dim, bias=False)
        self.kv = nn.Linear(context_dim or dim, dim * 2, bias=False)
        self.q_norm, self.k_norm = nn.RMSNorm(head_dim), nn.RMSNorm(head_dim)
        self.out = nn.Linear(dim, dim)
        nn.init.zeros_(self.out.weight)
        nn.init.zeros_(self.out.bias)

    def forward(self, x, pos, context=None, context_pos=None):
        if context is None:
            context, context_pos = x, pos
        split = lambda t: t.unflatten(-1, (self.heads, -1)).transpose(1, 2)
        q = split(self.q(x))
        k, v = map(split, self.kv(context).chunk(2, -1))
        q, k = rope(self.q_norm(q), pos), rope(self.k_norm(k), context_pos)
        h = F.scaled_dot_product_attention(q.to(v.dtype), k.to(v.dtype), v)
        return self.out(h.transpose(1, 2).flatten(2))


class AttentionBlock(nn.Module):
    """self-attention（譜面看譜面）→ cross-attention（譜面看音樂）→ MLP"""

    def __init__(self, dim, audio_dim, emb_dim, dropout):
        super().__init__()
        self.lane = nn.Parameter(torch.randn(KEYS, dim) * 0.02)  # 分辨 4 個軌道
        self.norm1, self.norm2, self.norm3 = (nn.LayerNorm(dim, elementwise_affine=False) for _ in range(3))
        self.audio_norm = nn.LayerNorm(audio_dim)
        self.scale = nn.Linear(emb_dim, dim * 3)
        nn.init.zeros_(self.scale.weight)
        nn.init.zeros_(self.scale.bias)
        self.self_attn = Attention(dim)
        self.cross_attn = Attention(dim, audio_dim)
        self.mlp = nn.Sequential(nn.Linear(dim, dim * 2), nn.GELU(), nn.Dropout(dropout), nn.Linear(dim * 2, dim))
        nn.init.zeros_(self.mlp[-1].weight)
        nn.init.zeros_(self.mlp[-1].bias)

    def forward(self, x, audio, emb, stride):
        """x: [B, C, 列, 4]；audio: [B, 列, A]；stride: 這一層的一格等於幾列"""
        b, c, h, w = x.shape
        rows = (torch.arange(h, device=x.device) + 0.5) * stride
        pos = rows.repeat_interleave(w)
        s1, s2, s3 = (1 + self.scale(emb)).unsqueeze(1).chunk(3, -1)
        t = x.permute(0, 2, 3, 1).reshape(b, h * w, c)
        t = t + self.self_attn((self.norm1(t) * s1).unflatten(1, (h, w)).add(self.lane).flatten(1, 2), pos)
        t = t + self.cross_attn(self.norm2(t) * s2, pos, self.audio_norm(audio), rows)
        t = t + self.mlp(self.norm3(t) * s3)
        return t.reshape(b, h, w, c).permute(0, 3, 1, 2)


class ResBlock(nn.Module):
    def __init__(self, cin, cout, audio_dim, emb_dim, dropout):
        super().__init__()
        self.norm1, self.conv1 = nn.GroupNorm(16, cin), nn.Conv2d(cin, cout, 3, padding=1)
        self.norm2, self.conv2 = nn.GroupNorm(16, cout, affine=False), nn.Conv2d(cout, cout, 3, padding=1)
        self.emb = nn.Linear(emb_dim, cout * 2)
        self.audio = nn.Linear(audio_dim, cout)
        self.dropout = nn.Dropout(dropout)
        self.skip = nn.Conv2d(cin, cout, 1) if cin != cout else nn.Identity()
        nn.init.zeros_(self.conv2.weight)
        nn.init.zeros_(self.conv2.bias)

    def forward(self, x, audio, emb):
        h = self.conv1(F.silu(self.norm1(x)))
        h = h + self.audio(audio).transpose(1, 2).unsqueeze(-1)  # 同一列的 4 軌收到同一份聲音
        scale, shift = self.emb(emb)[:, :, None, None].chunk(2, 1)
        h = self.norm2(h) * (1 + scale) + shift
        return self.skip(x) + self.conv2(self.dropout(F.silu(h)))


class AudioBlock(nn.Module):
    def __init__(self, dim, dropout):
        super().__init__()
        self.norm = nn.GroupNorm(16, dim)
        self.conv1, self.conv2 = nn.Conv1d(dim, dim, 5, padding=2), nn.Conv1d(dim, dim, 5, padding=2)
        self.dropout = nn.Dropout(dropout)
        nn.init.zeros_(self.conv2.weight)
        nn.init.zeros_(self.conv2.bias)

    def forward(self, x):
        return x + self.conv2(self.dropout(F.silu(self.conv1(F.silu(self.norm(x))))))


class AudioEncoder(nn.Module):
    """逐列的音訊特徵與節拍位置 → U-Net 各解析度的條件"""

    def __init__(self, dim, dropout):
        super().__init__()
        self.mert = nn.Sequential(nn.Dropout(dropout), nn.Linear(MERT_DIM, dim))
        self.mel = nn.Sequential(nn.Dropout(dropout), nn.Linear(MEL_DIM * MEL_SUB, dim), nn.SiLU(), nn.Linear(dim, dim))
        self.no_audio = nn.Parameter(torch.zeros(dim))
        self.phase = nn.Embedding(ROWS_PER_BEAT, dim)
        self.beat = nn.Embedding(MAX_BEAT + 1, dim)     # 最後一個代表「不知道是第幾拍」
        self.speed = nn.Linear(1, dim)
        self.stem = nn.Sequential(AudioBlock(dim, dropout), AudioBlock(dim, dropout))
        self.down = nn.ModuleList(nn.Conv1d(dim, dim, f, stride=f) for f in FACTORS)
        self.blocks = nn.ModuleList(nn.Sequential(AudioBlock(dim, dropout), AudioBlock(dim, dropout)) for _ in FACTORS)

    def forward(self, c, drop_audio):
        sound = self.mert(c["mert"]) + self.mel(c["mel"])
        sound = torch.where(drop_audio[:, None, None], self.no_audio.to(sound.dtype), sound)
        speed = torch.log(c["row_ms"].float().clamp(4, 400) / 30).unsqueeze(-1)
        x = sound + self.phase(c["phase"]) + self.beat(c["beat"]) + self.speed(speed)
        levels = [self.stem(x.transpose(1, 2))]
        for down, block in zip(self.down, self.blocks):
            levels.append(block(down(levels[-1])))
        return [l.transpose(1, 2) for l in levels]


class ChartUNet(nn.Module):
    def __init__(self, channels=(96, 128, 192, 256), audio_dim=192, emb_dim=384, dropout=0.1):
        super().__init__()
        self.config = dict(channels=tuple(channels), audio_dim=audio_dim, emb_dim=emb_dim, dropout=dropout)
        self.strides = [math.prod(FACTORS[:i]) for i in range(len(channels))]
        self.audio = AudioEncoder(audio_dim, dropout)
        self.time = nn.Sequential(nn.Linear(256, emb_dim), nn.SiLU(), nn.Linear(emb_dim, emb_dim))
        self.style = nn.ModuleList(nn.Sequential(nn.Linear(128, emb_dim), nn.SiLU(), nn.Linear(emb_dim, emb_dim)) for _ in range(2))
        self.no_style = nn.Parameter(torch.zeros(2, emb_dim))

        res = lambda a, b: ResBlock(a, b, audio_dim, emb_dim, dropout)
        attn = lambda a: AttentionBlock(a, audio_dim, emb_dim, dropout)
        # 輸入 = 加噪的譜面 + 上一次預測的乾淨譜面（self-conditioning）
        self.stem = nn.Conv2d(6, channels[0], 3, padding=1)
        self.enc, self.down = nn.ModuleList(), nn.ModuleList()
        for i, c in enumerate(channels):
            self.enc.append(nn.ModuleList([res(c, c), attn(c), res(c, c), attn(c)]))
            if i < len(FACTORS):
                f = FACTORS[i]
                self.down.append(nn.Conv2d(c, channels[i + 1], (f, 1), stride=(f, 1)))
        c = channels[-1]
        self.mid = nn.ModuleList([res(c, c), attn(c), res(c, c)])
        self.dec, self.up = nn.ModuleList(), nn.ModuleList()
        for i in reversed(range(len(channels))):
            c = channels[i]
            self.dec.append(nn.ModuleList([res(c * 2, c), attn(c), res(c * 2, c), attn(c)]))
            if i > 0:
                self.up.append(nn.Conv2d(c, channels[i - 1], 3, padding=1))
        self.out = nn.Sequential(nn.GroupNorm(16, channels[0]), nn.SiLU(), nn.Conv2d(channels[0], 3, 3, padding=1))
        nn.init.zeros_(self.out[-1].weight)
        nn.init.zeros_(self.out[-1].bias)

    def forward(self, x, t, cond, self_cond=None, drop_audio=None, drop_style=None):
        """x: [B, 3, 列, 4]；t: [B]，0 = 乾淨、1 = 純雜訊。
        cond: mert, mel, row_ms, phase, beat（逐列）以及 style [B, 2] = 密度、長按比例。
        """
        b = len(x)
        none = torch.zeros(b, dtype=torch.bool, device=x.device)
        drop_audio = none if drop_audio is None else drop_audio
        drop_style = none if drop_style is None else drop_style
        emb = self.time(sinusoidal(t * 1000, 256))
        for i, scale in enumerate((50.0, 500.0)):  # 密度約 0~15、長按比例 0~1，放大到相近範圍
            s = self.style[i](sinusoidal(cond["style"][:, i] * scale, 128))
            emb = emb + torch.where(drop_style[:, None], self.no_style[i].to(s.dtype), s)
        emb = F.silu(emb)
        audio = self.audio(cond, drop_audio)

        h = self.stem(torch.cat([x, torch.zeros_like(x) if self_cond is None else self_cond], 1))
        skips = []
        for i, (r1, a1, r2, a2) in enumerate(self.enc):
            h = a1(r1(h, audio[i], emb), audio[i], emb, self.strides[i])
            skips.append(h)
            h = a2(r2(h, audio[i], emb), audio[i], emb, self.strides[i])
            skips.append(h)
            if i < len(self.down):
                h = self.down[i](h)
        r1, a1, r2 = self.mid
        h = r2(a1(r1(h, audio[-1], emb), audio[-1], emb, self.strides[-1]), audio[-1], emb)
        for k, (r1, a1, r2, a2) in enumerate(self.dec):
            i = len(self.enc) - 1 - k
            h = a1(r1(torch.cat([h, skips.pop()], 1), audio[i], emb), audio[i], emb, self.strides[i])
            h = a2(r2(torch.cat([h, skips.pop()], 1), audio[i], emb), audio[i], emb, self.strides[i])
            if k < len(self.up):
                h = self.up[k](F.interpolate(h, scale_factor=(FACTORS[i - 1], 1), mode="nearest"))
        return self.out(h).float()
