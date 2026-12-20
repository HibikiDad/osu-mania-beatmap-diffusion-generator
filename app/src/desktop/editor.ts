import { getEngine } from '../app'
import { tempoText, type TimingPoint } from '../chart'
import { t } from '../i18n'
import { settings } from '../settings'
import { button, h } from '../ui'
import { act, isBusy, update, type SongState } from './api'
import { fold } from './fold'
import {
  addLine, beatsBetween, bpmLabel, bpmOf, changeLine, clock, fromTaps, MIN_TAPS, scaleTempo, segmentAt, setBar,
  shiftLines, toFixed,
} from './grid'
import type { Player, SoundSource } from './player'
import { Wave } from './wave'

const SAVE_DELAY_MS = 250
/** 小節第一拍的節拍聲比較高。 */
const BAR_PITCH = 1.5
const BEAT_PITCH = 0.9

interface Row { node: HTMLElement, time: HTMLInputElement, bpm: HTMLInputElement, meter: HTMLInputElement, remove: HTMLButtonElement }

const numberInput = (label: string, step: string, onchange: (value: number) => void): HTMLInputElement => {
  const input = h('input', { type: 'number', step, ariaLabel: label })
  input.onchange = () => onchange(input.value === '' ? NaN : Number(input.value))
  return input
}

/** 「節拍校正」：檢查與修改節拍。播放與位置由播放列控制。 */
export class BeatEditor {
  readonly node: HTMLDetailsElement
  private lines: TimingPoint[] = []
  private dirty = false
  private saving: Promise<void> | null = null
  private saveTimer = 0
  private taps: number[] | null = null
  private locked = false
  private shown: TimingPoint[] | null = null

  private readonly wave = new Wave((ms) => this.player.seek(ms))
  private readonly position = h('span', { className: 'time' })
  private readonly clicks = h('input', { type: 'checkbox', checked: true })
  private readonly summary = h('span', { className: 'muted' })
  private readonly table = h('div', { className: 'segments' })
  private readonly rows: Row[] = []
  private readonly fixedButton = button(t.editor.toFixed, 'small', () => this.edit(toFixed(this.lines, this.song.duration)))
  private readonly needLines: HTMLButtonElement[]
  private readonly tapButton = button(t.editor.tap, 'small', () => this.startTaps())
  private readonly tapText = h('span')
  private readonly tapApply = button(t.editor.apply, 'small strong', () => this.applyTaps())
  private readonly tapPanel: HTMLElement
  private readonly controls: HTMLFieldSetElement

  constructor(private song: SongState, private readonly player: Player, private readonly fail: (error: unknown) => void) {
    const small = (text: string, change: () => TimingPoint[]) => button(text, 'small', () => this.edit(change()))
    const shift = (text: string, ms: () => number) => small(text, () => shiftLines(this.lines, ms()))
    const beat = () => this.lines[segmentAt(this.lines, this.player.head)].beatLength
    const slower = small(t.editor.slower, () => scaleTempo(this.lines, 0.5))
    const faster = small(t.editor.faster, () => scaleTempo(this.lines, 2))
    const shifts = [
      shift(t.editor.beatBack, () => -beat()), shift('−10', () => -10), shift('−1', () => -1),
      shift('＋1', () => 1), shift('＋10', () => 10), shift(t.editor.beatForward, () => beat()),
    ]
    const bar = small(t.editor.setBar, () => setBar(this.lines, this.player.head))
    const add = small(t.editor.addSegment, () => this.lines.length > 0
      ? addLine(this.lines, this.player.head) : [{ time: this.player.head, beatLength: 500, meter: 4 }])
    this.needLines = [slower, faster, ...shifts, bar]

    const pad = button(t.editor.tapPad, 'small strong', () => {})
    pad.dataset.quiet = ''
    // 按下的瞬間就要記錄，等到 click 會晚
    pad.onpointerdown = (e) => this.tap(e.timeStamp)
    this.tapPanel = h('div', { className: 'tap', hidden: true }, pad, this.tapText, this.tapApply,
      button(t.cancel, 'small', () => this.endTaps()))

    this.controls = h('fieldset', {},
      h('div', { className: 'tools' }, slower, faster, this.fixedButton, bar, add),
      h('div', { className: 'tools' }, h('span', { className: 'muted', textContent: t.editor.shift }), ...shifts),
      h('div', { className: 'tools' }, this.tapButton, button(t.editor.redetect, 'small', () => void this.redetect())))
    this.node = fold(t.editor.title, this.summary,
      h('p', { className: 'muted', textContent: t.editor.intro }),
      h('div', { className: 'tools' },
        h('label', { className: 'check' }, this.clicks, t.editor.clicks), this.position,
        h('span', { className: 'spacer' }),
        h('span', { className: 'muted', textContent: t.editor.zoom }),
        button('－', 'small', () => this.wave.zoom(1.6)), button('＋', 'small', () => this.wave.zoom(1 / 1.6))),
      this.wave.node,
      this.tapPanel,
      h('div', { className: 'beat-edit' }, this.table, this.controls))
    // 收合後看不到打拍子的按鈕
    this.node.ontoggle = () => { if (!this.node.open) this.endTaps() }
    this.lines = song.redLines
    this.sync(song)
  }

