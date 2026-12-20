import { LANES } from './chart'
import { t as messages } from './i18n'
import type { Grade, HitEvent, JudgedNote } from './judge'
import { LANE_COLORS, PIXEL_FONT } from './theme/palette'

/** 立體模式下，音符剛出現時的大小（判定線上為 1）。 */
const FAR_SCALE = 0.26
/** 音符出現的高度，以畫面高度的比例表示。 */
const FAR_Y = 0.04
const GRADE: Record<Grade, { text: string; color: string }> = {
  perfect: { text: 'PERFECT', color: '#ffd9fd' },
  great: { text: 'GREAT', color: '#5fe0e0' },
  good: { text: 'GOOD', color: '#b69bff' },
  miss: { text: 'MISS', color: '#f2563f' },
}

export interface View {
  perspective: boolean
  lineHeight: number
  approach: number
}

export interface Frame {
  time: number
  now: number
  notes: JudgedNote[]
  bars: number[]
  down: boolean[]
  combo: number
  score: number
  debug: string[] | null
}

export class Renderer {
  private readonly ctx: CanvasRenderingContext2D
  private readonly observer: ResizeObserver
  private readonly flashes: number[] = new Array(LANES).fill(-Infinity)
  private width = 0
  private height = 0
  private last: { event: HitEvent; at: number } | null = null
  private firstNote = 0
  private firstBar = 0
  private background!: CanvasGradient
  private glows: CanvasGradient[] = []

  constructor(private readonly canvas: HTMLCanvasElement, private readonly view: View) {
    this.ctx = canvas.getContext('2d', { alpha: false })!
    this.observer = new ResizeObserver(() => this.resize())
    this.observer.observe(canvas)
    this.resize()
  }

  dispose(): void {
    this.observer.disconnect()
  }

  effect(event: HitEvent, now: number): void {
    if (event.grade !== 'miss') this.flashes[event.lane] = now
    // 長按成功的尾端只顯示光效，文字留給開頭判定
    if (event.part === 'head' || event.grade === 'miss') this.last = { event, at: now }
  }

  draw(f: Frame): void {
    this.ctx.fillStyle = this.background
    this.ctx.fillRect(0, 0, this.width, this.height)
    this.drawLanes(f)
    this.drawBars(f)
    this.drawNotes(f)
    this.drawFlashes(f.now)
    this.drawText(f)
  }

  private get lineY(): number {
    return this.height * (1 - this.view.lineHeight)
  }

  /** p 是離判定線的進度：1 在最遠處，0 在判定線上，負值已經通過。 */
  private project(p: number): { y: number; s: number } {
    const lineY = this.lineY
    const farY = this.height * FAR_Y
    if (!this.view.perspective) return { y: lineY - (lineY - farY) * p, s: 1 }
    const vanish = (farY - lineY * FAR_SCALE) / (1 - FAR_SCALE)
    // 通過判定線後繼續放大，但限制在剛好超出畫面的大小，避免除以零
    const maxS = (this.height * 1.1 - vanish) / (lineY - vanish)
    const depth = 1 + (1 / FAR_SCALE - 1) * p
    const s = depth <= 1 / maxS ? maxS : 1 / depth
    return { y: vanish + (lineY - vanish) * s, s }
  }

  /** 軌道邊界的 x 座標；edge 可以是小數。 */
  private x(edge: number, s: number): number {
    return this.width / 2 + (edge / LANES - 0.5) * this.width * 0.96 * s
  }

  /** 建立一段軌道形狀的路徑。 */
  private quad(left: number, right: number, pNear: number, pFar: number): void {
    const near = this.project(pNear)
    const far = this.project(pFar)
    const { ctx } = this
    ctx.beginPath()
    ctx.moveTo(this.x(left, near.s), near.y)
    ctx.lineTo(this.x(right, near.s), near.y)
    ctx.lineTo(this.x(right, far.s), far.y)
    ctx.lineTo(this.x(left, far.s), far.y)
    ctx.closePath()
  }

