import { getEngine } from '../app'
import type { AudioEngine } from '../audio'
import { BEAT_MS, foldDelay, median, MIN_LATENCY_MS } from '../calibration'
import { t } from '../i18n'
import { saveSettings, settings } from '../settings'
import { button, h, home, show, signed } from '../ui'

const LEAD_BEATS = 4
const TAPS = 16
const TOTAL_BEATS = LEAD_BEATS + TAPS + 8
/** 點擊誤差的中位數超過這個值，代表沒跟上節拍，結果不可信。 */
const MAX_SPREAD_MS = 35

function metronome(ctx: AudioContext): AudioBuffer {
  const rate = ctx.sampleRate
  const buffer = ctx.createBuffer(1, Math.round((rate * TOTAL_BEATS * BEAT_MS) / 1000), rate)
  const data = buffer.getChannelData(0)
  for (let beat = 0; beat < TOTAL_BEATS; beat++) {
    const start = Math.round((beat * BEAT_MS * rate) / 1000)
    const pitch = beat % 4 === 0 ? 1500 : 1000
    for (let i = 0; i < rate * 0.05; i++) {
      const s = i / rate
      data[start + i] = 0.8 * Math.sin(2 * Math.PI * pitch * s) * Math.exp(-s * 80)
    }
  }
  return buffer
}

export function showCalibrate(): void {
  let running: AudioEngine | null = null
  let timer = 0
  let delays: number[] = []
  /** 這次按下已經當成節拍點擊處理，後面的 click 事件要略過。 */
  let tapped = false
  const status = h('p', { className: 'muted', textContent: t.calibrate.current(signed(settings.latencyMs)) })
  const pad = h('button', { type: 'button', className: 'pad pixel', textContent: t.calibrate.start })

  const stop = () => {
    running?.stop()
    running = null
    clearInterval(timer)
  }

  const end = (message: string) => {
    stop()
    pad.textContent = t.calibrate.again
    status.textContent = message
  }

  const finish = () => {
    const value = Math.round(median(delays))
    const reported = Math.round(getEngine().reportedLatency())
    const spread = Math.round(median(delays.map((d) => Math.abs(d - value))))
    if (spread > MAX_SPREAD_MS) return end(t.calibrate.unstable(spread))
    settings.latencyMs = value
    saveSettings()
    end(t.calibrate.saved(signed(value), reported))
  }

  pad.dataset.quiet = ''
  pad.onpointerdown = (e) => {
    tapped = running !== null
    if (!running) return
    const time = running.position(e.timeStamp)
    if (time < LEAD_BEATS * BEAT_MS + MIN_LATENCY_MS) return
    delays.push(foldDelay(time))
    pad.textContent = `${delays.length} / ${TAPS}`
    if (delays.length >= TAPS) finish()
  }

  // 觸控裝置上 pointerdown 不能啟動音訊，所以開始要用 click
  pad.onclick = async () => {
    if (tapped || running) return
    const engine = getEngine()
    await engine.unlock()
    if (!pad.isConnected || running) return
    delays = []
    engine.setVolume(1, 0)
    engine.play(metronome(engine.ctx), 0)
    running = engine
    pad.textContent = t.calibrate.listen
    status.textContent = t.calibrate.guide(LEAD_BEATS, TAPS)
    timer = window.setInterval(() => {
      engine.sync()
      if (engine.position(performance.now()) > (TOTAL_BEATS - 1) * BEAT_MS) end(t.calibrate.tooFew)
    }, 50)
  }

  show(h('main', { className: 'screen' },
    h('header', {}, h('h1', { textContent: t.calibration }), button(t.done, 'ghost', home.show)),
    h('p', { textContent: t.calibrate.note }),
    status, pad), stop)
}
