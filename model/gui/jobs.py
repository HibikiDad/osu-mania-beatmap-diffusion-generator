"""歌曲清單與背景工作。偵測節拍與生成都在同一個執行緒依序進行，畫面才不會卡住，也不會搶記憶體。

紅線在這裡一律以實際起音為準（和聽到的聲音對齊），寫進 .osz 前才換成 osu! 的時間。
這個檔案不可以在最上層匯入 torch，視窗才能馬上開啟。
"""
import math
import os
import re
import shutil
import threading
import time
import traceback
import uuid
from dataclasses import dataclass, field

BUSY = ("detecting", "generating")
WAITING = ("wait-detect", "wait-generate")
MERT_BATCH = 2   # 一次 2 段約需 1.8 GB 顯示記憶體，8 段要 4.2 GB


class Cancelled(Exception):
    pass


class Refused(Exception):
    """使用者的操作不合理，訊息會直接顯示在畫面上。"""


@dataclass
class Song:
    id: str
    folder: str            # 這首歌的暫存資料夾
    source: str            # 使用者加入的檔案
    title: str
    artist: str = ""
    status: str = "wait-detect"   # wait-detect、detecting、ready、manual、wait-generate、generating、done、failed
    message: str = ""
    progress: float = 0.0
    remaining: float | None = None   # 估計還要幾秒
    level: int | None = None         # 正在生成第幾個難度
    audio: str = ""        # 放進 .osz 的音檔，畫面播放的也是它
    cover: str = ""        # 封面 JPG
    duration: float = 0.0  # ms
    red_lines: list = field(default_factory=list)
    output: str = ""
    result: dict | None = None       # 最近一次完成的設定與各難度的音符數
    stale: bool = False    # 完成後又改了歌名或節拍，.osz 還是舊的
    images: dict = field(default_factory=dict)   # 難度 → (版本, 名稱, 3*列*4 位元組)
    cover_version: int = 0  # 每次更換都不同，畫面才知道要重新讀取
    request: dict | None = None
    cancel: bool = False

    def view(self):
        lines = [{"time": r.time, "beatLength": r.beat_length, "meter": r.meter} for r in self.red_lines]
        return {"id": self.id, "title": self.title, "artist": self.artist, "status": self.status,
                "message": self.message, "progress": self.progress, "remaining": self.remaining, "level": self.level,
                "playable": bool(self.audio), "cover": self.cover_version if self.cover else 0,
                "duration": self.duration, "redLines": lines,
                "output": os.path.basename(self.output), "result": self.result, "stale": self.stale,
                "images": [{"level": k, "version": v[0], "name": v[1], "rows": len(v[2]) // 12}
                           for k, v in sorted(self.images.items())]}


def number(value, low, high, name):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) \
            or not low <= value <= high:
        raise Refused(f"{name}要在 {low:g}～{high:g} 之間")
    return value


def read_lines(data, duration):
    from chart import RedLine
    if not isinstance(data, list) or not 1 <= len(data) <= 1000:
        raise Refused("至少要有一段節拍")
    lines = []
    for item in data:
        if not isinstance(item, dict):
            raise Refused("節拍的格式不正確")
        beat = number(item.get("beatLength"), 1, 1e6, "每拍長度")
        number(60000 / beat, 20, 999, "BPM ")
        time_ms = number(item.get("time"), -60000, duration + 60000, "時間")
        lines.append(RedLine(float(time_ms), float(beat), int(number(item.get("meter"), 1, 15, "每小節的拍數"))))
    return sorted(lines, key=lambda r: r.time)


def read_request(data):
    levels = data.get("levels")
    if not isinstance(levels, list) or not 1 <= len(levels) <= 4:
        raise Refused("至少要選一個難度")
    clean = [{"name": re.sub(r"\s+", " ", str(x.get("name", ""))).strip()[:40] or "AI",
              "density": float(number(x.get("density"), 1, 12, "密度"))} for x in levels]
    return {"levels": clean, "hold": float(number(data.get("hold"), 0, 1, "長按比例")),
            "steps": int(number(data.get("steps"), 4, 200, "去噪步數")),
            "seed": int(number(data.get("seed"), 0, 2 ** 31 - 1, "種子"))}