  private drawLanes(f: Frame): void {
    const { ctx } = this
    this.quad(0, LANES, -1, 1)
    ctx.fillStyle = 'rgba(7,5,16,0.78)'
    ctx.fill()
    for (let lane = 0; lane < LANES; lane++) {
      if (!f.down[lane]) continue
      this.quad(lane, lane + 1, -1, 1)
      ctx.fillStyle = this.glows[lane]
      ctx.fill()
    }
    const near = this.project(-1)
    const far = this.project(1)
    ctx.lineWidth = 1
    ctx.strokeStyle = 'rgba(150,120,255,0.34)'
    ctx.beginPath()
    for (let edge = 0; edge <= LANES; edge++) {
      ctx.moveTo(this.x(edge, near.s), near.y)
      ctx.lineTo(this.x(edge, far.s), far.y)
    }
    ctx.stroke()
    const left = this.x(0, 1)
    ctx.fillStyle = 'rgba(246,70,240,0.35)'
    ctx.fillRect(left, this.lineY - 6, this.x(LANES, 1) - left, 12)
    ctx.fillStyle = '#fdf3ff'
    ctx.fillRect(left, this.lineY - 2, this.x(LANES, 1) - left, 4)
  }

  private drawBars(f: Frame): void {
    const { ctx } = this
    while (this.firstBar < f.bars.length && f.bars[this.firstBar] < f.time) this.firstBar++
    ctx.strokeStyle = 'rgba(95,224,224,0.3)'
    ctx.lineWidth = 1
    ctx.beginPath()
    for (let i = this.firstBar; i < f.bars.length; i++) {
      const p = (f.bars[i] - f.time) / this.view.approach
      if (p > 1) break
      const { y, s } = this.project(p)
      ctx.moveTo(this.x(0, s), y)
      ctx.lineTo(this.x(LANES, s), y)
    }
    ctx.stroke()
  }

  private drawNotes(f: Frame): void {
    const { ctx } = this
    const { approach } = this.view
    const gone = (n: JudgedNote) => n.state === 'done' || (n.end ?? n.time) < f.time - approach
    while (this.firstNote < f.notes.length && gone(f.notes[this.firstNote])) this.firstNote++
    let stop = this.firstNote
    while (stop < f.notes.length && f.notes[stop].time <= f.time + approach) stop++

    // 由遠到近畫，近的蓋住遠的
    for (let i = stop - 1; i >= this.firstNote; i--) {
      const note = f.notes[i]
      if (note.state === 'done') continue
      const holding = note.state === 'holding'
      const head = holding ? 0 : (note.time - f.time) / approach
      const dim = note.state === 'missed' ? 0.3 : 1

      if (note.end !== undefined) {
        const tail = Math.min(1, (note.end - f.time) / approach)
        if (tail > head) {
          this.quad(note.lane + 0.14, note.lane + 0.86, head, tail)
          ctx.globalAlpha = dim * (holding ? 0.7 : 0.45)
          ctx.fillStyle = LANE_COLORS[note.lane]
          ctx.fill()
        }
      }
      ctx.globalAlpha = dim
      // 同時要按的音符用白線連起來
      const next = f.notes[i + 1]
      if (next && next.time === note.time && next.state === 'waiting' && note.state === 'waiting') {
        const { y, s } = this.project(head)
        const left = this.x(note.lane + 0.5, s)
        ctx.fillStyle = 'rgba(255,255,255,0.55)'
        ctx.fillRect(left, y - 1.5 * s, this.x(next.lane + 0.5, s) - left, 3 * s)
      }
      this.drawHead(note.lane, head)
    }
    ctx.globalAlpha = 1
  }

