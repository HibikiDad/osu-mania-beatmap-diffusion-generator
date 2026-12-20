import { t } from './i18n'

type Child = Node | string | null | undefined | false

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = Object.assign(document.createElement(tag), props)
  node.append(...children.filter((c): c is Node | string => Boolean(c)))
  return node
}

export const button = (text: string, className: string, onclick: () => void): HTMLButtonElement =>
  h('button', { type: 'button', className, textContent: text, onclick })

export function slider(label: string, min: number, max: number, step: number, value: number,
  format: (v: number) => string, onChange: (v: number) => void): HTMLElement {
  const output = h('output', { textContent: format(value) })
  const input = h('input', { type: 'range', ariaLabel: label })
  Object.assign(input, { min: String(min), max: String(max), step: String(step) })
  input.value = String(value)
  const set = (v: number) => {
    input.value = String(v)
    output.textContent = format(Number(input.value))
    onChange(Number(input.value))
  }
  input.oninput = () => set(Number(input.value))
  const nudge = (text: string, amount: number) => {
    const node = button(text, 'nudge', () => set(Number(input.value) + amount))
    node.ariaLabel = amount > 0 ? t.increase(label) : t.decrease(label)
    return node
  }
  return h('div', { className: 'field' },
    h('div', { className: 'field-head' }, h('span', { textContent: label }), output),
    h('div', { className: 'row' }, nudge('−', -step), input, nudge('＋', step)))
}

/** 遊玩結束、離開或完成設定時回到哪裡。主畫面與歌單顯示時會把自己設在這裡。 */
export const home = { label: '', show: (): void => {} }

const root = document.getElementById('app')!
let cleanup: (() => void) | undefined
let back: (() => void) | null | undefined

/**
 * 換畫面。onLeave 會在離開該畫面時執行。
 * onBack 是按下手機返回鍵的動作：省略代表回首頁，null 代表離開 app。
 */
export function show(screen: HTMLElement, onLeave?: () => void, onBack?: (() => void) | null): void {
  cleanup?.()
  cleanup = onLeave
  back = onBack
  root.replaceChildren(screen)
}

export const backAction = (): (() => void) | null | undefined => back

export const signed = (value: number): string => `${Math.round(value) > 0 ? '+' : ''}${Math.round(value)} ms`
