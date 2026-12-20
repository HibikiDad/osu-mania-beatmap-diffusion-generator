"""電腦版介面的後端。用假的運算程式，不需要模型。"""
import ast
import http.client
import json
import os
import re
import sys
import tempfile
import threading
import time
import unittest
import zipfile
from pathlib import Path
from unittest import mock
from urllib.parse import quote

import torch

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
from chart import RedLine, write_osu  # noqa: E402
from gui.config import Config, default_output  # noqa: E402
from gui.jobs import Engine, Refused, Studio  # noqa: E402
from gui.library import Library  # noqa: E402
from gui.messages import LANGUAGES, TABLE, translate  # noqa: E402
from gui.server import Server  # noqa: E402

REQUEST = {"levels": [{"name": "普通", "density": 4.5}, {"name": "困難", "density": 6.5}], "hold": 0.2, "steps": 4, "seed": 1}


class FakeEngine:
    def __init__(self):
        self.gate = threading.Event()   # 放行後生成才會繼續
        self.gate.set()
        self.fail_detect = False

    def start(self):
        return "cpu", "CPU", ""

    def open(self, source, folder):
        if Path(source).read_bytes() == b"bad":
            raise ValueError("無法讀取音檔（bad）")
        return "歌", "人", source, ""

    def cover(self, source, out):
        if Path(source).read_bytes() == b"bad":
            raise ValueError("無法讀取圖片")
        Path(out).write_bytes(b"jpg:" + Path(source).read_bytes())
        return out

    def set_cover(self, osz, cover):
        Path(osz).write_text("封面：" + (Path(cover).read_text() if cover else "無"), encoding="utf-8")

    def read(self, audio):
        return None, 60000.0

    def detect(self, wav):
        if self.fail_detect:
            raise ValueError("找不到拍點")
        return [RedLine(100.0, 500.0, 4)]

    def load(self):
        pass

    def features(self, audio, cache, on_part):
        on_part(1.0)

    def generate(self, features, red_lines, density, hold_ratio, steps, seed, on_step):
        for k in range(steps + 1):
            on_step(k, steps, torch.zeros(3, 24, 4))
            self.gate.wait(5)
        return [(0, 0, None)]

    def write(self, out, audio, title, artist, red_lines, charts, cover):
        os.makedirs(os.path.dirname(out), exist_ok=True)
        Path(out).write_text(title, encoding="utf-8")


