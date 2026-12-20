"""電腦版介面：加入歌曲 → 檢查節拍 → 生成譜面 → .osz。

python -X utf8 model/gui/main.py                 # 開啟視窗
python -X utf8 model/gui/main.py --browser       # 用瀏覽器開啟
python -X utf8 model/gui/main.py --device cpu    # 有顯卡也只用 CPU
python -X utf8 model/gui/main.py --output D:\\譜面  # 這次輸出到別的資料夾
"""
import argparse
import os
import secrets
import shutil
import sys
import tempfile
import time
import traceback
import webbrowser

HERE = os.path.dirname(os.path.abspath(__file__))
MODEL = os.path.dirname(HERE)
sys.path[:0] = [MODEL]

PORTS = (47615, 47616, 47617, 0)   # 盡量固定，介面的設定是依網址儲存的
TITLE = "OSU-Mania-PLAYER"
WORK_PREFIX = "ai-mania-"


def clean_old_work():
    """程式不正常結束時會留下暫存檔，兩天後清掉。"""
    root = tempfile.gettempdir()
    for name in os.listdir(root):
        path = os.path.join(root, name)
        if name.startswith(WORK_PREFIX) and time.time() - os.path.getmtime(path) > 2 * 86400:
            shutil.rmtree(path, ignore_errors=True)


def make_server(studio, web, token, config):
    from gui.server import Server
    for port in PORTS:
        try:
            return Server(port, studio, web, token, config).start()
        except OSError:
            if port == 0:
                raise


def open_window(server, studio):
    """開啟獨立視窗，關閉後才返回。"""
    import webview
    from gui.config import data_folder
    from gui.messages import translate

    def closing():
        if not studio.busy():
            return True
        import ctypes
        MB_YESNO, MB_ICONWARNING, MB_TOPMOST, IDYES = 0x4, 0x30, 0x40000, 6
        return ctypes.windll.user32.MessageBoxW(
            None, translate("還有歌曲正在處理，確定要關閉嗎？", server.language), TITLE, MB_YESNO | MB_ICONWARNING | MB_TOPMOST) == IDYES

    # 讓滑鼠移入的音效一開啟就能響，不必先點一下
    os.environ.setdefault("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", "--autoplay-policy=no-user-gesture-required")
    from webview.platforms import winforms
    if winforms.renderer != "edgechromium":   # pywebview 會默默改用 IE 核心，介面跑不起來
        raise RuntimeError("電腦沒有 Microsoft Edge WebView2，改用瀏覽器開啟")
    webview.settings["ALLOW_DOWNLOADS"] = False
    window = webview.create_window(TITLE, server.url, width=1280, height=860, min_size=(960, 640),
                                   background_color="#07060d")

    def choose_folder(current):
        chosen = window.create_file_dialog(webview.FileDialog.FOLDER, directory=current if os.path.isdir(current) else "")
        return chosen[0] if chosen else None

    server.choose_folder = choose_folder
    window.events.closing += closing
    webview.start(gui="edgechromium", private_mode=False, storage_path=os.path.join(data_folder(), "webview"))


def open_browser(server, studio):
    """用預設瀏覽器開啟。分頁關閉一段時間後自動結束。"""
    webbrowser.open(server.url)
    print(f"請在瀏覽器使用：{server.url}")
    while studio.busy() or time.monotonic() - server.last_seen < 120:
        time.sleep(2)


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--browser", action="store_true", help="用瀏覽器開啟，不開獨立視窗")
    p.add_argument("--device", choices=["cuda", "cpu"])
    p.add_argument("--output", help="這次的輸出位置，不會記住")
    args = p.parse_args()
    from gui.config import Config, data_folder
    if sys.stdout is None or sys.stderr is None:  # 沒有命令列視窗時，訊息寫到紀錄檔
        log = open(os.path.join(data_folder(), "log.txt"), "w", encoding="utf-8", buffering=1)
        sys.stdout, sys.stderr = log, log

    from gui.jobs import Engine, Studio
    clean_old_work()
    work = tempfile.mkdtemp(prefix=WORK_PREFIX)
    try:
        config = Config()
        studio = Studio(Engine(args.device), work, *config.choose_output(args.output))
        server = make_server(studio, os.path.join(HERE, "web"), secrets.token_urlsafe(24), config)
        if not args.browser:
            try:
                return open_window(server, studio)
            except Exception:
                traceback.print_exc()
        open_browser(server, studio)
    finally:
        shutil.rmtree(work, ignore_errors=True)


if __name__ == "__main__":
    main()
    # 背景可能還在計算，不等它結束
    sys.stdout.flush()
    os._exit(0)
