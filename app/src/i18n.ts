import { en } from './locales/en'
import { ja } from './locales/ja'
import { zh, type Messages } from './locales/zh'
import { saveSettings, settings } from './settings'

export const TABLES = { 'zh-Hant': zh, ja, en } satisfies Record<string, Messages>

export type Language = keyof typeof TABLES

/** 各語言用自己的文字顯示，看不懂目前的語言也找得到。 */
export const LANGUAGES: readonly (readonly [Language, string])[] = [['zh-Hant', '繁體中文'], ['ja', '日本語'], ['en', 'English']]

/** 目前語言的文字。切換語言時會換成另一份，所以要在建立畫面時才讀取，不要先存成常數。 */
export let t: Messages = zh

export let language: Language = 'zh-Hant'

function apply(next: string): void {
  language = next in TABLES ? next as Language : 'zh-Hant'
  t = TABLES[language]
  // 讓系統依語言選用漢字字形；單元測試沒有 document
  if (typeof document !== 'undefined') document.documentElement.lang = language
}

/** 切換並記住語言。畫面由呼叫的人重畫。 */
export function setLanguage(next: Language): void {
  apply(next)
  settings.language = next
  saveSettings()
}

/** 沒有填寫的欄位存的是中文，顯示時換成目前的語言。 */
export const localName = (text: string): string =>
  text === zh.untitled ? t.untitled : text === zh.unknown ? t.unknown : text === zh.chart ? t.chart : text

/** 歌曲資料中沒有填寫的欄位換成目前的語言。 */
export const localSong = <C extends { label: string }, S extends { title: string, artist: string, charts: C[] }>(song: S): S => ({
  ...song,
  title: localName(song.title),
  artist: localName(song.artist),
  charts: song.charts.map((chart) => ({ ...chart, label: localName(chart.label) })),
})

apply(settings.language)