def why_no_gpu():
    """顯卡版卻只能用 CPU 時，說明原因。回傳空字串表示本來就是 CPU 版。"""
    import ctypes
    import torch
    if not torch.version.cuda:
        return ""
    if torch.cuda.is_available():   # 偵測得到，但實際計算失敗
        return "這張 NVIDIA 顯示卡太舊，改用 CPU 運算，一首歌需要幾分鐘"
    version = ctypes.c_int()
    try:
        ctypes.WinDLL("nvcuda.dll").cuDriverGetVersion(ctypes.byref(version))
    except (OSError, AttributeError):
        return "找不到 NVIDIA 顯示卡，改用 CPU 運算，一首歌需要幾分鐘"
    if 0 < version.value < int(torch.version.cuda.split(".")[0]) * 1000:
        return "NVIDIA 驅動程式太舊，目前改用 CPU 運算。更新驅動程式後就能使用顯示卡"
    return "找不到 NVIDIA 顯示卡，改用 CPU 運算，一首歌需要幾分鐘"


class Engine:
    """實際的運算。第一次用到才載入模型。"""

    def __init__(self, device=None):
        self.wanted = device
        self.device = self.detector = self.generator = None

    def start(self):
        """回傳 (裝置, 顯示名稱, 要告訴使用者的事)"""
        import torch
        from features import default_device
        self.device = self.wanted or default_device()
        if self.device == "cuda":
            return self.device, torch.cuda.get_device_name(), ""
        return self.device, "CPU", "" if self.wanted else why_no_gpu()

    def open(self, source, folder):
        """回傳 (歌名, 作者, 要播放的音檔, 封面)"""
        from make_osz import pack_audio, read_cover, song_names
        return *song_names(source), pack_audio(source, folder)[0], read_cover(source, folder)

    def cover(self, source, out):
        from make_osz import convert_cover
        return convert_cover(source, out)

    def set_cover(self, osz, cover):
        from make_osz import set_cover
        set_cover(osz, cover)

    def read(self, audio):
        """回傳 (波形, 長度 ms)"""
        from features import SR, load_audio
        wav = load_audio(audio)
        return wav, len(wav) / SR * 1000

    def detect(self, wav):
        from beats import BeatDetector
        self.detector = self.detector or BeatDetector(self.device)
        return self.detector(wav)

    def features(self, audio, cache, on_part):
        """特徵和節拍無關，存在暫存資料夾重複使用。"""
        import torch
        from features import load_audio
        if os.path.exists(cache):
            return torch.load(cache)
        result = self.load().prepare(load_audio(audio), batch=MERT_BATCH, on_part=on_part)
        torch.save(result, cache)
        return result

    def load(self):
        from generate import Generator
        self.generator = self.generator or Generator(device=self.device)
        return self.generator

    def generate(self, features, red_lines, **options):
        from make_osz import to_osu_time
        return self.load()(features, to_osu_time(red_lines), **options)

    def write(self, out, audio, title, artist, red_lines, charts, cover):
        from make_osz import to_osu_time, write_osz
        write_osz(out, audio, title, artist, to_osu_time(red_lines), charts, cover)


