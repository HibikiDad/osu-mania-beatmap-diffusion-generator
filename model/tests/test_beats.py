import os
import sys
import tempfile
import unittest

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from beats import ONSET_HOP_MS, align, to_red_lines
from chart import RedLine, parse_osu, write_osu


def noisy(times, seed=0, sigma=6):
    return times + np.random.default_rng(seed).normal(0, sigma, len(times))


class Beats(unittest.TestCase):
    def test_steady_with_mistakes(self):
        # 漏拍、多出半拍、一段只抓到一半的拍子，都應該得到同一條紅線
        period = 60000 / 174
        beats = 500 + np.arange(400) * period
        keep = np.ones(400, bool)
        keep[[30, 31, 90]] = False
        keep[201:280:2] = False
        extra = beats[300:310] + period / 2
        found = np.sort(np.concatenate([noisy(beats)[keep], noisy(extra)]))
        lines = to_red_lines(found, noisy(beats[2::4]))
        self.assertEqual(len(lines), 1)
        self.assertAlmostEqual(60000 / lines[0].beat_length, 174, places=6)
        self.assertEqual(lines[0].meter, 4)
        self.assertLess(abs(lines[0].time - beats[2]), 5)

    def test_tempo_change(self):
        a = 1000 + np.arange(64) * 500.0              # 120 BPM
        b = a[-1] + 500 + np.arange(128) * 60000 / 160
        beats = np.concatenate([a, b])
        lines = to_red_lines(noisy(beats), noisy(np.concatenate([a[::4], b[::4]])))
        self.assertEqual([round(60000 / r.beat_length, 3) for r in lines], [120, 160])
        self.assertLess(abs(lines[1].time - b[0]), 10)

    def test_change_inside_bar(self):
        # 換速度的位置不是小節開頭時，會在下一個小節開頭補一條紅線
        a = np.arange(62) * 500.0
        b = a[-1] + 500 + np.arange(128) * 60000 / 160
        lines = to_red_lines(noisy(np.concatenate([a, b])), noisy(np.concatenate([a[::4], b[2::4]])))
        self.assertEqual([round(60000 / r.beat_length) for r in lines], [120, 160, 160])
        self.assertLess(abs(lines[2].time - b[2]), 10)

    def test_too_few(self):
        with self.assertRaises(ValueError):
            to_red_lines(np.arange(4) * 500.0, np.zeros(0))

    def test_align(self):
        onset = np.zeros(int(60000 / ONSET_HOP_MS))
        onset[np.round((312 + np.arange(119) * 500) / ONSET_HOP_MS).astype(int)] = 1
        line, = align([RedLine(300, 500, 4)], onset)
        self.assertEqual((line.time, line.beat_length), (312, 500))


class Osu(unittest.TestCase):
    def test_write_and_read(self):
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "a.osu")
            notes = [(0, 100.0, 100.0), (3, 350.0, 600.0)]
            write_osu(path, notes, [RedLine(100, 500, 4), RedLine(2100, 400, 3)], "audio.ogg", "歌名", "作者", "AI 普通")
            chart = parse_osu(path)
        self.assertEqual((chart.title, chart.artist, chart.version, chart.mode, chart.keys), ("歌名", "作者", "AI 普通", 3, 4))
        self.assertEqual(chart.notes, notes)
        self.assertEqual([(r.time, r.beat_length, r.meter) for r in chart.red_lines], [(100, 500, 4), (2100, 400, 3)])


if __name__ == "__main__":
    unittest.main()
