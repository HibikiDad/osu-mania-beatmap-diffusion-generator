"""使用者的設定檔與輸出位置。"""
import json
import os
import tempfile

PROJECT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


def data_folder():
    path = os.path.join(os.environ.get("LOCALAPPDATA") or tempfile.gettempdir(), "OSU-Mania-PLAYER")
    os.makedirs(path, exist_ok=True)
    return path


def default_output():
    return os.path.abspath(os.environ.get("AI_MANIA_OUTPUT") or os.path.join(PROJECT, "output_map"))


class Config:
    def __init__(self, path=None):
        self.path = path or os.path.join(data_folder(), "settings.json")

    def saved_output(self):
        try:
            with open(self.path, encoding="utf-8") as f:
                value = json.load(f).get("output")
        except (OSError, ValueError, AttributeError):
            return None
        return value if isinstance(value, str) and os.path.isabs(value) else None

    def save_output(self, folder):
        """folder 是 None 時恢復預設。"""
        part = self.path + ".part"
        with open(part, "w", encoding="utf-8") as f:
            json.dump({"output": folder} if folder else {}, f, ensure_ascii=False)
        os.replace(part, self.path)

    def choose_output(self, argument=None):
        """回傳 (輸出位置, 要提示的訊息)。依序採用：命令列參數、上次的選擇、預設位置。"""
        if argument:
            return os.path.abspath(argument), ""
        saved = self.saved_output()
        if saved and os.path.isdir(saved):
            return saved, ""
        default = default_output()
        return default, f"找不到上次的輸出位置「{saved}」，改用預設位置。" if saved else ""
