"""製作免安裝版：解壓縮後直接開啟 OSU-Mania-PLAYER.exe，不必安裝 Python 或任何工具。

python -X utf8 model/build_portable.py cpu             # → dist/OSU-Mania-PLAYER-CPU.zip
python -X utf8 model/build_portable.py nvidia          # → dist/OSU-Mania-PLAYER-NVIDIA-1.zip 與 -2.zip
python -X utf8 model/build_portable.py cpu --no-zip    # 只產生資料夾
python -X utf8 model/build_portable.py cpu --zip-only  # 沿用現有的資料夾，只重新壓縮

用 MIR_Final_Project 環境執行（Python 版本要和免安裝版相同，pip 才會選對套件）。
下載的檔案留在 dist/cache/，重做時不必再下載。

GitHub Releases 的單一檔案必須小於 2 GiB，所以 NVIDIA 版把 torch 放進第 2 個壓縮檔。
兩個都是獨立的 zip，解壓縮到同一個位置就會合併成完整的資料夾。

OSU-Mania-PLAYER-CPU/ 或 OSU-Mania-PLAYER-NVIDIA/
  OSU-Mania-PLAYER.exe、備用啟動.bat、使用說明.txt、授權說明.txt
  output_map/          生成的 .osz
  program/
    start.py           進入點，設定路徑後執行 model/gui/main.py
    python/  ffmpeg/  models/  model/  licenses/
"""
import argparse
import glob
import hashlib
import io
import os
import shutil
import subprocess
import sys
import urllib.request
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
PROJECT = os.path.dirname(HERE)
SOURCE = os.path.join(HERE, "portable")
DIST = os.path.join(PROJECT, "dist")
CACHE = os.path.join(DIST, "cache")

# 版本：(torch, 套件來源)。CUDA 13.0 支援 GTX 16 到 RTX 50，驅動程式要 580 以上
EDITIONS = {"cpu": ("torch==2.12.0+cpu", "https://download.pytorch.org/whl/cpu"),
            "nvidia": ("torch==2.12.0+cu130", "https://download.pytorch.org/whl/cu130")}

PYTHON_ZIP = ("https://www.python.org/ftp/python/3.12.10/python-3.12.10-embed-amd64.zip",
              "4acbed6dd1c744b0376e3b1cf57ce906f9dc9e95e68824584c8099a63025a3c3")
# LGPL 的 shared 版，比一般的完整版小很多
FFMPEG_ZIP = ("https://github.com/BtbN/FFmpeg-Builds/releases/download/autobuild-2026-07-31-14-10/"
              "ffmpeg-n7.1.5-12-g1fdbca85aa-win64-lgpl-shared-7.1.zip",
              "0f376f96fb38554ccefb1b2ae9c7c6a7b351f0e60a372b38262c320e8392c5d0")

# GitHub Releases 的單一檔案必須小於 2 GiB
MAX_ZIP = 2 ** 31

CODE = ["beats.py", "chart.py", "diffusion.py", "features.py", "generate.py", "make_osz.py", "unet.py", "mel_filter.npy"]
MERT_FILES = ["config.json", "configuration_MERT.py", "modeling_MERT.py", "preprocessor_config.json", "pytorch_model.bin"]
# 執行時用不到的檔案：C++ 標頭與連結檔、命令列工具、測試
UNUSED = ["bin", "torch/include", "torch/bin", "torch/share", "torch/test", "torch/lib/*.lib",
          # 多顯卡求解器，以及 nvrtc 的另一個版本，沒有其他檔案會載入
          "torch/lib/cusolverMg64_*.dll", "torch/lib/nvrtc64_*.alt.dll",
          "numpy/**/tests", "sympy/**/tests", "networkx/**/tests", "mpmath/tests"]


def download(url, sha256):
    path = os.path.join(CACHE, url.rsplit("/", 1)[-1])
    if not os.path.exists(path):
        print(f"下載 {url}")
        os.makedirs(CACHE, exist_ok=True)
        with urllib.request.urlopen(url) as r, open(path + ".part", "wb") as f:
            shutil.copyfileobj(r, f)
        os.replace(path + ".part", path)
    with open(path, "rb") as f:
        found = hashlib.file_digest(f, "sha256").hexdigest()
    if found != sha256:
        raise SystemExit(f"檔案和預期不同，請刪除後重試：{path}")
    return path


def set_edition(name):
    global EDITION, ROOT, PROGRAM, PYTHON, PACKAGES
    EDITION = name
    ROOT = os.path.join(DIST, f"OSU-Mania-PLAYER-{name.upper()}")
    PROGRAM = os.path.join(ROOT, "program")
    PYTHON = os.path.join(PROGRAM, "python")
    PACKAGES = os.path.join(PYTHON, "Lib", "site-packages")


def copy(source, target):
    os.makedirs(os.path.dirname(target), exist_ok=True)
    shutil.copyfile(source, target)


