import type { TimingPoint } from '../chart'
import { t } from '../i18n'
import { h } from '../ui'
import { beatsBetween, bpmLabel, bpmOf } from './grid'

const BUCKET_MS = 2
const MIN_SPAN_MS = 1000
/** 拍線比這個還密就只畫小節線。 */
const MIN_LINE_GAP = 5

/** 每 2 ms 的最大音量。 */
export function peaksOf(buffer: AudioBuffer): Float32Array {
  const size = buffer.sampleRate * BUCKET_MS / 1000
  const peaks = new Float32Array(Math.ceil(buffer.length / size))
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const data = buffer.getChannelData(c)
    for (let i = 0; i < data.length; i++) {
      const bucket = Math.floor(i / size)
      const value = Math.abs(data[i])
      if (value > peaks[bucket]) peaks[bucket] = value
    }
  }
  return peaks
}

/** 波形、拍線與播放位置。上面是放大的部分，下面是整首歌。 */
export class Wave {
  readonly node: HTMLElement
  private readonly detail = h('canvas', { className: 'wave' })
  private readonly overview = h('canvas', { className: 'overview' })
  private readonly observer = new ResizeObserver(() => this.draw())
  private readonly abort = new AbortController()
  private peaks: Float32Array = new Float32Array(0)
  private lines: TimingPoint[] = []
  private duration = 1
  private playhead = 0
  private start = 0
  private span = 10000

  constructor(private readonly onSeek: (ms: number) => void) {
    this.detail.ariaLabel = t.player.wave
    this.overview.ariaLabel = t.player.overview
    this.node = h('div', { className: 'waves' }, this.detail, this.overview)
    this.observer.observe(this.detail)
    this.listen()
  }

  dispose(): void {
    this.observer.disconnect()
    this.abort.abort()
  }

  load(peaks: Float32Array, duration: number): void {
    Object.assign(this, { peaks, duration })
    this.view(this.start, this.span)
  }

  setLines(lines: TimingPoint[]): void {
    this.lines = lines
    this.draw()
  }

  /** 移動播放位置。超出畫面時翻頁。 */
  setPlayhead(ms: number): void {
    this.playhead = ms
    if (ms < this.start || ms > this.start + this.span) this.view(ms - this.span * 0.1, this.span)
    else this.draw()
  }

  zoom(factor: number, center = this.playhead): void {
    const span = Math.min(Math.max(MIN_SPAN_MS, this.duration), Math.max(MIN_SPAN_MS, this.span * factor))
    this.view(center - (center - this.start) * (span / this.span), span)
  }

  private view(start: number, span: number): void {
    this.span = span
    this.start = Math.max(0, Math.min(start, this.duration - span))
    this.draw()
  }

