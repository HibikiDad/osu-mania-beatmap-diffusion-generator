"""輸出資料夾裡可以遊玩的 .osz。只讀壓縮檔中的 .osu，不必解開整首歌。"""
import filecmp
import os
import re
import tempfile
import threading
import zipfile

from .jobs import Refused

MAX_OSU = 10 * 2 ** 20
MAX_IMAGE = 30 * 2 ** 20


def read_osz(path):
    """回傳歌曲資訊；沒有可以玩的難度時丟出 ValueError。"""
    from chart import KEYS, parse_lines
    with zipfile.ZipFile(path) as z:
        # osu! 在 Windows 上不分大小寫，檔名常常對不起來
        names = {name.lower(): name for name in z.namelist()}
        charts, song, reason = [], None, "裡面沒有譜面"
        for item in z.infolist():
            if not item.filename.lower().endswith(".osu") or item.file_size > MAX_OSU:
                continue
            text = z.read(item).decode("utf-8-sig", "replace")
            try:
                chart = parse_lines(text.splitlines())
            except (ValueError, IndexError):
                reason = "譜面的格式不正確"
                continue
            if chart.mode != 3 or chart.keys != KEYS or not chart.notes or not chart.red_lines:
                reason = "沒有 4K 的 osu!mania 譜面"
                continue
            folder = item.filename.rpartition("/")[0]
            image = names.get("/".join(filter(None, [folder, chart.image.replace("\\", "/")])).lower()) if chart.image else None
            unicode = dict(re.findall(r"^(TitleUnicode|ArtistUnicode):(.*)$", text, re.M))
            if song is None:
                song = {"title": unicode.get("TitleUnicode", "").strip() or chart.title or "未命名",
                        "artist": unicode.get("ArtistUnicode", "").strip() or chart.artist or "未知", "image": image}
            song["image"] = song["image"] or image
            bpms = [60000 / r.beat_length for r in chart.red_lines]
            charts.append({"file": item.filename, "name": chart.version or "譜面", "notes": len(chart.notes),
                           "bpm": [round(min(bpms), 1), round(max(bpms), 1)]})
    if not charts:
        raise ValueError(reason)
    return {**song, "charts": sorted(charts, key=lambda c: c["notes"])}


class Library:
    def __init__(self):
        self.lock = threading.Lock()
        self.cache = {}   # 路徑 → ((修改時間, 大小), 資訊)

    def _entry(self, path, stamp):
        with self.lock:
            if path not in self.cache or self.cache[path][0] != stamp:
                try:
                    info = read_osz(path)
                except (ValueError, OSError, zipfile.BadZipFile, RuntimeError, NotImplementedError) as error:
                    info = {"error": str(error) if isinstance(error, ValueError) else "檔案損壞或無法讀取"}
                self.cache[path] = stamp, info
            return self.cache[path][1]

    def _files(self, folder):
        if not os.path.isdir(folder):
            return {}
        with os.scandir(folder) as entries:
            return {e.name: e.stat() for e in entries if e.is_file() and e.name.lower().endswith(".osz")}

    def songs(self, folder):
        """最近的在最前面。"""
        result = []
        files = self._files(folder)
        for name, stat in sorted(files.items(), key=lambda x: -x[1].st_mtime):
            info = dict(self._entry(os.path.join(folder, name), (stat.st_mtime_ns, stat.st_size)))
            result.append({"file": name, "version": str(stat.st_mtime_ns), **info, "image": bool(info.get("image"))})
        return result

    def path(self, folder, name):
        """只接受資料夾裡實際存在的檔案，不能指到別的地方。"""
        if name not in self._files(folder):
            raise Refused("找不到這個檔案，可能已經被移走")
        return os.path.join(folder, name)

    def image(self, folder, name):
        """回傳 (圖片內容, 副檔名)"""
        path = self.path(folder, name)
        stat = os.stat(path)
        image = self._entry(path, (stat.st_mtime_ns, stat.st_size)).get("image")
        if not image:
            raise Refused("沒有封面")
        with zipfile.ZipFile(path) as z:
            if z.getinfo(image).file_size > MAX_IMAGE:
                raise Refused("封面太大")
            return z.read(image), os.path.splitext(image)[1].lower()

    def add(self, folder, name, save):
        """save(路徑) 負責寫入內容。確認能玩才放進資料夾，同名時加編號。回傳檔名。"""
        name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name.replace("\\", "/").rsplit("/", 1)[-1]).strip(" .")
        stem = name[:-4] if name.lower().endswith(".osz") else name
        stem = stem[:150].strip(" .") or "譜面"
        os.makedirs(folder, exist_ok=True)
        handle, part = tempfile.mkstemp(".part", "import-", folder)
        os.close(handle)
        try:
            save(part)
            try:
                read_osz(part)
            except ValueError as error:
                raise Refused(str(error)) from None
            except (OSError, zipfile.BadZipFile, RuntimeError, NotImplementedError):
                raise Refused("檔案損壞或不是 .osz") from None
            n, target = 1, os.path.join(folder, stem + ".osz")
            while os.path.exists(target):
                if filecmp.cmp(part, target, shallow=False):
                    return os.path.basename(target)   # 已經匯入過
                n += 1
                target = os.path.join(folder, f"{stem} ({n}).osz")
            os.rename(part, target)
            return os.path.basename(target)
        finally:
            if os.path.exists(part):
                os.remove(part)