def add_python():
    with zipfile.ZipFile(download(*PYTHON_ZIP)) as z:
        z.extractall(PYTHON)
    # 有這個檔案時，Python 只會使用列出的位置，不受電腦上其他 Python 的影響
    with open(os.path.join(PYTHON, "python312._pth"), "w", encoding="utf-8") as f:
        f.write("python312.zip\n.\nLib\\site-packages\n")
    torch, index = EDITIONS[EDITION]
    subprocess.run([sys.executable, "-X", "utf8", "-m", "pip", "install", "--no-deps", "--no-compile", "--upgrade",
                    "--disable-pip-version-check", "--cache-dir", os.path.join(CACHE, "pip"), "--target", PACKAGES,
                    "--extra-index-url", index, torch, "-r", os.path.join(SOURCE, "requirements.txt")], check=True)
    for pattern in UNUSED:
        for path in glob.glob(os.path.join(glob.escape(PACKAGES), pattern), recursive=True):
            shutil.rmtree(path) if os.path.isdir(path) else os.remove(path)
    # 沒裝過 Visual C++ 執行階段的電腦缺少 msvcp140.dll，放在 python.exe 旁邊就找得到
    runtime = glob.glob(os.path.join(glob.escape(PACKAGES), "*.dll"))
    if not any(os.path.basename(p).lower() == "msvcp140.dll" for p in runtime):
        raise SystemExit("msvc-runtime 裡沒有 msvcp140.dll")
    for path in runtime:
        os.replace(path, os.path.join(PYTHON, os.path.basename(path)))


def add_ffmpeg():
    with zipfile.ZipFile(download(*FFMPEG_ZIP)) as z:
        for name in z.namelist():
            base = os.path.basename(name)
            if base in ("ffmpeg.exe", "ffprobe.exe") or base.endswith(".dll"):
                target = os.path.join(PROGRAM, "ffmpeg", base)
            elif base == "LICENSE.txt":
                target = os.path.join(PROGRAM, "licenses", "ffmpeg-LICENSE.txt")
            else:
                continue
            os.makedirs(os.path.dirname(target), exist_ok=True)
            with z.open(name) as r, open(target, "wb") as f:
                shutil.copyfileobj(r, f)


def add_models():
    import torch
    from huggingface_hub import hf_hub_download
    sys.path.insert(0, HERE)
    from features import MERT_NAME
    models = os.path.join(PROGRAM, "models")
    copy(os.path.join(HERE, "runs", "v1", "best.pt"), os.path.join(models, "chart.pt"))
    beat = os.path.join(torch.hub.get_dir(), "checkpoints", "beat_this-final0.ckpt")
    if not os.path.exists(beat):
        raise SystemExit("找不到節拍偵測的模型，請先執行一次 model/beats.py 讓它下載")
    copy(beat, os.path.join(models, "beat_this.ckpt"))
    for name in MERT_FILES:
        copy(hf_hub_download(MERT_NAME, name), os.path.join(models, "mert", name))


def for_edition(text):
    """說明檔裡以 [CPU] 或 [NVIDIA] 開頭的行，只留在該版本。"""
    lines = []
    for line in text.splitlines(keepends=True):
        mark = next((f"[{e.upper()}]" for e in EDITIONS if line.startswith(f"[{e.upper()}]")), "")
        if mark in ("", f"[{EDITION.upper()}]"):
            lines.append(line[len(mark):])
    return "".join(lines)


def add_code():
    for name in CODE:
        copy(os.path.join(HERE, name), os.path.join(PROGRAM, "model", name))
    shutil.copytree(os.path.join(HERE, "gui"), os.path.join(PROGRAM, "model", "gui"),
                    ignore=shutil.ignore_patterns("__pycache__"))
    copy(os.path.join(SOURCE, "start.py"), os.path.join(PROGRAM, "start.py"))
    for name in ("使用說明.txt", "授權說明.txt"):   # 加上 BOM 與 CRLF，舊版記事本才能正常顯示
        with open(os.path.join(SOURCE, name), encoding="utf-8") as r, \
                open(os.path.join(ROOT, name), "w", encoding="utf-8-sig", newline="\r\n") as f:
            f.write(for_edition(r.read()))
    for path in glob.glob(os.path.join(glob.escape(PROJECT), "app/src/theme/fonts/*.txt")):
        copy(path, os.path.join(PROGRAM, "licenses", os.path.basename(path)))
    copy(os.path.join(PROJECT, "LICENSE"), os.path.join(PROGRAM, "licenses", "OSU-Mania-PLAYER-LICENSE.txt"))
    copy(os.path.join(HERE, "runs", "v1", "LICENSE"), os.path.join(PROGRAM, "licenses", "chart-model-LICENSE.txt"))
    copy(os.path.join(PYTHON, "LICENSE.txt"), os.path.join(PROGRAM, "licenses", "Python-LICENSE.txt"))
    os.makedirs(os.path.join(ROOT, "output_map"))


