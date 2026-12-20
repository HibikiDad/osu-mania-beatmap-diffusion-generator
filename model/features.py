"""音訊特徵。訓練與推論共用這一份，兩邊的條件分佈才會一致。

整首歌一次抽完，之後依每一列的時間去取值，所以與 BPM 是否變動無關：
- MERT：取 4 層，各用 PCA 壓到 128 維，75 幀/秒。提供音樂內容（段落、樂器、旋律）。
- Mel 頻譜：80 頻帶，100 幀/秒。提供準確的起音位置。
"""
import os
import subprocess

import numpy as np
import torch
import torch.nn.functional as F

SR = 24000
MERT_NAME = "m-a-p/MERT-v1-95M"
MERT_LAYERS = (3, 6, 9, 12)
PCA_DIM = 128
MERT_DIM = PCA_DIM * len(MERT_LAYERS)
MERT_HOP = 320
MERT_CENTER = 200          # 第 0 幀感受野的中心（取樣點）
MEL_HOP = 240
MEL_DIM = 80
MEL_SUB = 4                # 每一列取 4 個 Mel 幀，起音落在一列之內的哪裡也看得到
# osu! 譜面的時間比音檔裡實際的起音早約 20 ms（全資料集一致），取特徵時往後移才會對齊。
# 推論時若拍點來自節拍偵測（對齊實際起音），要先減掉這個值才是 osu! 的時間。
OSU_EARLY_MS = 20.0
WINDOW, CONTEXT = 1500, 150  # MERT 每次看 20 秒，前後各 2 秒只當上下文
HERE = os.path.dirname(os.path.abspath(__file__))


def default_device():
    """有可用的 NVIDIA 顯卡就用顯卡。太舊的顯卡偵測得到但無法計算，所以要實際算一次。"""
    if torch.cuda.is_available():
        try:
            x = torch.ones(8, 8, device="cuda")
            (x @ x).sum().item()
            return "cuda"
        except RuntimeError:
            pass
    return "cpu"


def autocast(device, dtype):
    """RTX 30 之後的顯卡用半精度加速。CPU 用半精度反而比較慢；GTX 16 用 float16 會算出 NaN，所以較舊的顯卡用完整精度。"""
    half = torch.device(device).type == "cuda" and torch.cuda.is_bf16_supported(including_emulation=False)
    return torch.autocast("cuda", dtype, enabled=half)


def model_file(name, default):
    """免安裝版把模型集中放在 AI_MANIA_MODELS 資料夾，不會連網下載。"""
    folder = os.environ.get("AI_MANIA_MODELS")
    return os.path.join(folder, name) if folder else default


