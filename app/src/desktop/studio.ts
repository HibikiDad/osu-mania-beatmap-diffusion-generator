import { t } from '../i18n'
import { button, h, show } from '../ui'
import { generate, isBusy, upload, type SongState } from './api'
import { clock } from './grid'
import { showHome } from './home'
import { requestFor } from './options'
import { SongPanel } from './panel'
import { deviceText, drop, fail, messageOf, onChange, refresh, store } from './store'

/** 離開生成頁再回來，仍停在同一首歌。 */
let selected: string | null = null

const statusText = (song: SongState): string => {
  switch (song.status) {
    case 'wait-detect': return t.studio.waitDetect
    case 'detecting': return song.message || t.studio.detecting
    case 'ready': return song.stale ? t.studio.stale : t.studio.ready
    case 'manual': return t.studio.manual
    case 'wait-generate': return t.studio.queued
    case 'generating': return t.studio.progress(song.message, Math.round(song.progress * 100))
    case 'done': return t.studio.done(clock(song.duration))
    case 'failed': return t.studio.failed
  }
}

export async function addFiles(files: File[]): Promise<void> {
  let first = true
  for (const file of files) {
    try {
      const id = await upload(file)
      if (first) selected = id
      first = false
      refresh()
    } catch (error) {
      fail(new Error(t.studio.cannotAdd(file.name, messageOf(error))))
    }
  }
}

const pending = (): SongState[] =>
  store.state.songs.filter((s) => !isBusy(s) && s.redLines.length > 0 && (!s.result || s.stale))

async function generateAll(): Promise<void> {
  for (const song of pending()) await generate(song.id, requestFor())
}

/** 正在打字，或按鍵另有用途的元件。 */
const usesKeys = (element: Element | null, code: string): boolean =>
  element instanceof HTMLInputElement ? element.type !== 'range' || (code !== 'Space' && !element.closest('.transport'))
    : code === 'Space' && element !== null && element.matches('button, summary')

export function showStudio(): void {
  let panel: { id: string, view: SongPanel } | null = null
  const picker = h('input', { type: 'file', accept: 'audio/*,video/*', multiple: true, hidden: true })
  picker.onchange = () => {
    void addFiles([...(picker.files ?? [])])
    picker.value = ''
  }
  const add = (className: string) => button(t.studio.add, className, () => picker.click())
  const list = h('div', { className: 'list' })
  const all = button('', 'secondary', () => void generateAll().catch(fail))
  const device = h('p', { className: 'muted' })
  const empty = h('div', { className: 'empty' },
    h('h2', { className: 'glitch', textContent: t.studio.dropHere }),
    h('ol', {},
      h('li', { textContent: t.studio.step1 }),
      h('li', { textContent: t.studio.step2 }),
      h('li', { textContent: t.studio.step3 })),
    add('primary'),
    h('p', { className: 'muted', textContent: t.studio.formats }))
  const content = h('div', { className: 'content' })

  function item(song: SongState, current: boolean): HTMLElement {
    const node = h('button', { className: `item${current ? ' selected' : ''}`, type: 'button' },
      h('b', { textContent: song.title }),
      h('span', { className: 'muted', textContent: statusText(song) }))
    node.lastElementChild!.classList.toggle('bad', song.status === 'failed' || song.status === 'manual')
    node.lastElementChild!.classList.toggle('good', song.status === 'done')
    if (song.status === 'generating') {
      const bar = h('i')
      bar.style.width = `${song.progress * 100}%`
      node.append(bar)
    }
    node.ariaCurrent = String(current)
    node.onclick = () => {
      selected = song.id
      update()
    }
    return node
  }

  function update(): void {
    const { songs } = store.state
    const find = (id?: string | null) => songs.find((s) => s.id === id)
    // 剛加入的歌可能還不在清單裡，先停在原本那首，不要改掉 selected
    const song = find(selected) ?? find(panel?.id) ?? songs.at(-1)
    const focused = list.contains(document.activeElement) ? [...list.children].indexOf(document.activeElement!) : -1
    list.replaceChildren(...songs.map((s) => item(s, s === song)))
    if (focused >= 0) (list.children[Math.min(focused, songs.length - 1)] as HTMLElement | undefined)?.focus()
    const { length } = pending()
    all.hidden = songs.length < 2 || length === 0
    all.textContent = t.studio.all(length)
    const { text, bad } = deviceText()
    device.textContent = text
    device.classList.toggle('bad', bad)

    if (panel && panel.id === song?.id) panel.view.sync(song)
    else {
      panel?.view.dispose()
      panel = song ? { id: song.id, view: new SongPanel(song) } : null
      content.replaceChildren(panel?.view.node ?? empty)
      content.scrollTop = 0
    }
  }

  const abort = new AbortController()
  window.addEventListener('keydown', (event) => {
    if (event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return
    if (!usesKeys(document.activeElement, event.code)) panel?.view.key(event)
  }, { signal: abort.signal })
  const stop = onChange(update)

  show(h('main', { className: 'wide page' },
    h('header', { className: 'topbar' }, button(t.homeScreen, 'secondary', showHome), h('h1', { textContent: t.studio.title }),
      h('span', { className: 'spacer' }), device),
    h('div', { className: 'studio' }, h('aside', {}, add('primary'), list, all, picker), content)), () => {
    abort.abort()
    stop()
    drop.accept = null
    panel?.view.dispose()
  }, showHome)
  drop.accept = (files) => {
    if (panel && files.every((file) => file.type.startsWith('image/'))) panel.view.changeCover(files[0])
    else void addFiles(files)
  }
  update()
}