  loadWave(peaks: Float32Array, duration: number): void {
    this.wave.load(peaks, duration)
  }

  /** 播放位置改變時呼叫。 */
  move(): void {
    this.wave.setPlayhead(this.player.head)
    this.showPosition()
  }

  /** 節拍聲。打拍子時要聽音樂本身，所以不播。 */
  sounds(): SoundSource | null {
    if (!this.clicks.checked || this.taps) return null
    return {
      // 音效音量可能被調到很小，對拍時要聽得到
      volume: Math.max(settings.sfxVolume, 0.4),
      between: (from, to) => beatsBetween(this.lines, from, to)
        .map(({ time, bar }) => ({ time, pitch: bar ? BAR_PITCH : BEAT_PITCH })),
    }
  }

  /** 伺服器的狀態更新時呼叫。 */
  sync(song: SongState): void {
    this.song = song
    this.node.hidden = !song.playable
    this.locked = isBusy(song)
    if (!this.dirty && !this.saving) this.lines = song.redLines
    if (this.locked && this.taps) this.endTaps()
    this.render()
  }

  dispose(): void {
    this.wave.dispose()
    this.flush().catch(this.fail)
  }

  /** 把還沒送出的修改存好。 */
  async flush(): Promise<void> {
    clearTimeout(this.saveTimer)
    await this.saving?.catch(() => {})
    if (!this.dirty) return
    this.dirty = false
    this.saving = update(this.song.id, { redLines: this.lines }).then(() => {})
    try {
      await this.saving
    } catch (error) {
      this.lines = this.song.redLines
      this.render()
      throw error
    } finally {
      this.saving = null
    }
  }

  key(event: KeyboardEvent): void {
    if (event.code === 'KeyT' && this.taps && !event.repeat) this.tap(event.timeStamp)
  }

  private edit(lines: TimingPoint[]): void {
    if (this.locked) return
    this.lines = lines
    this.dirty = true
    clearTimeout(this.saveTimer)
    this.saveTimer = window.setTimeout(() => void this.flush().catch(this.fail), SAVE_DELAY_MS)
    this.render()
  }

  private async redetect(): Promise<void> {
    try {
      await this.flush()
      await act(this.song.id, 'detect')
    } catch (error) {
      this.fail(error)
    }
  }

  // ---- 打拍子 ----

  private startTaps(): void {
    this.taps = []
    this.player.play()
    this.render()
  }

  private tap(at: number): void {
    if (!this.taps || !this.player.playing) return
    this.taps.push(getEngine().position(at) - settings.latencyMs)
    this.render()
  }