class Studio:
    def __init__(self, engine, work, output, notice=""):
        self.engine, self.work, self.output = engine, work, output
        self.notice = notice   # 開啟程式時要讓使用者知道的事
        self.songs = {}
        self.queue = []
        self.changed = threading.Condition(threading.RLock())
        self.version = 0
        self.device = self.device_name = None
        self.device_note = ""
        self.default_steps = None
        self.error = ""
        os.makedirs(work, exist_ok=True)
        threading.Thread(target=self._work, daemon=True).start()

    # ---- 給介面呼叫 ----

    def view(self):
        with self.changed:
            return {"version": self.version, "device": self.device, "deviceName": self.device_name,
                    "deviceNote": self.device_note, "error": self.error,
                    "output": self.output, "notice": self.notice,
                    "defaultSteps": self.default_steps,
                    "songs": [s.view() for s in self.songs.values()]}

    def wait(self, since, timeout=10):
        """等到狀態和 since 不同才回傳，畫面就不必一直重複詢問。"""
        with self.changed:
            self.changed.wait_for(lambda: self.version != since, timeout)
            return self.view()

    def busy(self):
        with self.changed:
            return bool(self.queue) or any(s.status in BUSY for s in self.songs.values())

    def new_file(self, name):
        """準備一個新的位置讓使用者的檔案寫入，回傳 (編號, 路徑)。"""
        name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name.replace("\\", "/").rsplit("/", 1)[-1]).strip(" .")
        stem, extension = os.path.splitext(name)
        key = uuid.uuid4().hex[:12]
        folder = os.path.join(self.work, key)
        os.makedirs(folder)
        return key, os.path.join(folder, f"{stem[:100] or '歌曲'}{extension[:10]}")

    def add(self, key, path):
        with self.changed:
            self.songs[key] = Song(key, os.path.dirname(path), path, os.path.splitext(os.path.basename(path))[0])
            self._enqueue(key)

    def update(self, key, data):
        """修改歌名、作者或節拍。"""
        with self.changed:
            song = self._idle(key)
            changes = {}
            for name in ("title", "artist"):
                if name in data:
                    changes[name] = re.sub(r"\s+", " ", str(data[name])).strip()[:200]
            if changes.get("title") == "":
                raise Refused("歌名不能是空的")
            if "redLines" in data:
                if not song.audio:
                    raise Refused("這個檔案無法播放")
                changes["red_lines"] = read_lines(data["redLines"], song.duration)
                changes.update(status="ready", message="")
            if song.result:
                changes.update(status="ready", stale=True)
            self._set(song, **changes)

    def set_cover(self, key, upload):
        """更換封面；upload 是空字串時移除。已經生成的 .osz 直接更新，不必重新生成。"""
        with self.changed:
            song = self._idle(key)
            if not song.audio:
                raise Refused("這個檔案無法播放")
        cover = ""
        if upload:
            try:
                cover = self.engine.cover(upload, os.path.join(song.folder, f"cover-{uuid.uuid4().hex[:8]}.jpg"))
            except ValueError as error:
                raise Refused(str(error)) from None
        with self.changed:
            self._idle(key)
            if song.output and os.path.exists(song.output):
                try:
                    self.engine.set_cover(song.output, cover)
                except PermissionError:
                    raise Refused("無法更新 .osz，請先關閉正在使用它的程式") from None
            self._set(song, cover=cover, cover_version=song.cover_version + 1)

    def set_output(self, folder):
        """更改輸出位置。已經生成的檔案留在原處。"""
        folder = os.path.abspath(folder)
        with self.changed:
            if any(s.status in ("wait-generate", "generating") for s in self.songs.values()):
                raise Refused("生成中不能更改輸出位置")
            try:
                os.makedirs(folder, exist_ok=True)
                test = os.path.join(folder, f".{uuid.uuid4().hex}.tmp")
                with open(test, "w"):
                    pass
                os.remove(test)
            except OSError:
                raise Refused("無法在這個位置寫入檔案，請換一個資料夾") from None
            self.output, self.notice = folder, ""
            self._touch()

    def detect(self, key):
        with self.changed:
            song = self._idle(key)
            self._set(song, status="wait-detect", message="")
            self._enqueue(key)

    def generate(self, key, data):
        with self.changed:
            song = self._idle(key)
            if not song.red_lines:
                raise Refused("要先設定節拍")
            self._set(song, request=read_request(data), status="wait-generate", message="")
            self._enqueue(key)

    def cancel(self, key):
        with self.changed:
            song = self._find(key)
            if key in self.queue:
                self.queue.remove(key)
                self._rest(song)
            elif song.status in BUSY:
                song.cancel = True
                self._set(song, message="取消中…")

    def remove(self, key):
        with self.changed:
            song = self._find(key)
            song.cancel = True
            if key in self.queue:
                self.queue.remove(key)
            del self.songs[key]
            self._touch()
            if song.status not in BUSY:  # 執行中的由工作執行緒收尾
                shutil.rmtree(song.folder, ignore_errors=True)

    def image(self, key, level):
        with self.changed:
            return self._find(key).images.get(level, (0, "", b""))[2]

    def path(self, key, kind):
        with self.changed:
            path = getattr(self._find(key), kind)
        if not path or not os.path.exists(path):
            raise Refused("找不到檔案")
        return path

    # ---- 內部 ----

    def _touch(self):
        with self.changed:
            self.version += 1
            self.changed.notify_all()

    def _set(self, song, **values):
        with self.changed:
            for k, v in values.items():
                setattr(song, k, v)
            self._touch()

    def _find(self, key):
        if key not in self.songs:
            raise Refused("這首歌已經移除")
        return self.songs[key]

    def _idle(self, key):
        song = self._find(key)
        if song.status in BUSY + WAITING:
            raise Refused("這首歌正在處理中")
        return song

    def _enqueue(self, key):
        self.songs[key].cancel = False
        self.queue.append(key)
        self._touch()

    def _rest(self, song, message=""):
        """取消後回到先前的狀態。"""
        status = "done" if song.result and not song.stale else "ready" if song.red_lines else "manual"
        self._set(song, status=status, message=message, progress=0, remaining=None, level=None)

    def _next(self):
        """偵測節拍很快，排在生成前面，使用者才能先檢查。"""
        self.changed.wait_for(lambda: self.queue)
        key = next((k for k in self.queue if self.songs[k].status == "wait-detect"), self.queue[0])
        self.queue.remove(key)
        song = self.songs[key]
        self._set(song, status="detecting" if song.status == "wait-detect" else "generating", progress=0)
        return song

    def _work(self):
        try:
            device, self.device_name, self.device_note = self.engine.start()
            from make_osz import default_steps
            self.default_steps, self.device = default_steps(device), device
        except Exception as error:
            traceback.print_exc()
            self.error = f"無法啟動運算程式：{error}"
            self._touch()
            return
        self._touch()
        while True:
            with self.changed:
                song = self._next()
            detecting = song.status == "detecting"
            try:
                (self._detect if detecting else self._generate)(song)
            except Cancelled:
                self._rest(song)
            except Exception as error:
                traceback.print_exc()
                text = str(error) or type(error).__name__
                if "out of memory" in text.lower():
                    text = "記憶體不足，請先關閉其他使用顯示卡的程式"
                if detecting and song.audio:
                    self._set(song, status="manual", message=f"偵測失敗：{text}", red_lines=[])
                else:
                    self._set(song, status="failed", message=text, progress=0, remaining=None, level=None)
            with self.changed:
                if song.id not in self.songs:
                    shutil.rmtree(song.folder, ignore_errors=True)

    def _check(self, song):
        if song.cancel:
            raise Cancelled

    def _detect(self, song):
        self._set(song, message="讀取音檔…")
        if song.audio:
            wav, _ = self.engine.read(song.audio)
        else:
            title, artist, audio, cover = self.engine.open(song.source, song.folder)
            wav, duration = self.engine.read(audio)
            self._set(song, title=title, artist=artist, audio=audio, duration=duration,
                      cover=cover, cover_version=1)
        self._check(song)
        self._set(song, message="偵測節拍…")
        lines = self.engine.detect(wav)
        self._check(song)
        self._set(song, status="ready", message="", red_lines=lines)

    def _generate(self, song):
        request = song.request
        levels, steps = request["levels"], request["steps"]
        self._set(song, message="載入模型…", images={}, remaining=None, level=None)

        def on_part(done):
            self._check(song)
            self._set(song, progress=0.1 * done)
        self.engine.load()
        self._check(song)
        self._set(song, message="分析音樂…")
        features = self.engine.features(song.audio, os.path.join(song.folder, "features.pt"), on_part)

        charts = []
        began, first = None, None
        for i, level in enumerate(levels):
            def on_step(done, total, image):
                nonlocal began, first
                self._check(song)
                count = i * steps + done
                # 第一步包含暖機，不列入估計
                if count == 1:
                    began, first = time.monotonic(), count
                remaining = None
                if began and count > first:
                    remaining = (time.monotonic() - began) / (count - first) * (len(levels) * steps - count)
                pixels = ((image.clamp(-1, 1) + 1) * 127.5).byte().cpu().numpy().tobytes()
                with self.changed:
                    song.images[i] = (self.version + 1, level["name"], pixels)
                    self._set(song, level=i, message=f"{level['name']}：{done} / {total} 步", remaining=remaining,
                              progress=0.1 + 0.88 * count / (len(levels) * steps))
            notes = self.engine.generate(features, song.red_lines, density=level["density"], hold_ratio=request["hold"],
                                         steps=steps, seed=request["seed"], on_step=on_step)
            if not notes:
                raise RuntimeError("沒有生成任何音符，請檢查節拍設定")
            charts.append((f"level{i + 1}", level["name"], notes))

        self._check(song)
        self._set(song, message="打包…", remaining=None, level=None)
        out = self._output_path(song)
        self.engine.write(out, song.audio, song.title, song.artist, song.red_lines, charts, song.cover)
        self._set(song, status="done", message="", progress=1, output=out, stale=False, result={
            "seed": request["seed"], "levels": [{"name": name, "notes": len(notes)} for _, name, notes in charts]})

    def _output_path(self, song):
        """同一首歌重新生成會覆寫自己的檔案；已存在的其他檔案一律不覆寫，改加編號。"""
        from make_osz import file_name
        name = file_name(song.title, song.artist)
        stem = name[:-len(".osz")]
        where, current = os.path.split(song.output)
        if where == self.output and re.fullmatch(re.escape(stem) + r"( \(\d+\))?\.osz", current):
            return song.output
        n = 1
        while os.path.exists(os.path.join(self.output, name)):
            n += 1
            name = f"{stem} ({n}).osz"
        return os.path.join(self.output, name)
