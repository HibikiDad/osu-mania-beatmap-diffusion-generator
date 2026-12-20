import type { ChartMeta, Song } from '../app'
import { localName, localSong, t } from '../i18n'
import { deleteSong, listSongs, saveSong } from '../library'
import { readOsz } from '../osz'
import { cover } from '../theme/art'
import { button, h, home, show } from '../ui'
import { showGame } from './game'
import { showHome } from './home'

/** 目前清單上的封面網址，重新整理或離開時釋放。 */
let coverUrls: string[] = []
const releaseCovers = (): void => {
  coverUrls.forEach((url) => URL.revokeObjectURL(url))
  coverUrls = []
}

export async function showSelect(): Promise<void> {
  Object.assign(home, { label: t.select.title, show: () => void showSelect() })
  const list = h('div', { className: 'songs' }, t.select.loading)
  const status = h('p', { className: 'notice pixel', hidden: true, role: 'status' })
  // Android 的選檔畫面不認得 .osz，設定 accept 會讓檔案變成灰色不能選
  const picker = h('input', { type: 'file', multiple: true, hidden: true })
  const importButton = button(t.importOsz, 'primary', () => picker.click())
  const tell = (text: string): void => {
    status.textContent = text
    status.hidden = false
  }
  picker.onchange = async () => {
    const files = [...(picker.files ?? [])]
    if (files.length === 0) return
    importButton.disabled = true
    tell(t.select.importing)
    tell(await importFiles(files))
    importButton.disabled = false
    picker.value = ''
    await refresh(list)
  }
  show(h('main', { className: 'screen' },
    h('header', {}, h('h1', { textContent: t.select.title }), button(t.homeScreen, 'ghost', showHome)),
    importButton, picker, status, list), releaseCovers, showHome)
  await refresh(list)
}

async function refresh(list: HTMLElement): Promise<void> {
  const [imported, builtIn] = await Promise.all([
    listSongs().catch((): Song[] => []),
    fetch('/songs/index.json').then((r): Promise<Song[]> => r.json()).catch((): Song[] => []),
  ])
  if (!list.isConnected) return
  releaseCovers()
  const songs = [...imported, ...builtIn].map(localSong)
  list.replaceChildren(...songs.map((song) => card(song, () => void refresh(list))))
  if (songs.length === 0) list.textContent = t.select.empty
}

/** 匯入選取的檔案，回傳給使用者看的結果。 */
async function importFiles(files: File[]): Promise<string> {
  const lines: string[] = []
  for (const file of files) {
    try {
      const { songs, skipped } = await readOsz(await file.arrayBuffer())
      for (const item of songs) {
        const kept = await saveSong(item)
        lines.push(t.select.imported(localName(item.song.title), item.song.charts.length) + (kept ? '' : t.select.notKept))
      }
      if (skipped.length > 0) lines.push(t.select.skipped(skipped.length, skipped))
    } catch (error) {
      lines.push(t.cannotImport(file.name, error instanceof Error ? error.message : String(error)))
    }
  }
  return lines.join('\n')
}

function card(song: Song, refreshList: () => void): HTMLElement {
  const url = song.cover ? URL.createObjectURL(song.cover) : null
  if (url) coverUrls.push(url)
  return h('section', { className: 'card pixel' },
    h('div', { className: 'card-head' },
      cover(url).node,
      h('div', { className: 'about' },
        h('h2', { className: 'title', textContent: song.title }),
        h('p', { className: 'muted', textContent: `${song.artist}・${song.charts[0].bpm} BPM` })),
      song.imported && button(t.delete, 'ghost', async () => {
        if (!confirm(t.select.confirmDelete(song.title))) return
        await deleteSong(song.id)
        refreshList()
      })),
    h('div', { className: 'charts' }, ...song.charts.map((chart) => chartButton(song, chart))))
}

function chartButton(song: Song, chart: ChartMeta): HTMLElement {
  const start = button(chart.label, 'secondary', () => void showGame(song, chart))
  start.append(h('small', { textContent: t.notes(chart.notes) }))
  return start
}
