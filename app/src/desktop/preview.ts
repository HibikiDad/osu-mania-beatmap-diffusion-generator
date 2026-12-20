import { Autoplay } from '../autoplay'
import { barTimes, LANES, parseOsu, shift, type Chart } from '../chart'
import { t } from '../i18n'
import { Judge } from '../judge'
import { readOsz } from '../osz'
import { Renderer } from '../render'
import { approachMs, settings } from '../settings'
import { button, h } from '../ui'
import { getFile, openFolder, type SongState } from './api'
import { DiffusionView } from './diffusion'
import type { Player, SoundSource } from './player'

/** 從頭或跳段後重新開始的一次演奏。 */
interface Run { judge: Judge, robot: Autoplay, renderer: Renderer, observer: ResizeObserver }

/** 生成完成後的自動演奏畫面，位置跟著播放列。 */
export class Preview {
  readonly node: HTMLElement
  private readonly stage = h('canvas', { className: 'stage pixel' })
  private readonly levels = h('div', { className: 'levels', role: 'group', ariaLabel: t.preview.levels })
  private readonly outdated = h('p', {
    className: 'notice pixel', textContent: t.preview.stale,
  })
  private readonly again: HTMLButtonElement
  private readonly file = h('span', { className: 'file' })
  private readonly seed = h('span', { className: 'muted' })
  private readonly whole = new DiffusionView()
  private charts: { chart: Chart, bars: number[] }[] = []
  private level = 0
  private run: Run | null = null
  /** 目前讀進來的是哪一次的生成結果；null 代表要重新讀。 */
  private loaded: object | null = null
  private song!: SongState

  constructor(private readonly player: Player, private readonly fail: (error: unknown) => void,
    regenerate: (another: boolean) => void) {
    this.again = button(t.preview.again, 'secondary', () => regenerate(false))
    this.again.title = t.preview.againHint
    const another = button(t.preview.another, 'secondary', () => regenerate(true))
    another.title = t.preview.anotherHint
    this.stage.title = t.preview.toggle
    this.stage.onclick = () => player.toggle()
    this.node = h('section', { className: 'panel pixel', hidden: true },
      h('div', { className: 'preview' },
        this.stage,
        h('div', { className: 'side' },
          h('h2', { className: 'heading glitch', textContent: t.preview.title }),
          this.outdated,
          this.levels,
          this.whole.canvas,
          h('p', { className: 'muted', textContent: t.preview.whole }),
          h('div', { className: 'tools' }, this.again, another,
            button(t.preview.showInFolder, 'secondary', () => void openFolder(this.song.id).catch(fail))),
          h('p', { className: 'muted' }, this.file, this.seed))))
  }

  dispose(): void {
    this.whole.dispose()
    this.clear()
    this.loaded = {}
  }

  /** shown 是 false 時（還沒生成或正在生成）隱藏，下次顯示會重新讀取譜面。 */
  sync(song: SongState, shown: boolean): void {
    this.song = song
    this.node.hidden = !shown
    if (!shown || !song.result) {
      this.loaded = null
      this.clear()
      return
    }
    this.outdated.hidden = !song.stale
    this.again.className = song.stale ? 'primary' : 'secondary'
    this.file.textContent = song.output
    this.seed.textContent = `　${t.preview.seed(song.result.seed)}`
    if (!this.loaded) void this.load()
    else if (this.run) this.whole.show(song, this.level)
  }

  sounds(): SoundSource {
    const notes = this.run?.judge.notes ?? []
    return {
      volume: settings.sfxVolume,
      between: (from, to) => notes.filter((n) => n.time >= from && n.time < to).map(({ time }) => ({ time })),
    }
  }

  /** 播放位置改變時呼叫。 */
  move(jumped: boolean): void {
    if (!this.run) return
    if (jumped) {
      this.restart()
      return
    }
    const { robot, renderer } = this.run
    const now = performance.now()
    robot.advance(this.time, now).forEach((event) => renderer.effect(event, now))
    this.draw(now)
  }

  /** 播放列的位置是喇叭正在播放的音樂位置，延遲校正只影響畫面。 */
  private get time(): number {
    return this.player.head - settings.latencyMs
  }

  private stop(): void {
    this.run?.renderer.dispose()
    this.run?.observer.disconnect()
    this.run = null
  }

  private clear(): void {
    this.stop()
    this.charts = []
  }

  private async load(): Promise<void> {
    const token = this.loaded = {}
    this.clear()
    try {
      const { songs: [item] } = await readOsz(await getFile(this.song.id, 'osz'))
      const charts = await Promise.all(this.song.result!.levels.map(async (_, i) => {
        const file = item?.files[`level${i + 1}.osu`]
        if (!file) throw new Error(t.chartMissing)
        const chart = shift(parseOsu(await file.text()), item.song.offset)
        return { chart, bars: barTimes(chart.timing, Math.max(0, ...chart.notes.map((n) => n.end ?? n.time))) }
      }))
      if (this.loaded !== token) return
      this.charts = charts
      this.choose(Math.min(this.level, charts.length - 1))
    } catch (error) {
      if (this.loaded === token) this.fail(error)
    }
  }

  private choose(level: number): void {
    this.level = level
    this.levels.replaceChildren(...this.song.result!.levels.map(({ name, notes }, i) => {
      const tab = button(name, '', () => this.choose(i))
      tab.append(h('small', { textContent: ` ${t.notes(notes)}` }))
      tab.ariaPressed = String(i === level)
      return tab
    }))
    this.whole.show(this.song, level)
    this.restart()
  }

  /** 判定與畫面都只能往前走，所以跳段時重新開始，再快轉到目前的位置。 */
  private restart(): void {
    const current = this.charts[this.level]
    if (!current) return
    this.stop()
    const judge = new Judge(current.chart.notes, settings.perfectMs, settings.tailMs)
    const robot = new Autoplay(judge)
    const renderer = new Renderer(this.stage, {
      perspective: settings.perspective, lineHeight: settings.lineHeight, approach: approachMs(settings.speed),
    })
    // Renderer 調整大小後畫面會變空白，沒有在播放時要補畫。要在它之後建立，通知的順序才會在後面
    const observer = new ResizeObserver(() => this.draw(performance.now()))
    this.run = { judge, robot, renderer, observer }
    robot.advance(this.time, -Infinity)
    observer.observe(this.stage)
  }

  private draw(now: number): void {
    const { judge, robot, renderer } = this.run!
    const { combo, score } = judge.summary()
    renderer.draw({
      time: this.time, now, notes: judge.notes, bars: this.charts[this.level].bars, combo, score, debug: null,
      down: Array.from({ length: LANES }, (_, lane) => robot.down(lane, now)),
    })
  }
}
