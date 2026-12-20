"""免安裝版的進入點，位置是「程式資料夾/program/start.py」。設定好路徑後執行 model/gui/main.py。"""
import glob
import os
import runpy
import sys
import traceback

PROGRAM = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(PROGRAM)
DATA = os.path.join(os.environ.get("LOCALAPPDATA") or os.path.expanduser("~"), "OSU-Mania-PLAYER")


def unblock():
    """從網路下載的檔案帶有「來自其他電腦」的標記，.NET 會拒絕載入，視窗就開不起來。"""
    packages = os.path.join(PROGRAM, "python", "Lib", "site-packages")
    for name in ("webview", "pythonnet", "clr_loader"):
        for path in glob.glob(os.path.join(glob.escape(os.path.join(packages, name)), "**", "*.dll"), recursive=True):
            try:
                os.remove(path + ":Zone.Identifier")
            except OSError:
                pass   # 沒有標記，或資料夾不能寫入


def prepare():
    os.environ.update({
        "AI_MANIA_MODELS": os.path.join(PROGRAM, "models"),
        "AI_MANIA_OUTPUT": os.path.join(ROOT, "output_map"),
        # 模型都在資料夾裡，不連網；transformers 會把模型的程式碼複製到 HF_HOME
        "HF_HOME": os.path.join(DATA, "huggingface"),
        "HF_HUB_OFFLINE": "1",
        "HF_HUB_DISABLE_TELEMETRY": "1",
        "PATH": os.path.join(PROGRAM, "ffmpeg") + os.pathsep + os.environ.get("PATH", ""),
    })
    os.environ.setdefault("USERNAME", "user")   # 沒有這個變數時 torch 會載入失敗
    for name in ("HF_MODULES_CACHE", "TRANSFORMERS_CACHE"):   # 使用者電腦上別的設定不要影響這裡
        os.environ.pop(name, None)


def message(text):
    import ctypes
    ctypes.windll.user32.MessageBoxW(None, text, "OSU-Mania-PLAYER", 0x10)


def missing_part():
    """NVIDIA 版分成兩個壓縮檔，只解壓縮第 1 個時沒有 torch。"""
    return not os.path.exists(os.path.join(PROGRAM, "python", "Lib", "site-packages", "torch", "__init__.py"))


MISSING_PART = """檔案不完整。NVIDIA 版有兩個壓縮檔，請把 OSU-Mania-PLAYER-NVIDIA-2.zip 也解壓縮到和第 1 個相同的位置，再重新開啟。

ファイルが不足しています。NVIDIA 版は 2 つの ZIP に分かれています。OSU-Mania-PLAYER-NVIDIA-2.zip も 1 つ目と同じ場所に展開してから、もう一度開いてください。

Some files are missing. The NVIDIA edition comes as two ZIP files. Extract OSU-Mania-PLAYER-NVIDIA-2.zip to the same location as the first one, then open the app again.

{folder}"""


def show_error():
    text = traceback.format_exc()
    try:
        os.makedirs(DATA, exist_ok=True)
        with open(os.path.join(DATA, "error.txt"), "w", encoding="utf-8") as f:
            f.write(text)
    except OSError:
        pass
    message(f"程式無法啟動。\n\n{text[-800:]}\n\n完整訊息：{os.path.join(DATA, 'error.txt')}")


if __name__ == "__main__":
    if missing_part():
        message(MISSING_PART.format(folder=os.path.dirname(ROOT)))
        sys.exit(1)
    try:
        unblock()
        prepare()
        main = os.path.join(PROGRAM, "model", "gui", "main.py")
        sys.argv[0] = main
        runpy.run_path(main, run_name="__main__")
    except Exception:
        show_error()
        sys.exit(1)
