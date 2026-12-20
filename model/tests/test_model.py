"""python -X utf8 -m unittest discover -s model/tests"""
import os
import sys
import unittest

import numpy as np
import torch

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from chart import RedLine, build_grid, from_matrix, to_matrix
from diffusion import decode, encode
from features import MEL_DIM, MEL_HOP, MEL_SUB, MERT_CENTER, MERT_DIM, MERT_HOP, OSU_EARLY_MS, SR, sample_rows
from unet import ChartUNet


class Grid(unittest.TestCase):
    def test_tempo_change(self):
        # 120 BPM 兩拍後變成 240 BPM
        g = build_grid([RedLine(1000, 500, 4), RedLine(2000, 250, 3)], 3000)
        self.assertTrue((np.diff(g.time) > 0).all())
        i = np.searchsorted(g.time, 2000)
        self.assertEqual(g.time[i], 2000)
        self.assertEqual((g.phase[i], g.beat[i]), (0, 0))
        self.assertAlmostEqual(g.time[i] - g.time[i - 12], 500)
        self.assertAlmostEqual(g.time[i + 12] - g.time[i], 250)
        self.assertEqual(g.time[0], 0)          # 往前延伸兩拍
        self.assertEqual((g.phase[0], g.beat[0]), (0, 2))

    def test_round_trip(self):
        g = build_grid([RedLine(0, 480, 4), RedLine(1920, 300, 4)], 6000)
        notes = [(0, 0, 0), (1, 480, 960), (1, 1000, 1000), (3, 1920, 2520), (2, 2070, 2070)]
        m, err = to_matrix(notes, g)
        self.assertLess(err[[0, 1, 3, 4]].max(), 1e-6)
        back = from_matrix(m, g)
        self.assertEqual(back[0], (0, 0.0, 0.0))
        self.assertEqual(back[1], (1, 480.0, 960.0))
        self.assertIn((3, 1920.0, 2520.0), back)

    def test_hold_end_meets_next_note(self):
        g = build_grid([RedLine(0, 480, 4)], 3000)
        m, _ = to_matrix([(0, 0, 480), (0, 480, 480)], g)
        self.assertEqual([n[1] for n in from_matrix(m, g)], [0, 480])


class Features(unittest.TestCase):
    def test_sampling_time(self):
        """特徵值設成該幀的時間，取樣後應該等於每一列的時間加上固定偏移。"""
        mert = ((torch.arange(2000) * MERT_HOP + MERT_CENTER) / SR)[:, None].repeat(1, 2)
        mel = (torch.arange(3000) * MEL_HOP / SR)[:, None].repeat(1, 2)
        t = torch.tensor([1000.0, 1500.0, 9000.0])
        row = torch.tensor([40.0, 40.0, 20.0])
        a, b = sample_rows(mert, mel, t, row)
        torch.testing.assert_close(a[:, 0], (t + OSU_EARLY_MS) / 1000, atol=1e-4, rtol=0)
        torch.testing.assert_close(b.view(3, MEL_SUB, 2)[:, :, 0].mean(1), (t + OSU_EARLY_MS) / 1000, atol=1e-4, rtol=0)
        # 多首歌串在一起時，各自只看得到自己的範圍
        both = torch.cat([mert * 0 - 1, mert]), torch.cat([mel * 0 - 1, mel])
        spans = [(torch.full((1, 1), n), torch.full((1, 1), n)) for n in (2000, 3000)]
        a2, b2 = sample_rows(*both, t[None], row[None], *spans)
        torch.testing.assert_close(a2[0], a)
        torch.testing.assert_close(b2[0], b)


class Model(unittest.TestCase):
    def cond(self, b, rows):
        return {"mert": torch.randn(b, rows, MERT_DIM), "mel": torch.randn(b, rows, MEL_DIM * MEL_SUB),
                "row_ms": torch.full((b, rows), 30.0), "phase": torch.arange(rows).expand(b, -1) % 12,
                "beat": (torch.arange(rows) // 12 % 4).expand(b, -1), "style": torch.tensor([[5.0, 0.2]] * b)}

    def test_shape_and_gradients(self):
        net = ChartUNet((32, 32, 64, 64), 32, 64)
        for p in net.parameters():  # 零初始化會擋住梯度，先打散
            torch.nn.init.normal_(p, std=0.02)
        x = torch.randn(2, 3, 96, 4)
        out = net(x, torch.tensor([0.2, 0.8]), self.cond(2, 96), x,
                  drop_audio=torch.tensor([True, False]), drop_style=torch.tensor([False, True]))
        self.assertEqual(out.shape, x.shape)
        out.square().sum().backward()
        self.assertEqual([n for n, p in net.named_parameters() if p.grad is None], [])
        # 長度不固定，整首歌也能一次生成
        self.assertEqual(net(x[:, :, :48], torch.rand(2), self.cond(2, 48)).shape, (2, 3, 48, 4))

    def test_audio_order_matters(self):
        """舊版的問題：打亂音訊的時間順序，輸出完全不變。"""
        net = ChartUNet((32, 32, 64, 64), 32, 64, dropout=0).eval()
        for p in net.parameters():
            torch.nn.init.normal_(p, std=0.05)
        c = self.cond(1, 96)
        x, t = torch.randn(1, 3, 96, 4), torch.tensor([0.5])
        shuffled = dict(c, mert=c["mert"].flip(1))
        with torch.no_grad():
            self.assertGreater((net(x, t, c) - net(x, t, shuffled)).abs().max().item(), 1e-4)

    def test_encode_decode(self):
        m = torch.randint(0, 3, (2, 24, 4))
        self.assertTrue((decode(encode(m)) == m).all())


if __name__ == "__main__":
    unittest.main()
