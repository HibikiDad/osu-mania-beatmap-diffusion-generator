import { h } from '../ui'

const OCTOPUS = [
  '....xxxx....',
  '..xxxxxxxx..',
  '.xxxxxxxxxx.',
  '.xx..xx..xx.',
  '.xx..xx..xx.',
  '.xxxxxxxxxx.',
  '..xxxxxxxx..',
  '.xx.x..x.xx.',
  'xx..x..x..xx',
  '...xx..xx...',
]
const CYCLOPS = [
  '..x.....x..',
  '...xxxxx...',
  '..xxxxxxx..',
  '.xxx...xxx.',
  '.xx..x..xx.',
  '.xxx...xxx.',
  '.xxxxxxxxx.',
  'xx.xxxxx.xx',
  'x..x.x.x..x',
  '..xx...xx..',
]
const NOTE = [
  '..xxxxxxxx',
  '..xxxxxxxx',
  '..x......x',
  '..x......x',
  '..x......x',
  'xxx....xxx',
  'xxx....xxx',
]

/** 把點陣字串畫成 SVG，放大後仍是清楚的方塊。 */
function sprite(rows: string[], color: string): SVGElement {
  const path = rows.flatMap((row, y) => [...row].map((c, x) => (c === 'x' ? `M${x} ${y}h1v1h-1z` : ''))).join('')
  return svg(`<svg class="sprite" viewBox="0 0 ${rows[0].length} ${rows.length}" aria-hidden="true"><path fill="${color}" d="${path}"/></svg>`)
}

function svg(markup: string): SVGElement {
  const holder = document.createElement('div')
  holder.innerHTML = markup
  return holder.firstElementChild as SVGElement
}

export const octopus = (): SVGElement => sprite(OCTOPUS, 'var(--magenta)')
export const cyclops = (): SVGElement => sprite(CYCLOPS, 'var(--orange)')

/** 霓虹線條的遊戲手把。 */
export const gamepad = (): SVGElement => svg(`
<svg class="gamepad" viewBox="0 0 400 290" fill="none" stroke="#a9c9c0" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M200 82C200 58 176 62 172 44S196 18 212 30 206 58 226 52 244 22 276 8"/>
  <path d="M112 82C90 82 74 92 66 114L34 214C26 246 44 272 72 264 94 258 106 236 124 212H276C294 236 306 258 328 264 356 272 374 246 366 214L334 114C326 92 310 82 288 82Z"/>
  <path d="M106 112h20v16h16v20h-16v16h-20v-16H90v-20h16z"/>
  <circle cx="284" cy="116" r="9"/><circle cx="284" cy="158" r="9"/><circle cx="263" cy="137" r="9"/><circle cx="305" cy="137" r="9"/>
  <circle cx="166" cy="180" r="17"/><circle cx="234" cy="180" r="17"/>
  <path d="M182 124h12M206 124h12"/>
</svg>`)

/** 六角形封面；沒有圖片時顯示像素音符。 */
export function cover(url: string | null = null): { node: HTMLElement; set: (url: string | null) => void } {
  const face = h('div', { className: 'face' })
  const set = (value: string | null): void => {
    face.style.backgroundImage = value ? `url("${value}")` : ''
    face.replaceChildren(...(value ? [] : [sprite(NOTE, '#8a7bd8')]))
  }
  set(url)
  return { node: h('div', { className: 'cover' }, face), set }
}

/** 像素分格的進度條。 */
export function meter(cells: number): { node: HTMLElement; set: (value: number) => void } {
  const items = Array.from({ length: cells }, () => h('i'))
  const node = h('div', { className: 'meter pixel', role: 'progressbar' }, ...items)
  const set = (value: number): void => {
    node.ariaValueNow = String(Math.round(value * 100))
    items.forEach((cell, i) => cell.classList.toggle('on', i < value * cells))
  }
  set(0)
  return { node, set }
}

export const floor = (): HTMLElement => h('div', { className: 'floor' })
