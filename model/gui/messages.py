"""把給介面看的中文訊息換成日文或英文。

程式裡一律直接寫中文，送出時才由 server.py 翻譯，所以同一份狀態可以用任何語言讀取。
新增訊息時要在 TABLE 補上翻譯，test_gui.py 會檢查有沒有遺漏。
"""
import re

LANGUAGES = ("zh-Hant", "ja", "en")

# 中文句型：(日文, 英文)。{} 是會變動的部分，各語言的順序可以不同。
TABLE = {
    # 操作不合理
    "{name}要在 {low}～{high} 之間": ("{name}は {low}～{high} の範囲で入力してください", "{name} must be between {low} and {high}"),
    "每拍長度": ("1拍の長さ", "Beat length"),
    "BPM ": ("BPM", "BPM"),
    "時間": ("時間", "Time"),
    "每小節的拍數": ("1小節の拍数", "Beats per bar"),
    "密度": ("密度", "Density"),
    "長按比例": ("ロングノーツの割合", "Hold ratio"),
    "去噪步數": ("ノイズ除去のステップ数", "Denoising steps"),
    "種子": ("シード", "Seed"),
    "至少要有一段節拍": ("拍の区間が1つ以上必要です", "At least one timing section is required"),
    "節拍的格式不正確": ("拍のデータの形式が正しくありません", "The timing data is not valid"),
    "至少要選一個難度": ("難易度を1つ以上選んでください", "Choose at least one difficulty"),
    "歌名不能是空的": ("曲名を入力してください", "The title cannot be empty"),
    "這個檔案無法播放": ("このファイルは再生できません", "This file cannot be played"),
    "無法更新 .osz，請先關閉正在使用它的程式": (".osz を更新できません。使用中のアプリを閉じてください", "Cannot update the .osz. Close any program that is using it"),
    "生成中不能更改輸出位置": ("生成中は保存先を変更できません", "The output folder cannot be changed while generating"),
    "無法在這個位置寫入檔案，請換一個資料夾": ("この場所には書き込めません。別のフォルダーを選んでください", "Cannot write to this location. Choose another folder"),
    "要先設定節拍": ("先に拍を設定してください", "Set the timing first"),
    "找不到檔案": ("ファイルが見つかりません", "File not found"),
    "這首歌已經移除": ("この曲は削除されています", "This song has been removed"),
    "這首歌正在處理中": ("この曲は処理中です", "This song is being processed"),
    "請輸入完整的資料夾路徑，例如 D:\\譜面": ("フォルダーのフルパスを入力してください（例：D:\\beatmaps）", "Enter a full folder path, for example D:\\beatmaps"),
    "檔案太大": ("ファイルが大きすぎます", "The file is too large"),
    "資料格式不正確": ("データの形式が正しくありません", "The data format is not valid"),
    "只支援 Windows": ("Windows のみ対応しています", "Only Windows is supported"),
    "不允許的來源": ("許可されていないアクセス元です", "This origin is not allowed"),
    "找不到": ("見つかりません", "Not found"),
    "權杖不正確，請重新開啟程式": ("認証に失敗しました。アプリを開き直してください", "Authorization failed. Please restart the app"),
    "程式發生錯誤：{error}": ("エラーが発生しました：{error}", "Something went wrong: {error}"),
    # 工作進度
    "讀取音檔…": ("音声を読み込み中…", "Reading audio…"),
    "偵測節拍…": ("拍を検出中…", "Detecting beats…"),
    "載入模型…": ("モデルを読み込み中…", "Loading model…"),
    "分析音樂…": ("音楽を解析中…", "Analyzing music…"),
    "{level}：{done} / {total} 步": ("{level}：{done} / {total} ステップ", "{level}: step {done} of {total}"),
    "打包…": ("パッケージ化中…", "Packaging…"),
    "取消中…": ("キャンセル中…", "Canceling…"),
    # 工作失敗
    "無法啟動運算程式：{error}": ("計算エンジンを起動できません：{error}", "Cannot start the generator: {error}"),
    "記憶體不足，請先關閉其他使用顯示卡的程式": ("メモリが足りません。GPU を使っている他のアプリを閉じてください", "Out of memory. Close other programs that use the graphics card"),
    "找不到 NVIDIA 顯示卡，改用 CPU 運算，一首歌需要幾分鐘": ("NVIDIA の GPU が見つからないため CPU で計算します（1 曲あたり数分かかります）", "No NVIDIA graphics card found. Using the CPU; each song takes a few minutes"),
    "這張 NVIDIA 顯示卡太舊，改用 CPU 運算，一首歌需要幾分鐘": ("この NVIDIA の GPU は古いため CPU で計算します（1 曲あたり数分かかります）", "This NVIDIA graphics card is too old. Using the CPU; each song takes a few minutes"),
    "NVIDIA 驅動程式太舊，目前改用 CPU 運算。更新驅動程式後就能使用顯示卡": ("NVIDIA ドライバーが古いため CPU で計算します。ドライバーを更新すると GPU を使えます", "The NVIDIA driver is too old, so the CPU is used. Update the driver to use the graphics card"),
    "偵測失敗：{text}": ("検出に失敗しました：{text}", "Detection failed: {text}"),
    "沒有生成任何音符，請檢查節拍設定": ("ノーツが生成されませんでした。拍の設定を確認してください", "No notes were generated. Check the timing"),
    "偵測不到穩定的節拍，需要手動指定 BPM 與第一拍的時間": ("安定した拍を検出できませんでした。BPM と最初の拍の時間を手動で設定してください", "No steady beat was found. Set the BPM and the first beat manually"),
    "無法讀取{kind}（{reason}）": ("{kind}を読み込めません（{reason}）", "Cannot read the {kind} ({reason})"),
    "音檔": ("音声ファイル", "audio file"),
    "圖片": ("画像", "image"),
    "音檔太短或無法解碼: {path}": ("音声が短すぎるか、デコードできません：{path}", "The audio is too short or cannot be decoded: {path}"),
    # 歌單
    "裡面沒有譜面": ("譜面が入っていません", "It contains no beatmaps"),
    "譜面的格式不正確": ("譜面の形式が正しくありません", "The beatmap format is not valid"),
    "沒有 4K 的 osu!mania 譜面": ("4K の osu!mania 譜面がありません", "It has no 4K osu!mania beatmap"),
    "沒有紅線": ("タイミングポイントがありません", "It has no timing points"),
    "紅線的 BPM 不合理": ("タイミングポイントの BPM が不正です", "A timing point has an invalid BPM"),
    "檔案損壞或無法讀取": ("ファイルが壊れているか、読み込めません", "The file is damaged or unreadable"),
    "找不到這個檔案，可能已經被移走": ("ファイルが見つかりません。移動された可能性があります", "The file was not found. It may have been moved"),
    "沒有封面": ("カバー画像がありません", "There is no cover"),
    "封面太大": ("カバー画像が大きすぎます", "The cover is too large"),
    "檔案損壞或不是 .osz": ("ファイルが壊れているか、.osz ではありません", "The file is damaged or is not an .osz"),
    # 視窗與設定
    "找不到上次的輸出位置「{saved}」，改用預設位置。": ("前回の保存先「{saved}」が見つからないため、既定の場所を使います。", "The previous output folder \"{saved}\" was not found, so the default one is used."),
    "還有歌曲正在處理，確定要關閉嗎？": ("処理中の曲があります。閉じてもよろしいですか？", "Songs are still being processed. Close anyway?"),
}

# 這些部分本身也是程式產生的中文，要一起翻譯；其他（難度名稱、路徑、系統的錯誤）維持原樣
NESTED = ("name", "kind", "text")

# 其他部分可能含有括號或冒號，這些要限定內容才不會切錯位置
SHAPES = {"done": r"\d+", "total": r"\d+", "kind": "[^（]+"}


def _pattern(template):
    parts = re.split(r"\{(\w+)\}", template)
    return re.compile("".join(f"(?P<{p}>{SHAPES.get(p, '.+')})" if i % 2 else re.escape(p) for i, p in enumerate(parts)), re.DOTALL)


PATTERNS = [(_pattern(template), row) for template, row in TABLE.items() if "{" in template]


def translate(text, language):
    """沒有對應的翻譯時回傳原文。"""
    if language not in LANGUAGES[1:] or not text:
        return text
    column = LANGUAGES.index(language) - 1
    if text in TABLE:
        return TABLE[text][column]
    for pattern, row in PATTERNS:
        if match := pattern.fullmatch(text):
            values = {k: translate(v, language) if k in NESTED else v for k, v in match.groupdict().items()}
            return row[column].format(**values)
    return text
