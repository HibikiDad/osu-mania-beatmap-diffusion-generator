"""從音檔偵測節拍，整理成紅線。支援變動 BPM。

python -X utf8 model/beats.py 歌曲.mp3

1. beat_this 找出拍點與小節開頭（會有漏拍、半拍、忽然變成兩倍速等錯誤）。
2. 從各種長度的片段擬合出許多「候選速度」，再用 Viterbi 選出每個拍點屬於哪一個，
   換速度要付代價，所以固定 BPM 的歌會自然收斂成一條紅線。
3. 用實際的起音能量微調相位，因為 beat_this 的拍點會晚十幾毫秒。

時間以實際聽到的起音為準（osu! 譜面的時間要再早 OSU_EARLY_MS）。
"""
import argparse

import numpy as np

from chart import RedLine

FPS = 50
LATE_MS = 14.0          # beat_this 的拍點平均偏晚多少（資料集實測）
ONSET_HOP_MS = 2.0
MIN_BPM = 110.0         # 整首歌以兩倍或一半換算到 110～220 BPM，資料集的譜面大多在這裡

# (拍點的正常誤差 ms, 換一次速度的代價)。一般歌曲用第一組；拍點大多對不上時（鋼琴、古典等自由速度）改用第二組。
STEADY = (20.0, 70.0)
FREE = (12.0, 12.0)
FREE_WHEN = 0.3         # 對不上的拍點超過這個比例
OUTLIER = 5.0           # 單一拍點的代價上限
HALF_BEAT_COST = 1.0    # 拍點落在半拍上的代價
ROUND_MS = 12.0         # BPM 取整後，段落頭尾允許的偏移


def peaks(logits, threshold=0.0):
    """回傳 ±3 幀內最大的位置（ms），用重心取得比一幀（20 ms）更細的時間。"""
    padded = np.pad(logits, 3, constant_values=-np.inf)
    windows = np.lib.stride_tricks.sliding_window_view(padded, 7)
    found = []
    for i in np.flatnonzero((logits >= windows.max(1)) & (logits > threshold)):
        if found and i - found[-1][0] <= 2:
            continue
        a, b = max(0, i - 2), min(len(logits), i + 3)
        p = 1 / (1 + np.exp(-logits[a:b]))
        found.append((i, float((np.arange(a, b) * p).sum() / p.sum())))
    return np.array([x for _, x in found]) * 1000 / FPS


def residual(times, period, start):
    """每個拍點離最近的半拍多遠，以及是不是落在半拍上。"""
    k = np.round((times - start) / period * 2)
    return times - start - k * period / 2, k.astype(int) % 2 == 1


def fit_line(times, period, rounds=4):
    """從大略的週期開始，對拍點做抗離群值的直線擬合。回傳 (每拍 ms, 某一拍的時間)。"""
    x = np.concatenate([[0], np.cumsum(np.round(np.diff(times) / period * 2) / 2)])
    start = np.median(times - x * period)
    for _ in range(rounds):
        w = 1 / np.maximum(1, np.abs(times - start - x * period) / 20) ** 2
        mx, my = np.average(x, weights=w), np.average(times, weights=w)
        spread = np.sum(w * (x - mx) ** 2)
        if spread < 1e-6:
            break
        period = np.sum(w * (x - mx) * (times - my)) / spread
        start = my - period * mx
        if not 100 < period < 2000:
            return None
        x = np.round((times - start) / period * 2) / 2
    return period, start


