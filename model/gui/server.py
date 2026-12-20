"""介面用的本機伺服器。

只綁 127.0.0.1，而且每個 /api 請求都要帶啟動時產生的權杖，其他裝置與其他網頁都不能操作。
"""
import hmac
import json
import mimetypes
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlsplit

from .config import default_output
from .jobs import Refused
from .library import Library
from .messages import LANGUAGES, translate

MAX_UPLOAD = 2 * 2 ** 30
MAX_COVER = 50 * 2 ** 20
MAX_JSON = 2 ** 20
# Windows 的登錄檔可能把 .js 設成別的類型，瀏覽器會拒絕執行
TYPES = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
         ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".woff2": "font/woff2"}


def open_folder(folder, file=None):
    os.makedirs(folder, exist_ok=True)
    if sys.platform != "win32":
        raise Refused("只支援 Windows")
    if file:
        subprocess.Popen(f'explorer /select,"{file}"')
    else:
        os.startfile(folder)


class Server(ThreadingHTTPServer):
    daemon_threads = True
    # Windows 上開啟這個選項會讓兩個程式同時綁在同一個連接埠
    allow_reuse_address = False

    def __init__(self, port, studio, web, token, config=None):
        self.studio, self.web, self.token, self.config = studio, os.path.abspath(web), token, config
        self.library = Library()
        self.choose_folder = None   # 開啟選資料夾的視窗；用瀏覽器時沒有，改為輸入路徑
        self.last_seen = time.monotonic()
        self.language = LANGUAGES[0]   # 介面最近使用的語言，關閉視窗時的訊息要用
        super().__init__(("127.0.0.1", port), Handler)
        self.port = self.server_address[1]
        self.url = f"http://127.0.0.1:{self.port}/#{token}"

    def start(self):
        threading.Thread(target=self.serve_forever, daemon=True).start()
        return self

    def handle_error(self, request, client_address):
        if not isinstance(sys.exc_info()[1], ConnectionError):  # 關閉視窗時連線會中斷，不必記錄
            super().handle_error(request, client_address)


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server: Server

    def log_message(self, *_):
        pass

    def do_GET(self):
        self.handle_request(self.get)

    def do_POST(self):
        self.handle_request(self.post)

    def handle_request(self, action):
        self.read_all = False
        self.language = self.headers.get("X-Language", LANGUAGES[0])
        url = urlsplit(self.path)
        parts = [unquote(p) for p in url.path.split("/") if p]
        query = {k: v[0] for k, v in parse_qs(url.query).items()}
        try:
            if self.headers.get("Host") != f"127.0.0.1:{self.server.port}":
                return self.fail(403, "不允許的來源")
            if parts[:1] != ["api"]:
                return self.static(parts) if self.command == "GET" else self.fail(404, "找不到")
            if not hmac.compare_digest(self.headers.get("X-Token", "").encode(), self.server.token.encode()):
                return self.fail(403, "權杖不正確，請重新開啟程式")
            self.server.last_seen = time.monotonic()
            self.server.language = self.headers.get("X-Language", self.server.language)
            action(parts[1:], query)
        except Refused as error:
            self.fail(400, str(error))
        except ConnectionError:
            self.close_connection = True
        except Exception as error:
            traceback.print_exc()
            self.fail(500, f"程式發生錯誤：{error}")

    # ---- 路徑 ----

    def get(self, parts, query):
        studio = self.server.studio
        match parts:
            case ["state"]:
                state = studio.wait(int(query.get("since", -1)))
                songs = [{**s, "message": self.translate(s["message"])} for s in state["songs"]]
                self.json({**state, "songs": songs, "error": self.translate(state["error"]),
                           "notice": self.translate(state["notice"]),
                           "deviceNote": self.translate(state["deviceNote"]), "canChoose": bool(self.server.choose_folder),
                           "defaultOutput": state["output"] == default_output()})
            case ["songs", key, "audio"]:
                self.file(studio.path(key, "audio"))
            case ["songs", key, "cover"]:
                self.file(studio.path(key, "cover"))
            case ["library"]:
                songs = self.server.library.songs(studio.output)
                self.json({"songs": [{**s, "error": self.translate(s["error"])} if s.get("error") else s for s in songs]})
            case ["library", "osz"]:
                self.file(self.server.library.path(studio.output, query.get("name", "")))
            case ["library", "cover"]:
                data, extension = self.server.library.image(studio.output, query.get("name", ""))
                self.reply(200, data, TYPES.get(extension) or mimetypes.guess_type("x" + extension)[0]
                           or "application/octet-stream")
            case ["songs", key, "osz"]:
                self.file(studio.path(key, "output"))
            case ["songs", key, "image", level]:
                self.reply(200, studio.image(key, int(level)), "application/octet-stream")
            case _:
                self.fail(404, "找不到")

    def post(self, parts, query):
        studio = self.server.studio
        match parts:
            case ["songs"]:
                key, path = studio.new_file(query.get("name", ""))
                try:
                    self.save(path)
                except BaseException:
                    shutil.rmtree(os.path.dirname(path), ignore_errors=True)
                    raise
                studio.add(key, path)
                self.json({"id": key})
            case ["songs", key, "update"]:
                studio.update(key, self.body())
                self.json({})
            case ["songs", key, "generate"]:
                studio.generate(key, self.body())
                self.json({})
            case ["songs", key, ("detect" | "cancel" | "remove") as name]:
                self.body()
                getattr(studio, name)(key)
                self.json({})
            case ["songs", key, "cover"]:
                # 沒有內容代表移除封面
                if self.length(MAX_COVER) == 0:
                    studio.set_cover(key, "")
                else:
                    handle, path = tempfile.mkstemp(dir=studio.work)
                    os.close(handle)
                    try:
                        self.save(path, MAX_COVER)
                        studio.set_cover(key, path)
                    finally:
                        os.remove(path)
                self.json({})
            case ["library"]:
                name = self.server.library.add(studio.output, query.get("name", ""), self.save)
                self.json({"file": name})
            case ["output"]:
                self.set_output(self.body())
                self.json({})
            case ["open-folder"]:
                key = self.body().get("id")
                open_folder(studio.output, studio.path(key, "output") if key else None)
                self.json({})
            case _:
                self.fail(404, "找不到")

    def set_output(self, data):
        """{"choose": true} 開啟選資料夾的視窗、{"path": …} 直接指定、{"reset": true} 恢復預設。"""
        server = self.server
        if data.get("reset"):
            folder = default_output()
        elif data.get("choose") and server.choose_folder:
            folder = server.choose_folder(server.studio.output)
            if not folder:
                return
        else:
            folder = str(data.get("path", "")).strip().strip('"')
            if not os.path.isabs(folder):
                raise Refused("請輸入完整的資料夾路徑，例如 D:\\譜面")
        server.studio.set_output(folder)
        if server.config:
            server.config.save_output(None if data.get("reset") else server.studio.output)

    def static(self, parts):
        path = os.path.abspath(os.path.join(self.server.web, *(parts or ["desktop.html"])))
        if os.path.commonpath([path, self.server.web]) != self.server.web or not os.path.isfile(path):
            return self.fail(404, "找不到")
        self.file(path)

    # ---- 收送資料 ----

    def length(self, limit):
        size = int(self.headers.get("Content-Length") or 0)
        if not 0 <= size <= limit:
            raise Refused("檔案太大")
        return size

    def save(self, path, limit=MAX_UPLOAD):
        left = self.length(limit)
        with open(path, "wb") as f:
            while left:
                chunk = self.rfile.read(min(left, 2 ** 20))
                if not chunk:
                    raise ConnectionAbortedError
                f.write(chunk)
                left -= len(chunk)
        self.read_all = True

    def body(self):
        raw = self.rfile.read(self.length(MAX_JSON))
        self.read_all = True
        try:
            data = json.loads(raw or b"{}")
        except ValueError:
            raise Refused("資料格式不正確") from None
        if not isinstance(data, dict):
            raise Refused("資料格式不正確")
        return data

    def headers_for(self, status, size, kind):
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(size))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        # 還沒讀完請求內容就回覆時，這條連線不能再用
        if self.command == "POST" and not self.read_all:
            self.send_header("Connection", "close")
            self.close_connection = True
        self.end_headers()

    def reply(self, status, data, kind):
        self.headers_for(status, len(data), kind)
        self.wfile.write(data)

    def json(self, data, status=200):
        self.reply(status, json.dumps(data, ensure_ascii=False).encode(), "application/json; charset=utf-8")

    def translate(self, text):
        return translate(text, self.language)

    def fail(self, status, message):
        self.json({"error": self.translate(message)}, status)

    def file(self, path):
        kind = TYPES.get(os.path.splitext(path)[1].lower()) or mimetypes.guess_type(path)[0] or "application/octet-stream"
        with open(path, "rb") as f:
            self.headers_for(200, os.fstat(f.fileno()).st_size, kind)
            shutil.copyfileobj(f, self.wfile, 2 ** 20)