  private applyTaps(): void {
    const lines = this.taps && fromTaps(this.taps)
    this.endTaps()
    if (lines) this.edit(lines)
  }

  private endTaps(): void {
    this.taps = null
    this.render()
  }

  // ---- 畫面 ----

  private showPosition(): void {
    this.position.textContent = clock(this.player.head, 2)
    const current = this.rows.length > 1 ? segmentAt(this.lines, this.player.head) : -1
    this.rows.forEach((row, i) => row.node.classList.toggle('current', i === current))
  }

  private makeRow(index: number): Row {
    const change = (valid: (v: number) => boolean, apply: (v: number) => Partial<TimingPoint>) => (value: number) => {
      if (valid(value)) this.edit(changeLine(this.lines, index, apply(value)))
      else {
        this.shown = null
        this.render()
      }
    }
    const time = numberInput(t.editor.barStart, '0.001',
      change((v) => v >= -60 && v * 1000 <= this.song.duration, (v) => ({ time: v * 1000 })))
    const bpm = numberInput('BPM', '0.01', change((v) => v >= 20 && v <= 999, (v) => ({ beatLength: 60000 / v })))
    const meter = numberInput(t.editor.beatsPerBar, '1',
      change((v) => Number.isInteger(v) && v >= 1 && v <= 15, (v) => ({ meter: v })))
    const go = button(String(index + 1), 'index', () => this.player.seek(Math.max(0, this.lines[index].time)))
    go.ariaLabel = t.editor.goTo(index + 1)
    const remove = button('✕', 'index', () => this.edit(this.lines.filter((_, i) => i !== index)))
    remove.ariaLabel = t.editor.removeSegment(index + 1)
    return { node: h('div', { className: 'segment' }, go, time, bpm, meter, remove), time, bpm, meter, remove }
  }

  private renderTable(): void {
    const { lines, rows } = this
    // 沿用原本的輸入框，用 Tab 移動時才不會失去焦點
    if (rows.length !== lines.length || this.table.childElementCount === 0) {
      while (rows.length < lines.length) rows.push(this.makeRow(rows.length))
      rows.length = lines.length
      this.table.replaceChildren(
        h('div', { className: 'segment head' }, h('span'), h('span', { textContent: t.editor.barStart }),
          h('span', { textContent: 'BPM' }), h('span', { textContent: t.editor.beatsPerBar }), h('span')),
        ...rows.map((r) => r.node))
    }
    lines.forEach((line, i) => {
      rows[i].time.value = (line.time / 1000).toFixed(3)
      rows[i].bpm.value = bpmLabel(bpmOf(line))
      rows[i].meter.value = String(line.meter)
      rows[i].remove.hidden = lines.length === 1
    })
    this.summary.textContent = lines.length === 0 ? t.editor.none
      : `${tempoText(lines.map(bpmOf))} BPM${lines.length > 1 ? `・${t.editor.segments(lines.length)}` : ''}`
    this.needLines.forEach((b) => { b.disabled = lines.length === 0 })
    this.fixedButton.hidden = lines.length < 2
    this.wave.setLines(lines)
  }

  private render(): void {
    // 狀態每秒更新很多次，節拍沒變就不動輸入框，否則打到一半的數字會被蓋掉
    if (JSON.stringify(this.shown) !== JSON.stringify(this.lines)) {
      this.shown = this.lines
      this.renderTable()
    }
    this.controls.disabled = this.locked
    for (const row of this.rows) {
      for (const x of [row.time, row.bpm, row.meter, row.remove]) x.disabled = this.locked
    }
    const guess = this.taps && fromTaps(this.taps)
    this.tapPanel.hidden = !this.taps
    this.tapButton.disabled = this.taps !== null
    this.tapApply.disabled = !guess
    this.tapText.textContent = guess ? t.editor.tapGuess(bpmLabel(bpmOf(guess[0])), this.taps!.length)
      : t.editor.tapGuide(MIN_TAPS, this.taps?.length ?? 0)
    this.showPosition()
  }
}
