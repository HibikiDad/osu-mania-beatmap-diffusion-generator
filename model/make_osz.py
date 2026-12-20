"""歌曲 → 自動偵測節拍 → 生成普通與困難譜面 → 打包成 .osz。

python -X utf8 model/make_osz.py 歌曲.mp3                      # 輸出到 output_map/
python -X utf8 model/make_osz.py 歌曲.mp3 --title 歌名 --artist 作者
python -X utf8 model/make_osz.py 歌曲.mp3 --bpm 138 --offset 1400   # 節拍偵測不準時手動指定

一次可以給多個檔案。譜面時間依照 osu! 的慣例（比實際起音早 OSU_EARLY_MS），可以直接匯入 osu!。
"""
import argparse
import json
import os
import re
import sys
import tempfile
import zipfile
from dataclasses import replace

from beats import BeatDetector, describe
from chart import RedLine, background, write_osu
from features import OSU_EARLY_MS, default_device, load_audio, run_tool

HERE = os.path.dirname(os.path.abspath(__file__))
OUTPUT = os.path.join(os.path.dirname(HERE), "output_map")
COVER = "cover.jpg"   # 封面在 .osz 裡的檔名
COVER_SIZE = 1280     # 封面長邊最多幾像素
LEVELS = [("normal", "AI 普通", 4.5), ("hard", "AI 困難", 6.5)]


def default_steps(device):
    """CPU 每一步要好幾秒，減少步數；譜面的音符數差不多，長按略少。"""
    return 50 if device == "cuda" else 16


def read_names(path):
    """歌名與作者：先看檔案標籤，沒有就從檔名「作者 - 歌名」猜。"""
    out = run_tool("ffprobe", "-v", "error", "-show_entries", "format_tags:stream_tags", "-of", "json", path)
    info = json.loads(out.decode("utf-8", "replace"))
    tags = {}
    for group in [*info.get("streams", []), info.get("format", {})]:
        tags.update({k.lower(): v.strip() for k, v in group.get("tags", {}).items()})
    name = os.path.splitext(os.path.basename(path))[0]
    artist, _, title = name.rpartition(" - ")
    return tags.get("title") or title.strip(), tags.get("artist") or artist.strip()


def pack_audio(path, folder):
    """osu! 與瀏覽器都支援的格式直接複製，其他（m4a、flac、影片…）轉成 ogg。"""
    extension = os.path.splitext(path)[1].lower()
    if extension in (".mp3", ".ogg"):
        return path, "audio" + extension
    out = os.path.join(folder, "audio.ogg")
    run_tool("ffmpeg", "-v", "error", "-y", "-i", path, "-map", "0:a:0", "-map_metadata", "-1",
             "-ac", "2", "-c:a", "libvorbis", "-q:a", "6", out)
    return out, "audio.ogg"


def convert_cover(source, out, stream="0:v:0"):
    """圖片 → JPG，太大的會縮小。"""
    run_tool("ffmpeg", "-v", "error", "-y", "-i", source, "-map", stream, "-frames:v", "1", "-update", "1",
             "-vf", f"scale='min({COVER_SIZE},iw)':'min({COVER_SIZE},ih)':force_original_aspect_ratio=decrease",
             "-q:v", "3", "-map_metadata", "-1", "-f", "image2", out, kind="圖片")
    return out


def read_cover(path, folder):
    """取出音檔內嵌的封面，沒有就回傳空字串。影片本身的畫面不算封面。"""
    out = run_tool("ffprobe", "-v", "error", "-select_streams", "v",
                   "-show_entries", "stream=index:stream_disposition=attached_pic", "-of", "json", path)
    for stream in json.loads(out.decode("utf-8", "replace")).get("streams", []):
        if stream.get("disposition", {}).get("attached_pic"):
            try:
                return convert_cover(path, os.path.join(folder, COVER), f"0:{stream['index']}")
            except ValueError:   # 封面壞掉不影響歌曲
                return ""
    return ""


def one_line(text):
    return re.sub(r"\s+", " ", text).strip()


def song_names(path, title=None, artist=None):
    tag_title, tag_artist = read_names(path)
    return one_line(title or tag_title), one_line(artist or tag_artist) or "未知"


def file_name(title, artist):
    return re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", f"{artist} - {title}")[:150].strip(" .") + ".osz"


def to_osu_time(red_lines):
    """實際起音的時間 → osu! 的時間"""
    return [replace(r, time=r.time - OSU_EARLY_MS) for r in red_lines]


