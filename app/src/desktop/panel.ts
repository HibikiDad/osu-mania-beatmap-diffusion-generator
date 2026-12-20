import { tempoText } from '../chart'
import { localName, t } from '../i18n'
import { cover, meter } from '../theme/art'
import { button, h } from '../ui'
import { act, generate, getCover, isBusy, setCover, update, type SongState } from './api'
import { coverUrl } from './covers'
import { DiffusionView } from './diffusion'
import { BeatEditor } from './editor'
import { bpmOf, clock } from './grid'
import { OptionsFold, requestFor } from './options'
import { Player } from './player'
import { Preview } from './preview'
import { fail } from './store'

const SEEK_STEP_MS = 2000

const remainingText = (seconds: number | null): string =>
  seconds === null ? '' : seconds < 60 ? t.song.secondsLeft(Math.ceil(seconds)) : t.song.minutesLeft(Math.ceil(seconds / 60))

const run = (action: () => Promise<unknown>): void => void action().catch(fail)

const fact = (name: string): { node: HTMLElement, value: HTMLElement } => {
  const value = h('dd')
  return { node: h('div', {}, h('dt', { textContent: name }), value), value }
}

/** 一首歌的所有操作，由上到下是歌曲資訊、主區塊（生成或預覽）、節拍校正、生成設定。 */
export class SongPanel {
  readonly node: HTMLElement
  private readonly player: Player
  private readonly editor: BeatEditor
  private readonly preview: Preview
  private readonly options = new OptionsFold()

  private readonly art = cover()
  private readonly picker = h('input', { type: 'file', accept: 'image/*', hidden: true })
  private readonly coverButton = button('', 'cover-button', () => this.picker.click())
  private readonly removeCover = button(t.song.removeCover, 'link', () => run(() => setCover(this.song.id)))
  private coverVersion = -1
  private readonly title = h('input', { type: 'text', maxLength: 200 })
  private readonly artist = h('input', { type: 'text', maxLength: 200 })
  private readonly bpm = fact('BPM')
  private readonly length = fact(t.song.length)
  private readonly meter = fact(t.song.meter)
  private readonly segments = fact(t.song.segments)
  private readonly notice = h('p', { className: 'notice pixel' })
  private readonly retry = button(t.song.retry, 'secondary', () => run(() => act(this.song.id, 'detect')))

  private readonly start = button(t.studio.title, 'big pixel', () => run(() => this.generate(this.options.seed)))
  private readonly making: HTMLElement
  private readonly stage = h('h2', { className: 'heading' })
  private readonly progress = h('p', { className: 'muted' })
  private readonly bar = meter(40)
  private readonly tabs = h('div', { className: 'levels' })
  private readonly picture = new DiffusionView()
  private readonly pictureBox: HTMLElement
  private tabsKey = ''
  /** 使用者自己選的難度；null 代表跟著生成的進度。 */
  private chosen: number | null = null
  private loading = false
  private disposed = false

  constructor(private song: SongState) {
    this.player = new Player(song.id, song.duration)
    this.editor = new BeatEditor(song, this.player, fail)
    this.preview = new Preview(this.player, fail, (another) => run(() =>
      this.generate(another ? null : this.options.seed ?? this.song.result?.seed ?? null)))
    this.player.onMove = (jumped) => {
      this.editor.move()
      this.preview.move(jumped)
    }
    this.player.sounds = () => this.editor.node.open ? this.editor.sounds()
      : this.preview.node.hidden ? null : this.preview.sounds()

    for (const name of ['title', 'artist'] as const) {
      this[name].onchange = () => run(async () => {
        try {
          await update(this.song.id, { [name]: this[name].value })
        } catch (error) {
          this[name].value = localName(this.song[name])
          throw error
        }
      })
    }
    this.coverButton.append(this.art.node)
    this.art.node.dataset.hint = t.song.changeCover
    this.coverButton.ariaLabel = t.song.changeCoverLabel
    this.coverButton.title = t.song.coverHint
    this.picker.onchange = () => {
      const [file] = this.picker.files ?? []
      if (file) this.changeCover(file)
      this.picker.value = ''
    }
    const remove = button(t.song.remove, 'secondary small', () => {
      if (!isBusy(this.song) || confirm(t.song.confirmRemove)) run(() => act(this.song.id, 'remove'))
    })

    this.pictureBox = h('div', { className: 'making' }, this.tabs, this.picture.canvas,
      h('p', { className: 'muted', textContent: t.song.diffusion }))
    this.making = h('section', { className: 'panel pixel making', ariaLive: 'off' },
      h('div', { className: 'line' }, this.stage, h('span', { className: 'spacer' }),
        button(t.cancel, 'secondary', () => run(() => act(this.song.id, 'cancel')))),
      this.bar.node, this.progress, this.pictureBox)

    this.node = h('div', { className: 'song' },
      h('section', { className: 'panel pixel info' },
        h('div', { className: 'art' }, this.coverButton, this.removeCover, this.picker),
        h('div', { className: 'fields' },
          h('div', { className: 'names' },
            h('label', {}, h('span', { textContent: t.song.name }), this.title),
            h('label', {}, h('span', { textContent: t.song.artist }), this.artist)),
          this.player.node,
          h('div', { className: 'tools' },
            h('dl', { className: 'facts' }, this.bpm.node, this.length.node, this.meter.node, this.segments.node),
            h('span', { className: 'spacer' }), remove))),
      this.notice, h('div', { className: 'tools' }, this.retry),
      this.start, this.making, this.preview.node, this.editor.node, this.options.node)
    this.sync(song, true)
  }

