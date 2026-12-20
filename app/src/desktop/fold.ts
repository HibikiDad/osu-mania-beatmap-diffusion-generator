import { h } from '../ui'

/** 摺疊區塊，標題旁的小字不展開也看得到。 */
export function fold(title: string, note: HTMLElement, ...children: HTMLElement[]): HTMLDetailsElement {
  return h('details', { className: 'fold pixel' },
    h('summary', {}, title, note),
    h('div', { className: 'inside' }, ...children))
}
