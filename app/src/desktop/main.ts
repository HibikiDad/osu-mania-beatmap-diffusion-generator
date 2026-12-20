import '../style.css'
import './desktop.css'
import { correction } from '../audio'
import { enablePressSound } from '../press'
import { settings } from '../settings'
import { loadFonts } from '../theme/palette'
import { backAction, home } from '../ui'
import { showHome } from './home'
import { enableHoverSound } from './hover'
import { drop, poll } from './store'

// 135 ms 的基準是手機回報的延遲不準才需要的
correction.base = 0
if (localStorage.getItem('mania-settings') === null) settings.debug = false
// 電腦版的自動演奏只在譜面預覽
settings.autoplay = false

// 拖曳檔案。任何畫面都要攔截，否則瀏覽器會離開這個頁面去開啟檔案
let depth = 0
const dragging = (value: number) => {
  depth = Math.max(0, value)
  document.body.classList.toggle('dragging', depth > 0 && drop.accept !== null)
}
window.addEventListener('dragenter', () => dragging(depth + 1))
window.addEventListener('dragleave', () => dragging(depth - 1))
window.addEventListener('dragover', (e) => e.preventDefault())
window.addEventListener('drop', (e) => {
  e.preventDefault()
  dragging(0)
  const files = [...(e.dataTransfer?.files ?? [])]
  if (files.length > 0) drop.accept?.(files)
})

window.addEventListener('keydown', (event) => {
  if (event.code !== 'Escape' || event.repeat || event.isComposing) return
  const active = document.activeElement
  if (active instanceof HTMLInputElement && ['text', 'number'].includes(active.type)) {
    active.blur()
    return
  }
  const back = backAction()
  if (back !== null) (back ?? home.show)()
})

// 用滑鼠按過的按鈕不保留焦點，空白鍵才會是播放，而不是再按一次那個按鈕
window.addEventListener('click', (event) => {
  if (event.detail > 0 && event.target instanceof Element) event.target.closest('button')?.blur()
})

enableHoverSound()
enablePressSound()
void loadFonts().then(() => {
  showHome()
  void poll()
})
