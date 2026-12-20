import { getEngine } from '../app'
import { SOUND_AHEAD_MS } from '../autoplay'
import { t as messages } from '../i18n'
import { settings } from '../settings'
import { button, h } from '../ui'
import { getFile } from './api'
import { clock } from './grid'
import { peaksOf } from './wave'

/** 解碼後的音樂很佔記憶體，只留最近一首。 */
let cached: { id: string, buffer: AudioBuffer, peaks: Float32Array } | null = null

export interface Sound { time: number, pitch?: number }

/** 播放時要加上的聲音（節拍聲或打擊音效）。 */
export interface SoundSource {
  volume: number
  /** from（含）到 to（不含）之間的聲音。 */
  between(from: number, to: number): Sound[]
}

/** 生成頁唯一的播放按鈕與時間軸，波形和譜面預覽都跟著它。 */
export class Player {
  readonly node: HTMLElement
  /** 目前聽到的位置（毫秒）。 */
  head = 0
  playing = false
  /** 位置改變時呼叫。jumped 代表是跳過去的，不是播放過去的。 */
  onMove: (jumped: boolean) => void = () => {}
  sounds: () => SoundSource | null = () => null

  private music: AudioBuffer | null = null
  private frame = 0
  private nextSound = 0
  private disposed = false
  private readonly playButton = button('▶', 'primary play', () => this.toggle())
  private readonly bar = h('input', { type: 'range', min: '0', step: '1', ariaLabel: messages.player.position })
  private readonly text = h('span', { className: 'time' })

  constructor(private readonly id: string, private duration: number) {
    this.playButton.disabled = this.bar.disabled = true
    this.playButton.ariaLabel = messages.player.play
    this.bar.oninput = () => this.seek(Number(this.bar.value))
    this.node = h('div', { className: 'transport' }, this.playButton, this.bar, this.text)
    this.showPosition()
  }

  /** 讀取音樂，回傳波形。 */
  async load(duration: number): Promise<Float32Array> {
    this.duration = duration
    if (cached?.id !== this.id) {
      const buffer = await getEngine().decode(await getFile(this.id, 'audio'))
      cached = { id: this.id, buffer, peaks: peaksOf(buffer) }
    }
    const { buffer, peaks } = cached
    if (!this.disposed) {
      this.music = buffer
      this.bar.max = String(Math.floor(duration))
      this.playButton.disabled = this.bar.disabled = false
      this.showPosition()
    }
    return peaks
  }

  dispose(): void {
    this.pause()
    this.disposed = true
  }

  toggle(): void {
    if (this.playing) this.pause()
    else this.play()
  }

  play(): void {
    if (!this.music || this.playing || this.disposed) return
    const engine = getEngine()
    void engine.unlock()
    if (this.head >= this.duration - 100) this.seek(0)
    this.playing = true
    this.setVolume()
    engine.onInterrupt = () => this.pause()
    engine.play(this.music, this.head)
    this.nextSound = this.head
    this.playButton.textContent = 'Ⅱ'
    this.playButton.ariaLabel = messages.player.pause
    this.frame = requestAnimationFrame((now) => this.tick(now))
  }

  pause(): void {
    if (!this.playing) return
    this.playing = false
    cancelAnimationFrame(this.frame)
    const engine = getEngine()
    engine.onInterrupt = null
    engine.stop()
    this.playButton.textContent = '▶'
    this.playButton.ariaLabel = messages.player.play
  }

  seek(ms: number): void {
    const { playing } = this
    this.pause()
    this.head = Math.max(0, Math.min(this.duration, ms))
    this.showPosition()
    this.onMove(true)
    if (playing) this.play()
  }

  private setVolume(): void {
    getEngine().setVolume(settings.musicVolume, this.sounds()?.volume ?? 0)
  }

  private tick(now: number): void {
    this.frame = requestAnimationFrame((t) => this.tick(t))
    const engine = getEngine()
    engine.sync()
    this.head = Math.max(0, Math.min(this.duration, engine.position(now)))
    const until = this.head + SOUND_AHEAD_MS
    if (until > this.nextSound) {
      this.setVolume()
      for (const { time, pitch } of this.sounds()?.between(this.nextSound, until) ?? []) engine.scheduleHit(time, pitch)
      this.nextSound = until
    }
    this.showPosition()
    this.onMove(false)
    if (this.head >= this.duration - 1) this.pause()
  }

  private showPosition(): void {
    this.bar.value = String(this.head)
    this.text.textContent = `${clock(this.head)} / ${clock(this.duration)}`
  }
}
