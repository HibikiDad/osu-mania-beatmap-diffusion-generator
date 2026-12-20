import os
import sys
import tempfile
import unittest
import wave
import zipfile
from pathlib import Path

import numpy as np
import torch

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from chart import RedLine, parse_osu
from features import HERE, MEL_DIM, MEL_SUB, MERT_DIM, SR, load_audio
from generate import STRIDE, WINDOW, sample_song
from features import run_tool
from make_osz import COVER, convert_cover, file_name, read_cover, set_cover, write_osz
from unet import ChartUNet


class Sampling(unittest.TestCase):
    def run_on(self, device, on_step=None, steps=3):
        torch.manual_seed(0)
        net = ChartUNet((32, 32, 64, 64), 32, 64).to(device).eval()
        rows, starts = WINDOW + STRIDE, range(0, STRIDE + 1, STRIDE)
        cond = {"mert": torch.randn(2, WINDOW, MERT_DIM), "mel": torch.randn(2, WINDOW, MEL_DIM * MEL_SUB),
                "row_ms": torch.full((2, WINDOW), 30.0), "phase": torch.arange(WINDOW).expand(2, -1) % 12,
                "beat": (torch.arange(WINDOW) // 12 % 4).expand(2, -1), "style": torch.tensor([[5.0, 0.2]] * 2)}
        cond = {k: v.to(device) for k, v in cond.items()}
        return sample_song(net, cond, rows, starts, steps=steps, on_step=on_step)

    def test_devices(self):
        for device in ["cpu"] + ["cuda"] * torch.cuda.is_available():
            out = self.run_on(device)
            self.assertEqual((out.shape, out.device.type), ((WINDOW + STRIDE, 4), device))

    def test_progress(self):
        seen = []
        out = self.run_on("cpu", lambda done, steps, image: seen.append((done, steps, image)))
        self.assertEqual([s[:2] for s in seen], [(0, 3), (1, 3), (2, 3), (3, 3)])
        self.assertTrue((seen[-1][2].argmax(0) == out).all())

    def test_stop(self):
        calls = []

        def stop(done, *_):
            calls.append(done)
            if done == 1:
                raise KeyboardInterrupt
        with self.assertRaises(KeyboardInterrupt):
            self.run_on("cpu", stop)
        self.assertEqual(calls, [0, 1])


class Audio(unittest.TestCase):
    def test_mel_filter(self):
        import librosa
        expected = librosa.filters.mel(sr=SR, n_fft=1024, n_mels=MEL_DIM, fmin=30, fmax=11000)
        np.testing.assert_array_equal(np.load(os.path.join(HERE, "mel_filter.npy")), expected)

    def test_bad_file(self):
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "壞掉.mp3")
            with open(path, "wb") as f:
                f.write(b"not audio")
            with self.assertRaisesRegex(ValueError, "無法讀取音檔"):
                load_audio(path)


class Osz(unittest.TestCase):
    def test_write(self):
        with tempfile.TemporaryDirectory() as folder:
            audio, out = os.path.join(folder, "a.wav"), os.path.join(folder, "out", "歌.osz")
            with wave.open(audio, "wb") as w:
                w.setparams((2, 2, 44100, 0, "NONE", ""))
                w.writeframes(bytes(44100 * 4))
            lines = [RedLine(100, 500, 4)]
            write_osz(out, audio, "歌", "人", lines, [("normal", "AI 普通", [(0, 100.0, 100.0)])])
            with zipfile.ZipFile(out) as z:
                self.assertEqual(sorted(z.namelist()), ["audio.ogg", "normal.osu"])
                z.extract("normal.osu", folder)
            self.assertEqual(parse_osu(os.path.join(folder, "normal.osu")).notes, [(0, 100.0, 100.0)])
            # 失敗時保留原本的檔案，也不留下寫到一半的檔案
            before = Path(out).read_bytes()
            with self.assertRaises(ValueError):
                write_osz(out, audio, "歌", "人", lines, [("normal", "AI 普通", [])])
            self.assertEqual(Path(out).read_bytes(), before)
            self.assertEqual(os.listdir(os.path.dirname(out)), ["歌.osz"])

    def test_cover(self):
        with tempfile.TemporaryDirectory() as folder:
            at = lambda name: os.path.join(folder, name)  # noqa: E731
            def ffmpeg(*command):
                run_tool("ffmpeg", "-v", "error", "-y", *command)
            ffmpeg("-f", "lavfi", "-i", "color=red:size=2000x1000", "-frames:v", "1", at("大.png"))
            ffmpeg("-f", "lavfi", "-i", "sine=duration=1", at("無封面.mp3"))
            ffmpeg("-i", at("無封面.mp3"), "-i", at("大.png"), "-map", "0", "-map", "1", "-c:v", "mjpeg",
                   "-disposition:v", "attached_pic", at("有封面.mp3"))
            ffmpeg("-f", "lavfi", "-i", "testsrc=duration=1:size=64x64", "-i", at("無封面.mp3"), at("影片.mp4"))
            self.assertEqual(read_cover(at("無封面.mp3"), folder), "")
            self.assertEqual(read_cover(at("影片.mp4"), folder), "")
            cover = read_cover(at("有封面.mp3"), folder)
            size = run_tool("ffprobe", "-v", "error", "-show_entries", "stream=width,height", "-of", "csv=p=0", cover)
            self.assertEqual(size.strip(), b"1280,640")
            with self.assertRaisesRegex(ValueError, "無法讀取圖片"):
                Path(at("壞.png")).write_bytes(b"bad")
                convert_cover(at("壞.png"), at("x.jpg"))

            def write(name, image):
                write_osz(at(name), at("無封面.mp3"), "歌", "人", [RedLine(100, 500, 4)],
                          [("a", "普通", [(0, 100.0, 100.0)]), ("b", "困難", [(1, 100.0, 100.0)])], image)
                return at(name)

            def content(path):
                with zipfile.ZipFile(path) as z:
                    return {name: z.read(name) for name in z.namelist()}
            plain, pictured = content(write("plain.osz", "")), content(write("pictured.osz", cover))
            self.assertNotIn(b"[Events]", plain["a.osu"])
            self.assertEqual(pictured[COVER], Path(cover).read_bytes())
            # 事後更換或移除，結果和一開始就這樣生成相同
            changed = write("changed.osz", "")
            for image, expected in ((cover, pictured), (cover, pictured), ("", plain)):
                set_cover(changed, image)
                self.assertEqual(content(changed), expected)
            Path(at("a.osu")).write_bytes(pictured["a.osu"])
            chart = parse_osu(at("a.osu"))
            self.assertEqual((chart.image, len(chart.notes), len(chart.red_lines)), (COVER, 1, 1))

    def test_file_name(self):
        self.assertEqual(file_name('A/B: "C"?', "X"), "X - A_B_ _C__.osz")


if __name__ == "__main__":
    unittest.main()
