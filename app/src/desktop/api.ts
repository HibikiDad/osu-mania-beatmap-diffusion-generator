import type { TimingPoint } from '../chart'
import { language, t } from '../i18n'

/** 和 model/gui/jobs.py 的 Song.view() 對應。 */
export interface SongState {
  id: string
  title: string
  artist: string
  status: 'wait-detect' | 'detecting' | 'ready' | 'manual' | 'wait-generate' | 'generating' | 'done' | 'failed'
  message: string
  progress: number
  remaining: number | null
  level: number | null
  playable: boolean
  /** 封面的版本，換過圖片會變；0 代表沒有封面。 */
  cover: number
  duration: number
  redLines: TimingPoint[]
  output: string
  result: { seed: number, levels: { name: string, notes: number }[] } | null
  /** 完成後又改了歌名或節拍，檔案還是舊的。 */
  stale: boolean
  images: { level: number, version: number, name: string, rows: number }[]
}

export interface AppState {
  version: number
  /** 還在啟動時是 null。 */
  device: 'cuda' | 'cpu' | null
  deviceName: string | null
  /** 有顯卡版卻只能用 CPU 的原因，沒有時是空字串。 */
  deviceNote: string
  defaultSteps: number | null
  error: string
  songs: SongState[]
  /** 譜面輸出的資料夾。 */
  output: string
  defaultOutput: boolean
  /** 能不能開啟選擇資料夾的視窗；用瀏覽器開啟時不行，改為輸入路徑。 */
  canChoose: boolean
  /** 啟動時要告訴使用者的事，例如上次選的資料夾不見了。 */
  notice: string
}

/** 和 model/gui/library.py 對應。讀不了的檔案只有檔名與 error。 */
export interface LibrarySong {
  file: string
  version: string
  error?: string
  title: string
  artist: string
  image: boolean
  charts: { file: string, name: string, notes: number, bpm: [number, number] }[]
}

export interface GenerateRequest {
  levels: { name: string, density: number }[]
  hold: number
  steps: number
  seed: number
}

const token = location.hash.slice(1)

async function call(path: string, options: RequestInit = {}): Promise<Response> {
  const response = await fetch(`/api/${path}`, { ...options, headers: { 'X-Token': token, 'X-Language': language } })
  if (!response.ok) {
    const { error } = await response.json().catch(() => ({ error: t.app.error(response.status) }))
    throw new Error(error)
  }
  return response
}

const post = (path: string, data: object = {}) => call(path, { method: 'POST', body: JSON.stringify(data) })

export const getState = async (since: number, signal: AbortSignal): Promise<AppState> =>
  (await call(`state?since=${since}`, { signal })).json()
export const upload = async (file: File): Promise<string> =>
  (await (await call(`songs?name=${encodeURIComponent(file.name)}`, { method: 'POST', body: file })).json()).id
export const update = (id: string, change: Partial<Pick<SongState, 'title' | 'artist' | 'redLines'>>) =>
  post(`songs/${id}/update`, change)
export const generate = (id: string, request: GenerateRequest) => post(`songs/${id}/generate`, request)
export const act = (id: string, action: 'detect' | 'cancel' | 'remove') => post(`songs/${id}/${action}`)
export const openFolder = (id?: string) => post('open-folder', id ? { id } : {})
export const getFile = async (id: string, kind: 'audio' | 'osz'): Promise<ArrayBuffer> =>
  (await call(`songs/${id}/${kind}`)).arrayBuffer()
export const getImage = async (id: string, level: number): Promise<Uint8Array<ArrayBuffer>> =>
  new Uint8Array(await (await call(`songs/${id}/image/${level}`)).arrayBuffer())

const blobUrl = async (path: string): Promise<string> => URL.createObjectURL(await (await call(path)).blob())
export const getCover = (id: string): Promise<string> => blobUrl(`songs/${id}/cover`)
/** 沒有給圖片時移除封面。 */
export const setCover = (id: string, image?: Blob) => call(`songs/${id}/cover`, { method: 'POST', body: image ?? '' })
export const setOutput = (change: { choose: true } | { path: string } | { reset: true }) => post('output', change)

export const getLibrary = async (): Promise<LibrarySong[]> => (await (await call('library')).json()).songs
export const getLibraryFile = async (file: string): Promise<ArrayBuffer> =>
  (await call(`library/osz?name=${encodeURIComponent(file)}`)).arrayBuffer()
export const getLibraryCover = (file: string): Promise<string> => blobUrl(`library/cover?name=${encodeURIComponent(file)}`)
export const importFile = (file: File) => call(`library?name=${encodeURIComponent(file.name)}`, { method: 'POST', body: file })

export const isBusy = (song: SongState): boolean =>
  ['wait-detect', 'detecting', 'wait-generate', 'generating'].includes(song.status)
