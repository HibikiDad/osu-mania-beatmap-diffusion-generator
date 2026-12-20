import { t } from '../i18n'
import { h } from '../ui'
import { getState, type AppState } from './api'

/** 伺服器的狀態。切換畫面不影響更新，所以離開生成頁後工作與進度都會繼續。 */
export const store: { state: AppState, lost: string } = {
  state: {
    version: -1, device: null, deviceName: null, deviceNote: '', defaultSteps: null, error: '', songs: [],
    output: '', defaultOutput: true, canChoose: false, notice: '',
  },
  /** 和程式斷線時的訊息。 */
  lost: '',
}

const listeners = new Set<() => void>()

/** 狀態更新時呼叫，回傳取消的函式。 */
export function onChange(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const refresh = (): void => [...listeners].forEach((listener) => listener())

export const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error)

const message = h('p', { className: 'toast pixel', role: 'alert', hidden: true })
document.body.append(message)
let timer = 0

/** 在畫面下方顯示錯誤，任何畫面都看得到。 */
export function fail(error: unknown): void {
  console.warn(error)
  message.textContent = messageOf(error)
  message.hidden = false
  clearTimeout(timer)
  timer = window.setTimeout(() => { message.hidden = true }, 8000)
}

let request = new AbortController()

/** 立刻重新取得狀態。切換語言後使用，因為訊息是由伺服器翻譯的。 */
export function reload(): void {
  store.state.version = -1
  request.abort()
}

export async function poll(): Promise<void> {
  for (;;) {
    request = new AbortController()
    try {
      store.state = await getState(store.state.version, request.signal)
      store.lost = ''
    } catch (error) {
      if (request.signal.aborted) continue
      store.lost = error instanceof TypeError ? t.app.lost : messageOf(error)
      await new Promise((resolve) => setTimeout(resolve, 2000))
    }
    refresh()
  }
}

/** 裝置或錯誤的一行說明。 */
export function deviceText(): { text: string, bad: boolean } {
  const { state: { device, deviceName, deviceNote, error }, lost } = store
  if (lost || error) return { text: lost || error, bad: true }
  return {
    text: device === null ? t.app.starting
      : device === 'cpu' ? deviceNote || t.app.cpu : t.app.device(deviceName ?? device),
    bad: false,
  }
}

/** 目前畫面如何處理拖曳進來的檔案。 */
export const drop: { accept: ((files: File[]) => void) | null } = { accept: null }