  dispose(): void {
    this.disposed = true
    this.player.dispose()
    this.editor.dispose()
    this.preview.dispose()
    this.picture.dispose()
  }

  key(event: KeyboardEvent): void {
    this.editor.key(event)
    if (!this.song.playable) return
    const step = event.code === 'ArrowRight' ? SEEK_STEP_MS : event.code === 'ArrowLeft' ? -SEEK_STEP_MS : 0
    if (event.code !== 'Space' && !step) return
    event.preventDefault()
    if (step) this.player.seek(this.player.head + step)
    else if (!event.repeat) this.player.toggle()
  }

  changeCover(image: File): void {
    run(() => setCover(this.song.id, image))
  }

  sync(song: SongState, first = false): void {
    const before = this.song.status
    this.song = song
    const busy = isBusy(song)
    const making = song.status === 'wait-generate' || song.status === 'generating'
    if (making && before !== 'generating' && before !== 'wait-generate') this.chosen = null

    for (const name of ['title', 'artist'] as const) {
      this[name].disabled = busy
      if (document.activeElement !== this[name]) this[name].value = localName(song[name])
    }
    this.coverButton.disabled = busy
    this.removeCover.hidden = busy || !song.cover
    if (song.cover !== this.coverVersion) void this.showCover()
    this.showFacts()
    if (song.playable && !this.loading) void this.load()

    const manual = song.playable && song.redLines.length === 0 && !busy
    this.notice.hidden = !song.message || busy
    this.notice.textContent = manual ? t.song.manualHint(song.message) : song.message
    this.notice.classList.toggle('bad', song.status === 'failed' || song.status === 'manual')
    this.retry.hidden = song.playable || busy
    if (song.status === 'manual' && (first || before !== 'manual')) this.editor.node.open = true

    this.start.hidden = busy || !song.playable || song.result !== null
    this.start.disabled = song.redLines.length === 0
    this.showMaking(busy, making)
    this.preview.sync(song, song.result !== null && !making)
    this.editor.sync(song)
    this.options.sync()
    this.options.node.hidden = !song.playable
  }

  private showFacts(): void {
    const { redLines, duration } = this.song
    const meters = [...new Set(redLines.map((line) => line.meter))]
    this.bpm.value.textContent = redLines.length > 0 ? tempoText(redLines.map(bpmOf)) : '—'
    this.length.value.textContent = duration > 0 ? clock(duration) : '—'
    this.meter.value.textContent = meters.length === 0 ? '—' : meters.length > 2 ? t.song.mixed : meters.map((m) => `${m}/4`).join(' ')
    this.segments.node.hidden = redLines.length < 2
    this.segments.value.textContent = String(redLines.length)
  }

  private showMaking(busy: boolean, making: boolean): void {
    const { song } = this
    const running = song.status === 'generating'
    this.making.hidden = !busy
    this.bar.node.hidden = !running
    this.bar.set(song.progress)
    this.stage.textContent = running ? t.song.generating(Math.round(song.progress * 100)) : making ? t.studio.queued : t.studio.detecting
    this.progress.textContent = running ? song.message + remainingText(song.remaining)
      : song.status === 'detecting' ? song.message : t.song.waiting

    const { images } = song
    const shown = running ? images.find((x) => x.level === (this.chosen ?? song.level)) ?? images[0] : undefined
    this.pictureBox.hidden = !shown
    if (!shown) return
    const key = JSON.stringify([images.map((x) => x.name), shown.level])
    if (key !== this.tabsKey) {
      this.tabsKey = key
      this.tabs.replaceChildren(...(images.length < 2 ? [] : images.map((image) => {
        const tab = button(image.name, '', () => {
          this.chosen = image.level
          this.showMaking(isBusy(this.song), true)
        })
        tab.ariaPressed = String(image === shown)
        return tab
      })))
    }
    this.picture.show(song, shown.level)
  }

  private async showCover(): Promise<void> {
    const { id, cover: version } = this.song
    this.coverVersion = version
    if (!version) {
      this.art.set(null)
      return
    }
    try {
      const url = await coverUrl(id, String(version), () => getCover(id))
      if (this.coverVersion === version) this.art.set(url)
    } catch (error) {
      console.warn(error)
    }
  }

  private async load(): Promise<void> {
    this.loading = true
    const { duration } = this.song
    try {
      const peaks = await this.player.load(duration)
      if (!this.disposed) this.editor.loadWave(peaks, duration)
    } catch (error) {
      if (!this.disposed) fail(error)
    }
  }

  private async generate(seed: number | null): Promise<void> {
    this.player.pause()
    await this.editor.flush()
    await generate(this.song.id, requestFor(seed))
  }
}
