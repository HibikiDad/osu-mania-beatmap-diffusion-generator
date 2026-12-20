export interface Settings {
  /** 介面語言，可用的值見 i18n.ts。 */
  language: string
  speed: number
  /** 判定線離畫面底部的比例。 */
  lineHeight: number
  musicVolume: number
  sfxVolume: number
  /** 按下按鈕的音效，電腦版還包含滑鼠移入的音效。 */
  uiVolume: number
  perspective: boolean
  autoplay: boolean
  debug: boolean
  /** Perfect 的判定範圍（±毫秒），其他等級跟著放寬。 */
  perfectMs: number
  /** 長按可以提早多少毫秒放開。 */
  tailMs: number
  /** 聽到聲音並按下，比時鐘估計的晚多少毫秒。舊版的 latency 基準不同，所以換了名稱。 */
  latencyMs: number
  /** 每首歌的譜面微調，正值代表音符往後移。 */
  songOffsets: Record<string, number>
}

const KEY = 'mania-settings'

const DEFAULTS: Settings = {
  language: 'zh-Hant',
  speed: 5,
  lineHeight: 0.2,
  musicVolume: 0.8,
  sfxVolume: 0.5,
  uiVolume: 0.4,
  perspective: true,
  autoplay: false,
  debug: true,
  perfectMs: 80,
  tailMs: 250,
  latencyMs: 0,
  songOffsets: {},
}

const load = (): Settings => {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') }
  } catch {
    return { ...DEFAULTS }
  }
}

export const settings = load()

export function saveSettings(): void {
  localStorage.setItem(KEY, JSON.stringify(settings))
}

/** 音符從出現到抵達判定線的毫秒數。 */
export const approachMs = (speed: number): number => 6000 / speed
