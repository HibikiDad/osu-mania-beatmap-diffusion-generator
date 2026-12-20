import { LANGUAGES, setLanguage, t, language } from '../i18n'
import { cyclops, floor, gamepad, octopus } from '../theme/art'
import '../theme/title.css'
import { button, h, home, show } from '../ui'

export interface TitleScreen {
  subtitle: string
  choices: HTMLButtonElement[]
  /** 重新顯示主畫面，切換語言後也用它重畫。 */
  showHome: () => void
  /** 電腦版的整頁橫式排版，並可用方向鍵選擇；省略則是手機的直式排版。 */
  wide?: { top: HTMLElement, bottom: HTMLElement, onMove: () => void }
  onLanguage?: () => void
  onLeave?: () => void
}

/** 回到主畫面時，停在上次選的項目。 */
let last = 0

const deco = (className: string, art: SVGElement): HTMLElement => h('div', { className: `deco ${className}` }, art)

/** 主畫面，手機與電腦版共用。 */
export function showTitle({ subtitle, choices, showHome, wide, onLanguage, onLeave }: TitleScreen): void {
  Object.assign(home, { label: t.homeScreen, show: showHome })
  const languages = LANGUAGES.map(([id, name]) => {
    const node = button(name, '', () => {
      if (id === language) return
      setLanguage(id)
      onLanguage?.()
      showHome()
    })
    node.lang = id
    node.ariaPressed = String(id === language)
    return node
  })

  const abort = new AbortController()
  if (wide) {
    choices.forEach((choice, i) => choice.addEventListener('focus', () => { last = i }))
    window.addEventListener('keydown', (event) => {
      const step = event.code === 'ArrowDown' ? 1 : event.code === 'ArrowUp' ? -1 : 0
      if (!step) return
      event.preventDefault()
      const at = choices.indexOf(document.activeElement as HTMLButtonElement)
      choices[at < 0 ? last : (at + step + choices.length) % choices.length].focus()
      wide.onMove()
    }, { signal: abort.signal })
  }

  show(h('main', { className: wide ? 'wide home' : 'home' },
    floor(), deco('pad2', gamepad()), deco('pad1', gamepad()), deco('left', octopus()), deco('right', cyclops()),
    h('div', { className: 'scan' }),
    wide?.top,
    h('h1', { className: 'logo glitch' }, 'OSU! MANIA', h('small', { textContent: subtitle })),
    h('nav', { className: 'menu', ariaLabel: t.title.menu }, ...choices),
    wide?.bottom,
    h('div', { className: 'languages', role: 'group', ariaLabel: t.title.language }, ...languages)), () => {
    abort.abort()
    onLeave?.()
  }, null)
  if (wide) choices[last].focus()
}