def global_period(times, low, high):
    """整首歌最一致的固定週期。拍點若都落在週期的整數或半整數倍，折疊後的相位會集中。"""
    span = times[-1] - times[0]
    freq = np.arange(1 / high, 1 / low, 0.1 / span)
    folded = np.zeros(len(freq))
    for part in np.array_split(np.arange(len(freq)), max(1, len(freq) // 2000)):
        angle = 2j * np.pi * np.outer(freq[part], times)
        folded[part] = np.abs(np.exp(angle).mean(1)) + np.abs(np.exp(2 * angle).mean(1))
    return 1 / freq[int(np.argmax(folded))]


def candidates(times, center):
    """候選速度線 [(每拍 ms, 起點)]。每個片段的週期都先換算到 center 附近的一個八度內。"""
    low, high = center / np.sqrt(2), center * np.sqrt(2)
    lines = [(p, s) for p in [global_period(times, low, high)]
             for s in [np.angle(np.exp(2j * np.pi * times / p).mean()) / (2 * np.pi) * p]]
    n = len(times)
    for size in (6, 12, 24, 48, 96, n):
        for a in range(0, max(1, n - size // 2), max(1, size // 3)):
            part = times[a:a + size]
            if len(part) < 4:
                continue
            period = np.median(np.diff(part))
            while period > high:
                period /= 2
            while period < low:
                period *= 2
            line = fit_line(part, period)
            if line and low * 0.97 < line[0] < high * 1.03:
                lines.append(line)
    return lines


def assign(times, lines, sigma, switch_cost):
    """Viterbi：每個拍點選一條速度線，使誤差與換速度的總代價最小。"""
    cost = np.empty((len(times), len(lines)))
    for j, (period, start) in enumerate(lines):
        r, half = residual(times, period, start)
        cost[:, j] = np.minimum(OUTLIER, (r / sigma) ** 2 + half * HALF_BEAT_COST)
    total = cost[0].copy()
    back = np.zeros(cost.shape, int)
    for i in range(1, len(times)):
        best = int(np.argmin(total))
        switch = total[best] + switch_cost < total
        back[i] = np.where(switch, best, np.arange(len(lines)))
        total = np.where(switch, total[best] + switch_cost, total) + cost[i]
    path = [int(np.argmin(total))]
    for i in range(len(times) - 1, 0, -1):
        path.append(back[i][path[-1]])
    path = np.array(path[::-1])
    cuts = [0, *(np.flatnonzero(np.diff(path)) + 1), len(times)]
    return [(a, b, *lines[path[a]]) for a, b in zip(cuts, cuts[1:])]


def round_bpm(period, start, first, last):
    """BPM 很接近整數（或 .5）時取整，前提是整段累積的誤差小到聽不出來。"""
    bpm = 60000 / period
    for unit in (1.0, 0.5):
        near = 60000 / (round(bpm / unit) * unit)
        if abs(near / period - 1) * (last - first) / 2 < ROUND_MS:
            middle = start + round(((first + last) / 2 - start) / period) * period
            return near, middle
    return period, start


def center_period(times):
    """整首歌最常見的速度，換算到 MIN_BPM 以上的一個八度內。"""
    gaps = np.diff(times)
    octave = np.log2(gaps / (60000 / MIN_BPM)) % 1
    bins = np.arange(0, 1, 0.01)
    distance = np.abs((octave[None] - bins[:, None] + 0.5) % 1 - 0.5)
    weight = (np.exp(-(distance / 0.03) ** 2) * np.minimum(gaps, 1000)).sum(1)
    return 60000 / MIN_BPM * 2 ** (bins[int(np.argmax(weight))] - 1)


def segment(beats, lines, style):
    """回傳 [(起始拍點, 結束拍點, 每拍 ms, 某一拍的時間)] 與對不上的拍點比例。"""
    for _ in range(3):
        refined = []
        for a, b, period, start in assign(beats, lines, *style):
            good = beats[a:b][np.abs(residual(beats[a:b], period, start)[0]) < 40]
            line = (fit_line(good, period) if len(good) >= 4 else None) or (period, start)
            refined += [line, round_bpm(*line, beats[a], beats[b - 1])]
        lines = refined + lines[:400]
    result, missed = [], 0
    for a, b, period, start in assign(beats, lines, *style):
        period, start = round_bpm(period, start, beats[a], beats[b - 1])
        r, half = residual(beats[a:b], period, start)
        if half.mean() > 0.5:  # 多數拍點落在半拍上，表示拍子的位置差了半拍
            start += period / 2
        missed += int(np.sum(np.abs(r) > 45))
        result.append((beats[a], beats[b - 1], period, start))
    return result, missed / len(beats)


def to_red_lines(beats, bars):
    """拍點與小節開頭（ms）→ 紅線。"""
    if len(beats) < 8:
        raise ValueError("偵測不到穩定的節拍，需要手動指定 BPM 與第一拍的時間")
    lines = candidates(beats, center_period(beats))
    segments, missed = segment(beats, lines, STEADY)
    if missed > FREE_WHEN:
        segments, _ = segment(beats, lines, FREE)
    return place(segments, bars)


def place(segments, bars):
    """每段放一條紅線，並盡量放在小節開頭。"""
    found = []
    for first, last, period, start in segments:
        inside = bars[(bars > first - 40) & (bars < last + 40)]
        found.append(np.round((inside - start) / period).astype(int))
    gaps = np.concatenate([np.diff(x) for x in found] or [np.zeros(0)])
    meter = 3 if np.sum(gaps == 3) > np.sum((gaps == 4) | (gaps == 2) | (gaps == 8)) else 4

    lines = []
    for i, ((first, last, period, start), bar) in enumerate(zip(segments, found)):
        k = round((first - start) / period)
        # 前一段的最後一拍如果也在這條線上，它才是真正換速度的位置
        if i > 0 and abs(start + (k - 1) * period - segments[i - 1][1]) < 20:
            k -= 1
        wait = (int(np.bincount(bar % meter, minlength=meter).argmax()) - k) % meter if len(bar) else 0
        if i > 0 and wait:  # 換速度的位置不是小節開頭：先換速度，到小節開頭再重新起算
            lines.append(RedLine(float(start + k * period), float(period), meter))
            if start + (k + wait) * period > last:
                continue
        lines.append(RedLine(float(start + (k + wait) * period), float(period), meter))
    return lines


def onset_strength(wav):
    """起音能量，每 ONSET_HOP_MS 一個值。"""
    import torch
    from features import SR
    hop = int(SR * ONSET_HOP_MS / 1000)
    spec = torch.stft(wav, 512, hop, window=torch.hann_window(512), return_complex=True).abs()
    level = torch.log1p(spec * 2)
    step = 3  # 比較 6 ms 前後
    flux = (level[:, step:] - level[:, :-step]).clamp(min=0).mean(0)
    # flux[i] 的中心在第 i + step / 2 幀
    return torch.cat([torch.zeros(step // 2 + 1), flux]).numpy()


def align(red_lines, onset, reach_ms=36.0):
    """平移紅線，讓拍點落在起音能量最大的位置。夠長的段落各自校正，太短的沿用整首歌的平均。"""
    from chart import build_grid
    shifts = np.arange(-reach_ms, reach_ms + 1, ONSET_HOP_MS)
    grid = build_grid(red_lines, len(onset) * ONSET_HOP_MS)
    beats = grid.time[grid.phase == 0]
    at = np.clip(np.round((beats[:, None] + shifts) / ONSET_HOP_MS).astype(int), 0, len(onset) - 1)
    strength = onset[at]

    def best(rows):
        profile = np.pad(rows.mean(0), 2, mode="edge")
        return float(shifts[int(np.argmax(np.convolve(profile, np.hanning(7)[1:-1] / 3, mode="valid")))])

    overall = best(strength)
    edges = [0, *np.searchsorted(beats, [r.time - 1 for r in red_lines[1:]]), len(beats)]
    return [RedLine(r.time + (best(strength[a:b]) if b - a >= 32 else overall), r.beat_length, r.meter)
            for r, a, b in zip(red_lines, edges, edges[1:])]


def from_logits(beat, bar, onset):
    return align(to_red_lines(peaks(beat) - LATE_MS, peaks(bar) - LATE_MS), onset)


class BeatDetector:
    def __init__(self, device=None):
        from beat_this.inference import Audio2Frames
        from features import default_device, model_file
        self.model = Audio2Frames(checkpoint_path=model_file("beat_this.ckpt", "final0"),
                                  device=device or default_device())

    def __call__(self, wav):
        """wav 是 load_audio 的結果。"""
        import torch
        from features import SR
        with torch.no_grad():
            beat, bar = self.model(wav.numpy(), SR)
        return from_logits(beat.float().cpu().numpy(), bar.float().cpu().numpy(), onset_strength(wav))


def describe(red_lines):
    bpms = [60000 / r.beat_length for r in red_lines]
    if max(bpms) - min(bpms) < 1e-6:
        return f"{bpms[0]:.5g} BPM，第一拍 {red_lines[0].time:.0f} ms"
    changes = 1 + sum(abs(a - b) > 1e-6 for a, b in zip(bpms, bpms[1:]))
    return f"{min(bpms):.1f}～{max(bpms):.1f} BPM，共 {changes} 段"


if __name__ == "__main__":
    from features import load_audio
    p = argparse.ArgumentParser(description="偵測節拍並列出紅線")
    p.add_argument("audio")
    args = p.parse_args()
    lines = BeatDetector()(load_audio(args.audio))
    print(describe(lines))
    for r in lines:
        print(f"{r.time:9.0f} ms  {60000 / r.beat_length:7.2f} BPM  {r.meter}/4")
