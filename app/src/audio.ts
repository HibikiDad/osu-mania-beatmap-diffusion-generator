import { OutputClock } from './clock'
import { t as messages } from './i18n'

const START_DELAY_S = 0.1
/**
 * 播放位置的基準修正。使用者的 Android 手機實測，實際聽到的位置比瀏覽器回報的快 135 ms。
 * 設定裡的延遲是以此為 0 再微調。
 */
const BASE_CORRECTION_MS = 135

/** 電腦回報的延遲是準的，由電腦版的入口檔改成 0。 */
export const correction = { base: BASE_CORRECTION_MS }

/** 播放音樂與打擊音效，並提供目前聽到的歌曲位置（毫秒）。 */
export class AudioEngine {
  readonly ctx = new AudioContext({ latencyHint: 'interactive' })
  /** 系統中斷音訊時呼叫，例如來電。 */
  onInterrupt: (() => void) | null = null

  private readonly clock = new OutputClock(this.ctx)
  private readonly music = this.ctx.createGain()
  private readonly sfx = this.ctx.createGain()
  private readonly hitBuffer = this.makeHit()
  private readonly scheduled = new Set<AudioBufferSourceNode>()
  private source: AudioBufferSourceNode | null = null
  /** 歌曲第 0 毫秒對應的 AudioContext 時間（秒）。 */
  private zero = 0
  /** 停止時的固定位置；播放中則是位置的下限。 */
  private from = 0

  constructor() {
    this.music.connect(this.ctx.destination)
    this.sfx.connect(this.ctx.destination)
    this.ctx.addEventListener('statechange', () => {
      if (this.source && this.ctx.state !== 'running') this.onInterrupt?.()
    })
  }

  /** 瀏覽器規定必須在點擊事件裡呼叫。 */
  unlock(): Promise<void> {
    return this.ctx.resume()
  }

  setVolume(music: number, sfx: number): void {
    this.music.gain.value = music
    this.sfx.gain.value = sfx
  }

  async decode(data: ArrayBuffer): Promise<AudioBuffer> {
    try {
      return await this.ctx.decodeAudioData(data)
    } catch {
      throw new Error(messages.file.unsupportedAudio)
    }
  }

  /** 從 from 毫秒開始播放。負值代表音樂開始前先空一段。 */
  play(buffer: AudioBuffer, from: number): void {
    this.stop()
    this.clock.reset()
    const begin = this.ctx.currentTime + START_DELAY_S
    this.zero = begin - from / 1000
    this.from = from
    const source = this.ctx.createBufferSource()
    source.buffer = buffer
    source.connect(this.music)
    source.start(Math.max(begin, this.zero), Math.max(0, from / 1000))
    this.source = source
  }

  /** 停止播放，位置停在目前聽到的地方。 */
  stop(): void {
    if (!this.source) return
    this.from = this.position(performance.now())
    this.source.stop()
    this.source.disconnect()
    this.source = null
    for (const node of this.scheduled) node.stop()
    this.scheduled.clear()
  }

  /** 播放中每幀呼叫一次。 */
  sync(): void {
    if (this.source) this.clock.sync()
  }

  /** performance 時間軸上某一刻聽到的歌曲位置。 */
  position(perfTime: number): number {
    if (!this.source) return this.from
    return Math.max(this.from, this.clock.contextTimeAt(perfTime) + correction.base - this.zero * 1000)
  }

  /** 裝置回報的輸出延遲（毫秒），已從播放位置扣除，不含基準修正。有些手機回報的值不準，要靠校正補回來。 */
  reportedLatency(): number {
    return this.ctx.currentTime * 1000 - this.clock.contextTimeAt(performance.now())
  }

  /** 立刻播放打擊音效。 */
  hit(): void {
    this.startHit(0)
  }

  /** 讓打擊音效剛好落在歌曲的某個位置，自動演奏與節拍聲使用。rate 越大音調越高。 */
  scheduleHit(songTime: number, rate = 1): void {
    const node = this.startHit(this.zero + songTime / 1000, rate)
    this.scheduled.add(node)
    node.onended = () => this.scheduled.delete(node)
  }

  /** 介面的短促電子音，依序發出各個音高（Hz），每個音 step 秒。不影響播放與計時；還不能發聲時直接略過，以免解鎖後一次全部響起。 */
  blip(volume: number, notes: number[], step: number, length: number): void {
    if (volume === 0 || this.ctx.state !== 'running') return
    const now = this.ctx.currentTime
    const tone = this.ctx.createOscillator()
    const gain = this.ctx.createGain()
    tone.type = 'square'
    notes.forEach((note, i) => tone.frequency.setValueAtTime(note, now + i * step))
    gain.gain.setValueAtTime(volume * 0.22, now)
    gain.gain.exponentialRampToValueAtTime(0.0001, now + length)
    tone.connect(gain).connect(this.ctx.destination)
    tone.start(now)
    tone.stop(now + length)
  }

  private startHit(when: number, rate = 1): AudioBufferSourceNode {
    const node = this.ctx.createBufferSource()
    node.buffer = this.hitBuffer
    node.playbackRate.value = rate
    node.connect(this.sfx)
    node.start(when)
    return node
  }

  private makeHit(): AudioBuffer {
    const rate = this.ctx.sampleRate
    const buffer = this.ctx.createBuffer(1, Math.round(rate * 0.06), rate)
    const data = buffer.getChannelData(0)
    for (let i = 0; i < data.length; i++) {
      const t = i / rate
      const tone = Math.sin(2 * Math.PI * 1900 * t) * Math.exp(-t * 110)
      const noise = (Math.random() * 2 - 1) * Math.exp(-t * 320)
      data[i] = 0.55 * tone + 0.45 * noise
    }
    return buffer
  }
}