def run_tool(*command, kind="音檔"):
    """執行 ffmpeg 或 ffprobe，回傳標準輸出。視窗程式呼叫時不會跳出黑色的命令列視窗。"""
    done = subprocess.run(command, capture_output=True, stdin=subprocess.DEVNULL,
                          creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    if done.returncode:
        detail = done.stderr.decode("utf-8", "replace").strip().splitlines()
        # 最後一行是「檔案路徑: 原因」，只留原因
        raise ValueError(f"無法讀取{kind}（{detail[-1].rsplit(': ', 1)[-1] if detail else done.returncode}）")
    return done.stdout


def load_audio(path):
    out = run_tool("ffmpeg", "-v", "error", "-i", path, "-map", "0:a:0", "-ac", "1", "-ar", str(SR), "-f", "f32le", "-")
    wav = np.frombuffer(out, dtype=np.float32).copy()
    if len(wav) < SR:
        raise ValueError(f"音檔太短或無法解碼: {path}")
    return torch.from_numpy((wav - wav.mean()) / (wav.std() + 1e-7))


class FeatureExtractor:
    def __init__(self, device=None, pca=None):
        from transformers import AutoModel
        self.device = device = device or default_device()
        source = model_file("mert", MERT_NAME)
        self.mert = AutoModel.from_pretrained(source, trust_remote_code=True).to(device).eval()
        self.pca = None if pca is None else {k: v.to(device) for k, v in pca.items()}
        # librosa.filters.mel(sr=SR, n_fft=1024, n_mels=MEL_DIM, fmin=30, fmax=11000) 的結果
        self.mel_filter = torch.from_numpy(np.load(os.path.join(HERE, "mel_filter.npy"))).to(device)
        self.mel_window = torch.hann_window(600, device=device)

    @torch.no_grad()
    def mert_layers(self, wav, batch=8, on_part=None):
        """回傳 [幀, 層, 768]。on_part(完成比例) 每算完一批呼叫一次。"""
        hop = WINDOW - 2 * CONTEXT
        total = len(wav) // MERT_HOP
        count = max(1, -(-total // hop))
        # 感受野比 hop 長 80 個取樣點，多補一點才會剛好輸出 WINDOW 幀
        size = WINDOW * MERT_HOP + 80
        padded = F.pad(wav, (CONTEXT * MERT_HOP, size))
        chunks = torch.stack([padded[i * hop * MERT_HOP:][:size] for i in range(count)])
        out = []
        for part in chunks.split(batch):
            with autocast(self.device, torch.float16):
                hidden = self.mert(part.to(self.device), output_hidden_states=True).hidden_states
            h = torch.stack([hidden[i] for i in MERT_LAYERS], dim=2).float()
            assert h.shape[1] == WINDOW, h.shape
            out.append(h[:, CONTEXT:CONTEXT + hop].flatten(0, 1))
            if on_part:
                on_part(min(1, len(out) * batch / count))
        return torch.cat(out)[:total]

    def fit_pca(self, frames):
        """frames: [N, 層, 768]。除以整層共用的尺度，保留主成分之間的大小關係。"""
        mean = frames.mean(0)
        basis, scale = [], []
        for i in range(frames.shape[1]):
            x = frames[:, i] - mean[i]
            _, vec = torch.linalg.eigh(x.T @ x / len(x))
            b = vec.flip(1)[:, :PCA_DIM]
            basis.append(b)
            scale.append((x @ b).std())
        self.pca = {"mean": mean, "basis": torch.stack(basis), "scale": torch.stack(scale)}
        return {k: v.cpu() for k, v in self.pca.items()}

    @torch.no_grad()
    def mel(self, wav):
        spec = torch.stft(wav.to(self.device), 1024, MEL_HOP, 600, self.mel_window,
                          center=True, return_complex=True).abs() ** 2
        return (torch.log(self.mel_filter @ spec + 1e-3).T) / 3.0

    @torch.no_grad()
    def __call__(self, wav, batch=8, on_part=None):
        """回傳 (mert [幀, 512], mel [幀, 80])，都是 float16"""
        h = self.mert_layers(wav, batch, on_part) - self.pca["mean"]
        h = torch.einsum("tld,ldk->tlk", h, self.pca["basis"]) / self.pca["scale"][None, :, None]
        return h.flatten(1).half().cpu(), self.mel(wav).half().cpu()


def _lerp(frames, pos, start, length):
    """在 frames 的 [start, start+length) 這一段裡，依小數位置 pos 線性內插。"""
    pos = torch.minimum(pos.clamp(min=0), (length - 1).to(pos.dtype))
    i = pos.floor().long()
    j = torch.minimum(i + 1, length - 1)
    w = (pos - i).unsqueeze(-1).float()
    return frames[start + i].float() * (1 - w) + frames[start + j].float() * w


def sample_rows(mert, mel, time_ms, row_ms, mert_span=None, mel_span=None):
    """依每一列的時間取特徵。time_ms、row_ms 形狀為 [..., 列]。

    mert_span / mel_span 是 (start, length)，供訓練時所有歌曲串在同一個張量裡使用。
    回傳 (mert [..., 列, 512], mel [..., 列, 4*80])
    """
    full = lambda x: (torch.zeros(1, dtype=torch.long), torch.tensor([len(x)]))
    t = (time_ms.double() + OSU_EARLY_MS) / 1000 * SR
    a = _lerp(mert, (t - MERT_CENTER) / MERT_HOP, *(mert_span or full(mert)))
    offset = (torch.arange(MEL_SUB) + 0.5) / MEL_SUB - 0.5
    sub = t.unsqueeze(-1) + offset.double() * row_ms.double().unsqueeze(-1) / 1000 * SR
    start, length = mel_span or full(mel)
    if mel_span is not None:
        start, length = start.unsqueeze(-1), length.unsqueeze(-1)
    return a, _lerp(mel, sub / MEL_HOP, start, length).flatten(-2)