def add_launcher():
    """pip 內附的啟動程式後面接上要執行的指令與一小段 Python，就是完整的 .exe。"""
    from pip._vendor import distlib
    with open(os.path.join(os.path.dirname(distlib.__file__), "w64.exe"), "rb") as f:
        launcher = f.read()
    script = ("import os, runpy\n"
              "runpy.run_path(os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))),"
              " 'program', 'start.py'), run_name='__main__')\n")
    packed = io.BytesIO()
    with zipfile.ZipFile(packed, "w") as z:
        z.writestr("__main__.py", script)
    with open(os.path.join(ROOT, "OSU-Mania-PLAYER.exe"), "wb") as f:
        f.write(launcher + b"#!<launcher_dir>\\program\\python\\pythonw.exe -X utf8\n" + packed.getvalue())
    with open(os.path.join(ROOT, "備用啟動.bat"), "w", encoding="ascii", newline="\r\n") as f:
        f.write('@echo off\nstart "" "%~dp0program\\python\\pythonw.exe" -X utf8 "%~dp0program\\start.py" %*\n')


def check_and_compile():
    """用打包好的 Python 確認套件都能載入，並預先編譯，第一次開啟才不會等太久。"""
    python = os.path.join(PYTHON, "python.exe")
    subprocess.run([python, "-B", "-X", "utf8", "-c",
                    "import torch, beat_this.inference, webview, clr; from transformers import AutoModel, HubertModel;"
                    "print('torch', torch.__version__)"], check=True, env={**os.environ, "HF_HUB_OFFLINE": "1"})
    # 解壓縮會改變檔案時間，所以編譯結果不檢查時間。-s 去掉路徑開頭，不把這台電腦的資料夾名稱寫進去
    subprocess.run([python, "-X", "utf8", "-m", "compileall", "-q", "-j", "0", "--invalidation-mode", "unchecked-hash",
                    "-s", ROOT,
                    os.path.join(PYTHON, "Lib"), os.path.join(PROGRAM, "model")], check=True)


def write_zip(target, files, folders=()):
    with zipfile.ZipFile(target + ".part", "w", zipfile.ZIP_DEFLATED, compresslevel=6) as z:
        for folder in folders:
            z.mkdir(folder)
        for path in files:
            z.write(path, os.path.relpath(path, DIST))
    size = os.path.getsize(target + ".part")
    if size >= MAX_ZIP:
        raise SystemExit(f"{target} 有 {size / 2 ** 30:.2f} GiB，超過 GitHub Releases 的單檔上限 2 GiB，要重新分配內容")
    os.replace(target + ".part", target)
    print(f"{target}：{size / 1e6:.0f} MB、{len(files)} 個檔案", flush=True)


def pack():
    files = [os.path.join(folder, name) for folder, _, names in os.walk(ROOT) for name in names]
    output_map = [f"{os.path.basename(ROOT)}/output_map"]
    if EDITION == "nvidia":   # 缺少第 2 個時由 start.py 提示
        torch = os.path.join(PACKAGES, "torch") + os.sep
        write_zip(ROOT + "-1.zip", [p for p in files if not p.startswith(torch)], output_map)
        write_zip(ROOT + "-2.zip", [p for p in files if p.startswith(torch)])
    else:
        write_zip(ROOT + ".zip", files, output_map)
    longest = max(len(os.path.relpath(p, DIST)) for p in files)
    size = sum(os.path.getsize(p) for p in files)
    print(f"解壓縮後 {size / 1e6:.0f} MB、{len(files)} 個檔案，最長路徑 {longest} 字")


def main():
    p = argparse.ArgumentParser()
    p.add_argument("edition", choices=EDITIONS)
    group = p.add_mutually_exclusive_group()
    group.add_argument("--no-zip", action="store_true", help="不壓縮")
    group.add_argument("--zip-only", action="store_true", help="沿用現有的資料夾，只重新壓縮")
    args = p.parse_args()
    if sys.version_info[:2] != (3, 12):
        raise SystemExit("要用 Python 3.12 執行（MIR_Final_Project 環境）")
    set_edition(args.edition)
    if glob.glob(os.path.join(glob.escape(ROOT), "output_map", "*")):
        raise SystemExit(f"{ROOT}\\output_map 裡有譜面，請先移走再重新製作")
    if args.zip_only:
        if not os.path.exists(ROOT):
            raise SystemExit(f"找不到 {ROOT}")
        return pack()
    if os.path.exists(ROOT):
        shutil.rmtree(ROOT)
    for step in (add_python, add_ffmpeg, add_models, add_code, add_launcher, check_and_compile):
        print(f"== {step.__name__}", flush=True)
        step()
    if not args.no_zip:
        pack()


if __name__ == "__main__":
    main()