  private drawHead(lane: number, p: number): void {
    const { ctx } = this
    const { y, s } = this.project(p)
    if (y > this.height * 1.08) return
    const left = this.x(lane + 0.06, s)
    const right = this.x(lane + 0.94, s)
    const thick = Math.max(4, this.width * 0.062 * s)
    ctx.beginPath()
    ctx.roundRect(left, y - thick / 2, right - left, thick, thick / 6)
    ctx.fillStyle = LANE_COLORS[lane]
    ctx.fill()
    const inset = thick * 0.3
    ctx.beginPath()
    ctx.rect(left + inset, y - thick * 0.2, right - left - inset * 2, thick * 0.4)
    ctx.fillStyle = 'rgba(255,255,255,0.85)'
    ctx.fill()
  }

  private drawFlashes(now: number): void {
    const { ctx } = this
    this.flashes.forEach((at, lane) => {
      const t = (now - at) / 220
      if (t >= 1) return
      const size = this.width * 0.12 * (0.7 + Math.max(0, t) * 0.7)
      ctx.globalAlpha = Math.min(1, 1 - t) * 0.9
      ctx.strokeStyle = LANE_COLORS[lane]
      ctx.lineWidth = 5 * Math.min(1, 1 - t) + 1
      ctx.beginPath()
      ctx.ellipse(this.x(lane + 0.5, 1), this.lineY, size, size * (this.view.perspective ? 0.45 : 0.7), 0, 0, Math.PI * 2)
      ctx.stroke()
    })
    ctx.globalAlpha = 1
  }

  private drawText(f: Frame): void {
    const { ctx, width: w, height: h } = this
    const text = (value: string, x: number, y: number, size: number, color: string) => {
      ctx.font = `400 ${w * size}px ${PIXEL_FONT}`
      ctx.fillStyle = color
      ctx.fillText(value, x, y)
    }
    ctx.textBaseline = 'middle'
    ctx.textAlign = 'center'
    if (f.combo >= 3) {
      text(String(f.combo), w / 2, h * 0.36, 0.15, 'rgba(255,255,255,0.85)')
      text('COMBO', w / 2, h * 0.36 + w * 0.1, 0.035, 'rgba(255,255,255,0.8)')
    }
    if (this.last && f.now - this.last.at < 500) {
      const { event, at } = this.last
      const t = Math.max(0, (f.now - at) / 500)
      const y = this.lineY - h * 0.14
      ctx.globalAlpha = 1 - t * t
      text(GRADE[event.grade].text, w / 2, y, 0.075 * (1 + 0.25 * Math.max(0, 1 - t * 6)), GRADE[event.grade].color)
      if (event.delta !== null && event.grade !== 'perfect') {
        const early = event.delta < 0
        text(early ? messages.game.early : messages.game.late, w / 2, y + w * 0.065, 0.038, early ? '#5fe0e0' : '#ff9a7a')
      }
      ctx.globalAlpha = 1
    }
    ctx.textAlign = 'left'
    text(String(f.score).padStart(7, '0'), w * 0.04, w * 0.08, 0.055, '#ffffff')
    f.debug?.forEach((line, i) => text(line, w * 0.04, w * (0.145 + i * 0.045), 0.032, 'rgba(255,255,255,0.7)'))
  }

  private resize(): void {
    const { canvas, ctx } = this
    // 高解析度手機以兩倍像素為上限，維持更新率
    const ratio = Math.min(2, window.devicePixelRatio || 1)
    this.width = canvas.clientWidth
    this.height = canvas.clientHeight
    canvas.width = Math.round(this.width * ratio)
    canvas.height = Math.round(this.height * ratio)
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
    this.background = ctx.createLinearGradient(0, 0, 0, this.height)
    this.background.addColorStop(0, '#241455')
    this.background.addColorStop(0.55, '#120d2c')
    this.background.addColorStop(1, '#07060d')
    this.glows = LANE_COLORS.map((color) => {
      const glow = ctx.createLinearGradient(0, this.height * 0.35, 0, this.lineY)
      glow.addColorStop(0, `${color}00`)
      glow.addColorStop(1, `${color}66`)
      return glow
    })
  }
}
