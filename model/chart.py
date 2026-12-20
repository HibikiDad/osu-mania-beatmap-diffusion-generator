"""解析 .osu，並把譜面放到「列」格線上（一列 = 1/12 拍）。

每一列都有自己的時間，所以變速歌曲只是列與列的間距不同，矩陣格式與單一 BPM 完全一樣。
"""
import math
import os
from dataclasses import dataclass, field

import numpy as np

ROWS_PER_BEAT = 12
KEYS = 4
EMPTY, NOTE, HOLD = 0, 1, 2


@dataclass
class RedLine:
    time: float         # ms
    beat_length: float  # ms
    meter: int


@dataclass
class OsuChart:
    path: str
    audio: str = ""
    title: str = ""
    artist: str = ""
    version: str = ""
    image: str = ""     # 封面檔名
    mode: int = 0
    keys: int = 0
    red_lines: list = field(default_factory=list)
    notes: list = field(default_factory=list)  # (軌道, 開始 ms, 結束 ms)；點按的開始 = 結束


def parse_osu(path):
    with open(path, encoding="utf-8-sig", errors="replace") as f:
        return parse_lines(f, path)


def parse_lines(lines, path=""):
    """lines 是 .osu 的每一行；path 只用來組出音檔的路徑。"""
    chart = OsuChart(path)
    section = None
    objects = []
    for line in lines:
        line = line.strip()
        if not line or line.startswith("//"):
            continue
        if line.startswith("[") and line.endswith("]"):
            section = line[1:-1]
        elif section in ("General", "Metadata", "Difficulty") and ":" in line:
            key, value = (s.strip() for s in line.split(":", 1))
            if key == "AudioFilename":
                chart.audio = os.path.join(os.path.dirname(path), value)
            elif key == "Mode":
                chart.mode = int(value)
            elif key == "CircleSize":
                chart.keys = int(float(value))
            elif key in ("Title", "Artist", "Version"):
                setattr(chart, key.lower(), value)
        elif section == "Events":
            # 背景圖片：0,0,"檔名",0,0
            p = line.split(",")
            if len(p) >= 3 and p[0].strip() == "0" and not chart.image:
                chart.image = p[2].strip().strip('"')
        elif section == "TimingPoints":
            p = line.split(",")
            # 第 7 欄為 1（或舊格式沒有這一欄）是紅線
            if len(p) >= 2 and (len(p) < 7 or p[6].strip() == "1") and float(p[1]) > 0:
                meter = int(p[2]) if len(p) > 2 and int(p[2]) > 0 else 4
                chart.red_lines.append(RedLine(float(p[0]), float(p[1]), meter))
        elif section == "HitObjects":
            objects.append(line.split(","))

    chart.red_lines.sort(key=lambda r: r.time)
    for p in objects:
        if len(p) < 5 or chart.keys <= 0:
            continue
        col = min(chart.keys - 1, max(0, math.floor(float(p[0]) * chart.keys / 512)))
        start = float(p[2])
        end = float(p[5].split(":")[0]) if int(p[3]) & 128 and len(p) > 5 else start
        chart.notes.append((col, start, max(start, end)))
    chart.notes.sort(key=lambda n: (n[1], n[0]))
    return chart


@dataclass
class Grid:
    """每一列的時間與節拍位置。"""
    time: np.ndarray     # ms，遞增
    row_ms: np.ndarray   # 這一列的長度（ms），也就是當地的速度
    phase: np.ndarray    # 在一拍裡的位置 0~11
    beat: np.ndarray     # 在小節裡的第幾拍 0~meter-1

    def __len__(self):
        return len(self.time)


