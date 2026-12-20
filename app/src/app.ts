import { Capacitor } from '@capacitor/core'
import { AudioEngine } from './audio'

export interface ChartMeta {
  id: string
  label: string
  file: string
  notes: number
  /** 變速歌曲是「最低～最高」。 */
  bpm: number | string
}

export interface Song {
  id: string
  title: string
  artist: string
  audio: string
  /** 譜面對齊音樂所需的固定偏移（毫秒）。 */
  offset: number
  charts: ChartMeta[]
  /** 封面圖片；沒有時顯示預設圖案。 */
  cover?: Blob
  /** 從 .osz 匯入，檔案存在手機裡。 */
  imported?: boolean
}

let engine: AudioEngine | null = null
/** 第一次使用時才建立，必須由點擊觸發。 */
export const getEngine = (): AudioEngine => (engine ??= new AudioEngine())

/** 進入全螢幕並鎖定直向。電腦或不支援的瀏覽器會略過；APK 由原生端處理，網頁的全螢幕要求會被外殼取消。 */
export async function enterFullscreen(): Promise<void> {
  if (Capacitor.isNativePlatform()) return
  if (!matchMedia('(pointer: coarse)').matches || document.fullscreenElement) return
  try {
    await document.documentElement.requestFullscreen({ navigationUI: 'hide' })
    await (screen.orientation as ScreenOrientation & { lock?(o: string): Promise<void> }).lock?.('portrait')
  } catch {
    // 不影響遊玩
  }
}