class Case(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.output = os.path.join(folder.name, "out")
        self.engine = FakeEngine()
        self.studio = Studio(self.engine, os.path.join(folder.name, "work"), self.output)

    def add(self, name="a.mp3", data=b"ok"):
        key, path = self.studio.new_file(name)
        Path(path).write_bytes(data)
        self.studio.add(key, path)
        return key

    def song(self, key):
        return next(s for s in self.studio.view()["songs"] if s["id"] == key)

    def until(self, key, *status):
        end = time.monotonic() + 5
        while self.song(key)["status"] not in status:
            self.assertLess(time.monotonic(), end, self.song(key))
            time.sleep(0.005)
        return self.song(key)


class StudioTest(Case):
    def test_generate(self):
        key = self.add()
        self.assertEqual(self.until(key, "ready")["redLines"], [{"time": 100, "beatLength": 500, "meter": 4}])
        self.studio.generate(key, REQUEST)
        song = self.until(key, "done")
        self.assertEqual([x["name"] for x in song["result"]["levels"]], ["普通", "困難"])
        self.assertEqual([x["rows"] for x in song["images"]], [24, 24])
        self.assertEqual(len(self.studio.image(key, 1)), 3 * 24 * 4)
        self.assertEqual(os.listdir(self.output), ["人 - 歌.osz"])

    def test_other_songs_are_not_overwritten(self):
        a, b = self.add(), self.add()
        for key in (a, b, a):   # 最後一次是同一首重新生成
            self.until(key, "ready", "done")
            self.studio.generate(key, REQUEST)
            self.until(key, "done")
        self.assertEqual(sorted(os.listdir(self.output)), ["人 - 歌 (2).osz", "人 - 歌.osz"])

    def test_cancel(self):
        key = self.add()
        self.until(key, "ready")
        self.engine.gate.clear()
        self.studio.generate(key, REQUEST)
        self.until(key, "generating")
        with self.assertRaises(Refused):
            self.studio.update(key, {"title": "x"})
        self.studio.cancel(key)
        self.engine.gate.set()
        self.assertIsNone(self.until(key, "ready")["result"])
        self.assertFalse(os.path.exists(self.output))
        self.studio.generate(key, REQUEST)
        self.until(key, "done")

    def test_cancel_waiting_and_remove_running(self):
        a, b = self.add(), self.add()
        self.until(a, "ready")
        self.until(b, "ready")
        self.engine.gate.clear()
        self.studio.generate(a, REQUEST)
        self.until(a, "generating")
        self.studio.generate(b, REQUEST)
        self.studio.cancel(b)
        self.assertEqual(self.song(b)["status"], "ready")
        folder = self.studio.songs[a].folder
        self.studio.remove(a)
        self.engine.gate.set()
        end = time.monotonic() + 5
        while os.path.exists(folder):
            self.assertLess(time.monotonic(), end)
            time.sleep(0.005)
        self.assertFalse(self.studio.busy())

    def test_failures_do_not_stop_the_queue(self):
        bad = self.add(data=b"bad")
        self.assertEqual(self.until(bad, "failed")["message"], "無法讀取音檔（bad）")
        self.engine.fail_detect = True
        key = self.add()
        self.assertIn("找不到拍點", self.until(key, "manual")["message"])
        with self.assertRaises(Refused):
            self.studio.generate(key, REQUEST)
        self.studio.update(key, {"redLines": [{"time": 0, "beatLength": 400, "meter": 4}]})
        self.studio.generate(key, REQUEST)
        self.until(key, "done")

    def test_edit_after_done(self):
        key = self.add()
        self.until(key, "ready")
        self.studio.generate(key, REQUEST)
        self.until(key, "done")
        self.studio.update(key, {"title": "新名字"})
        self.assertTrue(self.song(key)["stale"])
        self.studio.generate(key, REQUEST)
        self.assertFalse(self.until(key, "done")["stale"])
        self.assertEqual(self.song(key)["output"], "人 - 新名字.osz")

    def test_bad_values(self):
        key = self.add()
        self.until(key, "ready")
        line = {"time": 0, "beatLength": 500, "meter": 4}
        for lines in ([], [1], [{**line, "beatLength": 0}], [{**line, "time": float("nan")}], [{**line, "meter": "4"}]):
            with self.assertRaises(Refused):
                self.studio.update(key, {"redLines": lines})
        for change in ({"levels": []}, {"hold": 2}, {"steps": 0}, {"seed": -1}):
            with self.assertRaises(Refused):
                self.studio.generate(key, {**REQUEST, **change})

    def test_cover(self):
        key = self.add()
        self.until(key, "ready")
        self.assertEqual(self.song(key)["cover"], 0)
        self.studio.generate(key, REQUEST)
        self.until(key, "done")
        picture = Path(self.studio.work, "x.png")
        picture.write_bytes(b"pic")
        self.studio.set_cover(key, str(picture))
        song = self.song(key)
        self.assertGreater(song["cover"], 0)
        self.assertEqual((song["status"], song["stale"]), ("done", False))   # 不必重新生成
        self.assertEqual(Path(self.output, "人 - 歌.osz").read_text(encoding="utf-8"), "封面：jpg:pic")
        picture.write_bytes(b"bad")
        with self.assertRaisesRegex(Refused, "無法讀取圖片"):
            self.studio.set_cover(key, str(picture))
        self.assertEqual(self.song(key)["cover"], song["cover"])
        self.studio.set_cover(key, "")
        self.assertEqual(self.song(key)["cover"], 0)

    def test_change_output(self):
        key = self.add()
        self.until(key, "ready")
        self.studio.generate(key, REQUEST)
        self.until(key, "done")
        other = self.output + "2"
        self.studio.set_output(other)
        self.studio.generate(key, REQUEST)
        self.until(key, "done")
        self.assertEqual((os.listdir(self.output), os.listdir(other)), (["人 - 歌.osz"], ["人 - 歌.osz"]))
        self.engine.gate.clear()
        self.studio.generate(key, REQUEST)
        with self.assertRaises(Refused):
            self.studio.set_output(self.output)
        self.engine.gate.set()
        self.until(key, "done")
        file = Path(self.output, "人 - 歌.osz")
        with self.assertRaises(Refused):
            self.studio.set_output(str(file))

    def test_file_name_stays_inside(self):
        for name in ("../../x.mp3", "..\\x.mp3", "C:\\x.mp3", "", "..", "a:b?.mp3"):
            _, path = self.studio.new_file(name)
            self.assertEqual(os.path.dirname(os.path.dirname(path)), self.studio.work)


def make_osz(path, version="難", image=None, keys=4):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with tempfile.TemporaryDirectory() as folder, zipfile.ZipFile(path, "w") as z:
        osu = os.path.join(folder, "x.osu")
        write_osu(osu, [(0, 100, 100), (1, 600, 900)], [RedLine(0, 500, 4), RedLine(2000, 400, 4)], "audio.ogg", "歌", "人",
                  version, "BG.jpg" if image else "")
        text = Path(osu).read_text(encoding="utf-8").replace("CircleSize:4", f"CircleSize:{keys}")
        z.writestr("x.osu", text)
        z.writestr("audio.ogg", b"sound")
        if image:
            z.writestr("bg.jpg", image)


class DeviceTest(unittest.TestCase):
    """顯卡版只能用 CPU 時，要告訴使用者原因。"""

    def note(self, built="13.0", available=False, driver=None, wanted=None):
        def version(pointer):
            pointer._obj.value = driver
        library = mock.Mock(cuDriverGetVersion=version)
        with mock.patch("torch.version.cuda", built), mock.patch("torch.cuda.is_available", return_value=available), \
                mock.patch("features.default_device", return_value="cpu"), \
                mock.patch("ctypes.WinDLL", return_value=library, side_effect=None if driver else OSError, create=True):
            device, name, note = Engine(wanted).start()
        self.assertEqual((device, name), ("cpu", "CPU"))
        self.assertTrue(note == "" or note in TABLE, note)
        return note

    def test_notes(self):
        self.assertEqual(self.note(built=None), "")                       # CPU 版
        self.assertEqual(self.note(wanted="cpu"), "")                     # 自己指定的
        self.assertIn("找不到", self.note())                               # 沒有驅動程式
        self.assertIn("找不到", self.note(driver=13000))                   # 驅動夠新，但沒有顯卡
        self.assertIn("驅動程式太舊", self.note(driver=12080))
        self.assertIn("顯示卡太舊", self.note(available=True, driver=13000))


class LibraryTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder, self.library = os.path.join(folder.name, "out"), Library()

    def test_songs(self):
        self.assertEqual(self.library.songs(self.folder), [])
        make_osz(os.path.join(self.folder, "a.osz"), image=b"picture")
        make_osz(os.path.join(self.folder, "seven.osz"), keys=7)
        Path(self.folder, "bad.osz").write_bytes(b"not a zip")
        Path(self.folder, "note.txt").write_text("x")
        songs = {s["file"]: s for s in self.library.songs(self.folder)}
        self.assertEqual(sorted(songs), ["a.osz", "bad.osz", "seven.osz"])
        good = songs["a.osz"]
        self.assertEqual((good["title"], good["artist"], good["image"]), ("歌", "人", True))
        self.assertEqual(good["charts"], [{"file": "x.osu", "name": "難", "notes": 2, "bpm": [120, 150]}])
        self.assertIn("4K", songs["seven.osz"]["error"])
        self.assertIn("損壞", songs["bad.osz"]["error"])
        self.assertEqual(self.library.image(self.folder, "a.osz"), (b"picture", ".jpg"))
        # 檔案更換後要重新讀取
        make_osz(os.path.join(self.folder, "a.osz"), version="新的難度")
        song = next(s for s in self.library.songs(self.folder) if s["file"] == "a.osz")
        self.assertEqual((song["charts"][0]["name"], song["image"]), ("新的難度", False))

    def test_only_files_in_folder(self):
        make_osz(os.path.join(self.folder, "a.osz"))
        make_osz(os.path.join(os.path.dirname(self.folder), "outside.osz"))
        for name in ("../outside.osz", "..\\outside.osz", os.path.join(os.path.dirname(self.folder), "outside.osz"), "", "x"):
            with self.assertRaises(Refused):
                self.library.path(self.folder, name)

    def test_add(self):
        source = os.path.join(self.folder, "..", "s.osz")
        make_osz(source)
        data = Path(source).read_bytes()
        add = lambda name, content: self.library.add(self.folder, name, lambda p: Path(p).write_bytes(content))  # noqa: E731
        self.assertEqual(add("../歌.osz", data), "歌.osz")
        self.assertEqual(add("歌.osz", data), "歌.osz")        # 同一個檔案不重複
        make_osz(source, version="別的")
        self.assertEqual(add("歌.osz", Path(source).read_bytes()), "歌 (2).osz")
        for content in (b"", b"bad"):
            with self.assertRaises(Refused):
                add("壞.osz", content)
        self.assertEqual(sorted(os.listdir(self.folder)), ["歌 (2).osz", "歌.osz"])


class ConfigTest(unittest.TestCase):
    def test_output(self):
        with tempfile.TemporaryDirectory() as folder, mock.patch.dict(os.environ):
            os.environ.pop("AI_MANIA_OUTPUT", None)
            config = Config(os.path.join(folder, "settings.json"))
            self.assertEqual(config.choose_output(), (default_output(), ""))
            self.assertEqual(os.path.basename(default_output()), "output_map")
            os.environ["AI_MANIA_OUTPUT"] = os.path.join(folder, "env")
            self.assertEqual(config.choose_output()[0], os.path.join(folder, "env"))
            saved = os.path.join(folder, "我的 譜面")
            os.mkdir(saved)
            config.save_output(saved)
            self.assertEqual(config.choose_output(), (saved, ""))
            self.assertEqual(config.choose_output(folder), (folder, ""))
            os.rmdir(saved)
            output, notice = config.choose_output()
            self.assertEqual(output, os.path.join(folder, "env"))
            self.assertIn(saved, notice)
            config.save_output(None)
            self.assertEqual(config.choose_output()[1], "")
            Path(config.path).write_text("壞掉", encoding="utf-8")
            self.assertEqual(config.choose_output()[1], "")


class MessagesTest(unittest.TestCase):
    # 不是給介面看的訊息，或由前端處理的佔位文字
    NOT_MESSAGES = {"歌曲", "未命名", "未知", "譜面"}

    def texts(self, path):
        """程式裡所有含中文的字串，會變動的部分換成 {}；不含說明文字。"""
        tree = ast.parse(Path(path).read_text("utf-8"))
        skip = {id(n.value) for n in ast.walk(tree) if isinstance(n, ast.Expr)}
        for node in ast.walk(tree):
            if isinstance(node, ast.JoinedStr):
                skip.update(id(v) for v in node.values)
                text = "".join(v.value if isinstance(v, ast.Constant) else "{}" for v in node.values)
            elif isinstance(node, ast.Constant) and isinstance(node.value, str) and id(node) not in skip:
                text = node.value
            else:
                continue
            if re.search("[\u4e00-\u9fff]", text):
                yield text

    def test_every_message_is_translated(self):
        known = {re.sub(r"\{\w+\}", "{}", template) for template in TABLE} | self.NOT_MESSAGES
        gui = Path(__file__).parent.parent / "gui"
        for name in ("jobs.py", "server.py", "config.py", "library.py"):
            found = list(self.texts(gui / name))
            self.assertTrue(found, name)
            for text in found:
                self.assertIn(text, known, name)
        self.assertIn("無法讀取{}（{}）", list(self.texts(gui.parent / "features.py")))
        for name in ("beats.py", "features.py", "chart.py"):   # 這些錯誤會原樣顯示在介面上
            tree = ast.parse((gui.parent / name).read_text("utf-8"))
            for node in ast.walk(tree):
                if isinstance(node, ast.Raise) and isinstance(node.exc, ast.Call) and node.exc.args:
                    value = node.exc.args[0]
                    if isinstance(value, ast.Constant):
                        self.assertIn(value.value, known, name)

    def test_table(self):
        for template, row in TABLE.items():
            self.assertEqual(len(row), len(LANGUAGES) - 1)
            for text in row:
                self.assertTrue(text.strip(), template)
                self.assertEqual(sorted(re.findall(r"\{\w+\}", text)), sorted(re.findall(r"\{\w+\}", template)))
        for row in TABLE.values():
            self.assertNotRegex(row[1], "[\u3040-\u9fff]")

    def test_translate(self):
        text = "偵測失敗：無法讀取音檔（Invalid data: a（b））"
        self.assertEqual(translate(text, "zh-Hant"), text)
        self.assertEqual(translate(text, "en"), "Detection failed: Cannot read the audio file (Invalid data: a（b）)")
        self.assertEqual(translate("BPM 要在 20～1000 之間", "ja"), "BPMは 20～1000 の範囲で入力してください")
        self.assertEqual(translate("密度：{x}：3 / 50 步", "en"), "密度：{x}: step 3 of 50")   # 難度名稱不翻
        self.assertEqual(translate("沒有這一句", "en"), "沒有這一句")
        self.assertEqual(translate("", "en"), "")
        self.assertEqual(translate("找不到", "xx"), "找不到")


class ServerTest(Case):
    def setUp(self):
        super().setUp()
        web = tempfile.TemporaryDirectory()
        self.addCleanup(web.cleanup)
        Path(web.name, "web").mkdir()
        Path(web.name, "web", "desktop.html").write_text("hi")
        Path(web.name, "secret.txt").write_text("secret")
        self.server = Server(0, self.studio, os.path.join(web.name, "web"), "key").start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def call(self, method, path, body=None, **headers):
        connection = http.client.HTTPConnection("127.0.0.1", self.server.port, timeout=15)
        try:
            connection.request(method, path, body, {"X-Token": "key", **{k.replace("_", "-"): v for k, v in headers.items()}})
            response = connection.getresponse()
            return response.status, response.read()
        finally:
            connection.close()

    def test_device_note(self):
        self.studio.device_note = "找不到 NVIDIA 顯示卡，改用 CPU 運算，一首歌需要幾分鐘"
        note = json.loads(self.call("GET", "/api/state", X_Language="en")[1])["deviceNote"]
        self.assertTrue(note.startswith("No NVIDIA"), note)

    def test_rejects_outsiders(self):
        self.assertEqual(self.call("GET", "/api/state")[0], 200)
        self.assertEqual(self.call("GET", "/api/state", X_Token="no")[0], 403)
        self.assertEqual(self.call("POST", "/api/songs?name=a.mp3", b"ok", X_Token="")[0], 403)
        self.assertEqual(self.call("GET", "/api/state", Host="evil.example")[0], 403)
        self.assertEqual(self.studio.view()["songs"], [])

    def test_static(self):
        self.assertEqual(self.call("GET", "/"), (200, b"hi"))
        for path in ("/../secret.txt", "/%2e%2e/secret.txt", "/..%5csecret.txt", "/C:%5cWindows%5cwin.ini", "/none"):
            self.assertEqual(self.call("GET", path)[0], 404, path)

    def test_upload_and_generate(self):
        status, body = self.call("POST", "/api/songs?name=%E6%AD%8C.mp3", b"audio")
        self.assertEqual(status, 200)
        key = json.loads(body)["id"]
        self.until(key, "ready")
        self.assertEqual(self.call("GET", f"/api/songs/{key}/audio"), (200, b"audio"))
        self.assertEqual(self.call("POST", f"/api/songs/{key}/generate", json.dumps(REQUEST))[0], 200)
        self.until(key, "done")
        self.assertEqual(self.call("GET", f"/api/songs/{key}/osz"), (200, "歌".encode()))
        self.assertEqual(len(self.call("GET", f"/api/songs/{key}/image/0")[1]), 3 * 24 * 4)
        status, body = self.call("POST", f"/api/songs/{key}/generate", "{}")
        self.assertEqual((status, json.loads(body)["error"]), (400, "至少要選一個難度"))
        self.assertEqual(self.call("POST", f"/api/songs/{key}/remove")[0], 200)
        self.assertEqual(self.call("GET", f"/api/songs/{key}/audio")[0], 400)

    def test_cover(self):
        key = self.add()
        self.until(key, "ready")
        self.assertEqual(self.call("GET", f"/api/songs/{key}/cover")[0], 400)
        self.assertEqual(self.call("POST", f"/api/songs/{key}/cover", b"pic")[0], 200)
        self.assertEqual(self.call("GET", f"/api/songs/{key}/cover"), (200, b"jpg:pic"))
        status, body = self.call("POST", f"/api/songs/{key}/cover", b"bad")
        self.assertEqual((status, json.loads(body)["error"]), (400, "無法讀取圖片"))
        self.assertEqual(self.call("POST", f"/api/songs/{key}/cover", b"")[0], 200)
        self.assertEqual(self.song(key)["cover"], 0)
        self.assertEqual(os.listdir(self.studio.work), [key])

    def test_library(self):
        make_osz(os.path.join(self.output, "..", "s.osz"), image=b"picture")
        data = Path(self.output, "..", "s.osz").read_bytes()
        name = quote("歌.osz")
        self.assertEqual(json.loads(self.call("POST", f"/api/library?name={name}", data)[1]), {"file": "歌.osz"})
        self.assertEqual(self.call("POST", "/api/library?name=x.osz", b"bad")[0], 400)
        songs = json.loads(self.call("GET", "/api/library")[1])["songs"]
        self.assertEqual([s["file"] for s in songs], ["歌.osz"])
        self.assertEqual(self.call("GET", f"/api/library/osz?name={name}"), (200, data))
        self.assertEqual(self.call("GET", f"/api/library/cover?name={name}"), (200, b"picture"))
        self.assertEqual(self.call("GET", "/api/library/osz?name=..%2Fs.osz")[0], 400)
        self.assertEqual(self.call("GET", "/api/library", X_Token="no")[0], 403)

    def test_output(self):
        post = lambda **data: self.call("POST", "/api/output", json.dumps(data))[0]  # noqa: E731
        other = self.output + " 新的"
        self.server.config = Config(os.path.join(self.studio.work, "settings.json"))
        self.assertEqual(post(path="相對路徑"), 400)
        self.assertEqual(post(choose=True), 400)   # 沒有視窗可以選
        self.assertEqual(post(path=other), 200)
        self.assertEqual(self.studio.output, other)
        self.assertEqual(self.server.config.saved_output(), other)
        self.server.choose_folder = lambda current: None
        self.assertEqual(post(choose=True), 200)   # 按了取消
        self.assertEqual(self.studio.output, other)
        self.server.choose_folder = lambda current: self.output
        self.assertEqual(post(choose=True), 200)
        self.assertEqual(self.studio.output, self.output)
        with mock.patch.dict(os.environ, AI_MANIA_OUTPUT=other):
            self.assertEqual(post(reset=True), 200)
            self.assertTrue(json.loads(self.call("GET", "/api/state")[1])["defaultOutput"])
        self.assertEqual(self.studio.output, other)
        self.assertIsNone(self.server.config.saved_output())

    def test_language(self):
        def error(language):
            return json.loads(self.call("POST", "/api/songs/none/remove", X_Language=language)[1])["error"]
        self.assertEqual([error(x) for x in LANGUAGES], ["這首歌已經移除", *TABLE["這首歌已經移除"]])
        self.assertEqual(self.server.language, "en")
        self.call("GET", "/api/state", X_Token="no", X_Language="ja")   # 沒有通過檢查的請求不能影響視窗
        self.assertEqual(self.server.language, "en")

        key = self.add("a.mp3", b"bad")
        self.until(key, "failed")
        message = self.song(key)["message"]
        state = json.loads(self.call("GET", "/api/state", X_Language="en")[1])
        self.assertEqual(state["songs"][0]["message"], translate(message, "en"))
        self.assertEqual(state["songs"][0]["message"], "Cannot read the audio file (bad)")
        self.assertEqual(self.song(key)["message"], message)
        os.makedirs(self.studio.output, exist_ok=True)
        Path(self.studio.output, "壞.osz").write_bytes(b"x")
        songs = json.loads(self.call("GET", "/api/library", X_Language="ja")[1])["songs"]
        self.assertIn(TABLE["檔案損壞或無法讀取"][0], [s.get("error") for s in songs])

    def test_wait_returns_on_change(self):
        key = self.add()
        self.until(key, "ready")
        version = self.studio.view()["version"]
        threading.Timer(0.2, lambda: self.studio.update(key, {"title": "新"})).start()
        began = time.monotonic()
        state = json.loads(self.call("GET", f"/api/state?since={version}")[1])
        self.assertLess(time.monotonic() - began, 3)
        self.assertEqual(state["songs"][0]["title"], "新")


if __name__ == "__main__":
    unittest.main()