def build_grid(red_lines, end_ms, start_ms=0.0):
    """由紅線建立涵蓋 start_ms ~ end_ms 的格線。第一條紅線之前沿用它的速度往前延伸。"""
    if not red_lines:
        raise ValueError("沒有紅線")
    lines = []
    for r in red_lines:  # 同一時間有兩條時，後面的有效
        if lines and r.time - lines[-1].time < 1:
            lines.pop()
        lines.append(r)

    parts = []
    for i, r in enumerate(lines):
        step = r.beat_length / ROWS_PER_BEAT
        first = 0
        if i == 0 and r.time > start_ms:
            # 往前補整數拍，讓格線仍從拍點開始
            first = -int((r.time - start_ms) // r.beat_length) * ROWS_PER_BEAT
        stop = lines[i + 1].time if i + 1 < len(lines) else end_ms
        # 離下一條紅線不到半列就不放，避免兩列幾乎重疊
        count = max(0, math.ceil((stop - r.time) / step - 0.5))
        if count - first > 2_000_000:
            raise ValueError("紅線的 BPM 不合理")
        j = np.arange(first, count)
        parts.append((r.time + j * step,
                      np.full(len(j), step),
                      j % ROWS_PER_BEAT,
                      (j // ROWS_PER_BEAT) % r.meter))
    time, row_ms, phase, beat = (np.concatenate(x) for x in zip(*parts))
    return Grid(time.astype(np.float64), row_ms.astype(np.float32),
                phase.astype(np.int8), beat.astype(np.int16))


def nearest_rows(grid, times):
    times = np.asarray(times, dtype=np.float64)
    right = np.clip(np.searchsorted(grid.time, times), 1, len(grid) - 1)
    left = right - 1
    return np.where(times - grid.time[left] <= grid.time[right] - times, left, right)


def to_matrix(notes, grid):
    """回傳 (矩陣 [列, 4], 每顆音符開頭對到格線的誤差 ms)。"""
    matrix = np.zeros((len(grid), KEYS), dtype=np.int8)
    if not notes:
        return matrix, np.zeros(0)
    start = np.array([n[1] for n in notes])
    rows = nearest_rows(grid, start)
    ends = nearest_rows(grid, [n[2] for n in notes])
    # 先畫長按再畫開頭，長按尾端與下一顆同列時，下一顆不會被蓋掉
    for (col, _, _), a, b in zip(notes, rows, ends):
        matrix[a + 1:b + 1, col] = HOLD
    for (col, _, _), a in zip(notes, rows):
        matrix[a, col] = NOTE
    return matrix, np.abs(grid.time[rows] - start)


def from_matrix(matrix, grid):
    """to_matrix 的反向：矩陣 → (軌道, 開始 ms, 結束 ms)。沒有開頭的長按會被忽略。"""
    notes = []
    for col in range(matrix.shape[1]):
        column = matrix[:, col]
        for a in np.flatnonzero(column == NOTE):
            b = a
            while b + 1 < len(column) and column[b + 1] == HOLD:
                b += 1
            notes.append((col, float(grid.time[a]), float(grid.time[b])))
    notes.sort(key=lambda n: (n[1], n[0]))
    return notes


def background(image_file):
    """.osu 裡指定封面的段落"""
    return ["[Events]", f'0,0,"{image_file}",0,0', ""] if image_file else []


def write_osu(path, notes, red_lines, audio_file, title="", artist="", version="", image_file=""):
    lines = ["osu file format v14", "", "[General]", f"AudioFilename: {audio_file}", "Mode: 3", "",
             "[Metadata]", f"Title:{title}", f"TitleUnicode:{title}", f"Artist:{artist}", f"ArtistUnicode:{artist}",
             "Creator:AI", f"Version:{version}", "",
             "[Difficulty]", "HPDrainRate:7", f"CircleSize:{KEYS}", "OverallDifficulty:7",
             "ApproachRate:5", "SliderMultiplier:1.4", "SliderTickRate:1", "", *background(image_file), "[TimingPoints]"]
    lines += [f"{r.time:.10g},{r.beat_length:.12g},{r.meter},1,0,70,1,0" for r in red_lines]
    lines += ["", "[HitObjects]"]
    for col, start, end in notes:
        x, a, b = int((col + 0.5) * 512 / KEYS), round(start), round(end)
        lines.append(f"{x},192,{a},128,0,{b}:0:0:0:0:" if b > a else f"{x},192,{a},1,0,0:0:0:0:")
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(lines) + "\n")