def write_osz(out, audio, title, artist, red_lines, charts, cover=""):
    """red_lines 使用 osu! 的時間；charts 是 [(檔名, 難度名稱, 音符)]；cover 是 JPG 的路徑。全部寫完才換成正式檔名。"""
    os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
    part = out + ".part"
    try:
        with tempfile.TemporaryDirectory() as temp:
            source, audio_name = pack_audio(audio, temp)
            with zipfile.ZipFile(part, "w", zipfile.ZIP_DEFLATED) as z:
                z.write(source, audio_name, zipfile.ZIP_STORED)
                for key, version, notes in charts:
                    if not notes:
                        raise ValueError("沒有生成任何音符")
                    path = os.path.join(temp, key + ".osu")
                    write_osu(path, notes, red_lines, audio_name, title, artist, version, COVER if cover else "")
                    z.write(path, key + ".osu")
                if cover:
                    z.write(cover, COVER, zipfile.ZIP_STORED)
        os.replace(part, out)
    finally:
        if os.path.exists(part):
            os.remove(part)


def set_cover(out, cover):
    """只更換 .osz 的封面；cover 是空字串時移除。譜面不變。"""
    part = out + ".part"
    try:
        with zipfile.ZipFile(out) as old, zipfile.ZipFile(part, "w", zipfile.ZIP_DEFLATED) as new:
            for item in old.infolist():
                if item.filename == COVER:
                    continue
                data = old.read(item)
                if item.filename.endswith(".osu"):
                    text = re.sub(r"\[Events\]\n.*?\n\n", "", data.decode("utf-8"), flags=re.S)
                    lines = "\n".join([*background(COVER if cover else ""), "[TimingPoints]"])
                    data = text.replace("[TimingPoints]", lines, 1).encode("utf-8")
                new.writestr(item, data)
            if cover:
                new.write(cover, COVER, zipfile.ZIP_STORED)
        os.replace(part, out)
    finally:
        if os.path.exists(part):
            os.remove(part)


def make_osz(audio, generator, detector, title=None, artist=None, red_lines=None, hold=0.15, seed=0,
             folder=OUTPUT, steps=50):
    """red_lines 以實際起音為準；不給就自動偵測。回傳 .osz 的路徑。"""
    title, artist = song_names(audio, title, artist)
    wav = load_audio(audio)
    if red_lines is None:
        red_lines = detector(wav)
        print(f"{title}：偵測到 {describe(red_lines)}")
    lines = to_osu_time(red_lines)
    features = generator.prepare(wav)
    charts = []
    for key, version, density in LEVELS:
        charts.append((key, version, generator(features, lines, density, hold, seed=seed, steps=steps)))
        print(f"  {version}：{len(charts[-1][2])} 顆")
    out = os.path.join(folder, file_name(title, artist))
    with tempfile.TemporaryDirectory() as temp:
        write_osz(out, audio, title, artist, lines, charts, read_cover(audio, temp))
    print(f"  → {out}")
    return out


def main():
    p = argparse.ArgumentParser()
    p.add_argument("audio", nargs="+")
    p.add_argument("--title")
    p.add_argument("--artist")
    p.add_argument("--bpm", type=float, help="手動指定 BPM，要和 --offset 一起用")
    p.add_argument("--offset", type=float, help="第一個小節開頭的時間（ms，實際聽到的起音）")
    p.add_argument("--hold", type=float, default=0.15, help="長按比例 0~1")
    p.add_argument("--seed", type=int, default=0, help="換一個數字就會得到不同的譜面")
    p.add_argument("--steps", type=int, help="去噪步數，預設顯卡 50、CPU 16")
    p.add_argument("--device", choices=["cuda", "cpu"], default=default_device())
    p.add_argument("--folder", default=OUTPUT)
    args = p.parse_args()
    if (args.bpm is None) != (args.offset is None):
        p.error("--bpm 與 --offset 要一起指定")
    if len(args.audio) > 1 and (args.title or args.artist or args.bpm):
        p.error("一次處理多首歌時，不能指定 --title、--artist、--bpm")

    from generate import Generator
    generator = Generator(device=args.device)
    detector = None if args.bpm else BeatDetector(args.device)
    manual = [RedLine(args.offset, 60000 / args.bpm, 4)] if args.bpm else None
    failed = 0
    for path in args.audio:
        try:
            make_osz(path, generator, detector, args.title, args.artist, manual, args.hold, args.seed,
                     args.folder, args.steps or default_steps(args.device))
        except Exception as error:  # 一首失敗不影響其他首
            failed += 1
            print(f"{path} 失敗：{error}", file=sys.stderr)
    sys.exit(failed > 0)


if __name__ == "__main__":
    main()