  private listen(): void {
    const { signal } = this.abort
    const { detail, overview } = this
    const at = (e: MouseEvent) => {
      const rect = detail.getBoundingClientRect()
      return this.start + ((e.clientX - rect.left) / rect.width) * this.span
    }
    let drag: { x: number, start: number, moved: boolean } | null = null
    detail.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return
      detail.setPointerCapture(e.pointerId)
      drag = { x: e.clientX, start: this.start, moved: false }
    }, { signal })
    detail.addEventListener('pointermove', (e) => {
      if (!drag) return
      if (Math.abs(e.clientX - drag.x) > 4) drag.moved = true
      if (drag.moved) this.view(drag.start - ((e.clientX - drag.x) / detail.clientWidth) * this.span, this.span)
    }, { signal })
    detail.addEventListener('pointerup', (e) => {
      if (drag && !drag.moved) this.seek(at(e))
      drag = null
    }, { signal })
    detail.addEventListener('pointercancel', () => { drag = null }, { signal })
    detail.addEventListener('wheel', (e) => {
      e.preventDefault()
      if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        this.view(this.start + ((e.deltaX || e.deltaY) / 1000) * this.span, this.span)
      } else this.zoom(Math.exp(e.deltaY * 0.0015), at(e))
    }, { signal, passive: false })

    const jump = (e: PointerEvent) => {
      const rect = overview.getBoundingClientRect()
      const ms = ((e.clientX - rect.left) / rect.width) * this.duration
      this.view(ms - this.span / 2, this.span)
      this.seek(ms)
    }
    overview.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return
      overview.setPointerCapture(e.pointerId)
      jump(e)
    }, { signal })
    overview.addEventListener('pointermove', (e) => { if (overview.hasPointerCapture(e.pointerId)) jump(e) }, { signal })
  }

  private seek(ms: number): void {
    this.onSeek(Math.max(0, Math.min(this.duration, ms)))
  }

  private draw(): void {
    this.paint(this.detail, this.start, this.span, (ctx, width, height, x) => {
      const shown = beatsBetween(this.lines, this.start, this.start + this.span)
      const bars = shown.filter((b) => b.bar)
      const fits = (count: number) => count === 0 || width / count >= MIN_LINE_GAP
      for (const beat of fits(shown.length) ? shown : fits(bars.length) ? bars : []) {
        ctx.fillStyle = beat.bar ? '#5fe0e0cc' : '#a9a1d066'
        ctx.fillRect(Math.round(x(beat.time)), beat.bar ? 0 : height * 0.2, beat.bar ? 2 : 1, beat.bar ? height : height * 0.6)
      }
      ctx.font = '600 12px system-ui, "Noto Sans TC", sans-serif'
      ctx.textBaseline = 'top'
      let free = -Infinity
      this.lines.forEach((line, i) => {
        const left = x(line.time)
        const label = `${bpmLabel(bpmOf(line))} BPM`
        if (left < -1 || left > width || (i === 0 && this.lines.length === 1)) return
        ctx.fillStyle = '#ff8cf9'
        ctx.fillRect(Math.round(left) - 1, 0, 3, height)
        // 分段太密時標籤會疊在一起，只寫放得下的
        if (left < free) return
        ctx.fillText(label, left + 6, 4)
        free = left + ctx.measureText(label).width + 12
      })
    })
    this.paint(this.overview, 0, this.duration, (ctx, _, height, x) => {
      ctx.fillStyle = '#ff8cf9'
      if (this.lines.length > 1) this.lines.forEach((line) => ctx.fillRect(x(line.time), 0, 1, height))
      ctx.fillStyle = '#5fe0e02e'
      ctx.fillRect(x(this.start), 0, Math.max(2, x(this.start + this.span) - x(this.start)), height)
    })
  }

  private paint(canvas: HTMLCanvasElement, start: number, span: number,
    marks: (ctx: CanvasRenderingContext2D, width: number, height: number, x: (ms: number) => number) => void): void {
    const ratio = window.devicePixelRatio || 1
    const width = canvas.clientWidth
    const height = canvas.clientHeight
    if (!width) return
    if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
      canvas.width = Math.round(width * ratio)
      canvas.height = Math.round(height * ratio)
    }
    const ctx = canvas.getContext('2d')!
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
    ctx.clearRect(0, 0, width, height)
    ctx.fillStyle = '#7564c4'
    for (let px = 0; px < width; px++) {
      const from = Math.floor((start + (px / width) * span) / BUCKET_MS)
      const to = Math.max(from + 1, Math.floor((start + ((px + 1) / width) * span) / BUCKET_MS))
      let peak = 0
      for (let i = from; i < to; i++) if (this.peaks[i] > peak) peak = this.peaks[i]
      const half = Math.max(0.5, peak * height * 0.46)
      ctx.fillRect(px, height / 2 - half, 1, half * 2)
    }
    const x = (ms: number) => ((ms - start) / span) * width
    marks(ctx, width, height, x)
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(Math.round(x(this.playhead)) - 1, 0, 2, height)
  }
}
