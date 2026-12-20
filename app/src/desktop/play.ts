import { getEngine } from '../app'
import { tempoText } from '../chart'
import { localName, localSong, t } from '../i18n'
import { keepOnly } from '../library'
import { readOsz } from '../osz'
import { showGame } from '../screens/game'
import { cover } from '../theme/art'
import { button, h, home, show } from '../ui'
import { getLibrary, getLibraryCover, getLibraryFile, importFile, openFolder, type LibrarySong } from './api'
import { coverUrl } from './covers'
import { showHome } from './home'
import { showStudio } from './studio'
import { drop, fail, messageOf, onChange, store } from './store'

/** 有新的譜面完成時，這個值會改變。 */
const finished = (): string =>
  JSON.stringify([store.state.output, ...store.state.songs.map((s) => [s.output, s.result?.seed, s.cover])])

async function play(song: LibrarySong, file: string): Promise<void> {
  const { songs } = await readOsz(await getLibraryFile(song.file))
  for (const item of songs) {
    const chart = item.song.charts.find((c) => c.file === file)
    if (!chart) continue
    keepOnly(item)
    await showGame(localSong(item.song), { ...chart, label: localName(chart.label) })
    return
  }
  throw new Error(t.chartMissing)
}

/** 輸出資料夾裡的歌單。 */
export function showPlay(): void {
  let left = false
  let starting = false
  let seen = ''

  const picker = h('input', { type: 'file', multiple: true, hidden: true })
  picker.onchange = () => {
    void add([...(picker.files ?? [])])
    picker.value = ''
  }
  const path = h('span', { className: 'muted' })
  const grid = h('div', { className: 'grid' })
  const empty = h('div', { className: 'empty', hidden: true },
    h('h2', { textContent: t.library.empty }),
    h('p', { className: 'muted', textContent: t.library.emptyNote }),
    button(t.library.create, 'primary', () => showStudio()))

  async function add(files: File[]): Promise<void> {
    for (const file of files) {
      try {
        if (!/\.osz$/i.test(file.name)) throw new Error(t.library.onlyOsz)
        await importFile(file)
      } catch (error) {
        fail(new Error(t.cannotImport(file.name, messageOf(error))))
      }
    }
    await load()
  }

  function card(song: LibrarySong): HTMLElement {
    const art = cover()
    const title = localName(song.title || song.file)
    if (song.image) {
      void coverUrl(`osz:${song.file}`, song.version, () => getLibraryCover(song.file)).then(art.set, console.warn)
    }
    const about = h('div', { className: 'about' },
      h('h2', { className: 'title', textContent: title, title }),
      h('p', { className: 'muted', textContent: localName(song.artist) }))
    if (song.error) {
      about.append(h('p', { className: 'bad', textContent: song.error }))
      return h('article', { className: 'card pixel' }, h('div', { className: 'card-head' }, art.node, about))
    }
    about.append(h('p', { className: 'muted', textContent: `BPM ${tempoText(song.charts.flatMap((c) => c.bpm))}` }))
    const charts = song.charts.map((chart) => {
      const start = button(localName(chart.name), 'secondary', () => {
        if (starting) return
        starting = true
        // 音訊必須直接在點擊事件裡啟動
        void getEngine().unlock()
        play(song, chart.file).catch(fail).finally(() => { starting = false })
      })
      start.append(h('small', { textContent: ` ${t.notes(chart.notes)}` }))
      return start
    })
    return h('article', { className: 'card pixel' },
      h('div', { className: 'card-head' }, art.node, about), h('div', { className: 'charts' }, ...charts))
  }

  async function load(): Promise<void> {
    seen = finished()
    try {
      const songs = await getLibrary()
      if (left) return
      grid.replaceChildren(...songs.map(card))
      empty.hidden = songs.length > 0
    } catch (error) {
      if (!left) fail(error)
    }
  }

  const abort = new AbortController()
  window.addEventListener('focus', () => void load(), { signal: abort.signal })
  const stop = onChange(() => {
    path.textContent = store.state.output
    if (seen !== finished()) void load()
  })

  Object.assign(home, { label: t.library.title, show: showPlay })
  show(h('main', { className: 'wide page' },
    h('header', { className: 'topbar' }, button(t.homeScreen, 'secondary', showHome), h('h1', { textContent: t.play }),
      path, h('span', { className: 'spacer' }),
      button(t.importOsz, 'secondary', () => picker.click()),
      button(t.library.openFolder, 'secondary', () => void openFolder().catch(fail)), picker),
    h('div', { className: 'library' },
      h('p', { className: 'muted keys', textContent: t.library.keys }), grid, empty)), () => {
    left = true
    abort.abort()
    stop()
    drop.accept = null
  }, showHome)
  drop.accept = (files) => void add(files)
  path.textContent = store.state.output
  void load()
}
