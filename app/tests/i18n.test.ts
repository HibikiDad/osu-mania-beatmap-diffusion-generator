import { describe, expect, it } from 'vitest'
import { LANGUAGES, TABLES } from '../src/i18n'

type Entry = string | string[] | ((...args: unknown[]) => string) | { [key: string]: Entry }

/** 攤平成「路徑 → 內容」。 */
function flatten(value: Entry, path = ''): [string, Exclude<Entry, object> | ((...args: unknown[]) => string)][] {
  if (typeof value !== 'object') return [[path, value]]
  return Object.entries(value).flatMap(([key, child]) => flatten(child, `${path}.${key}`))
}

/** 每個參數換成可辨認的記號；用陣列才能同時當成文字、數字與清單。 */
const tokens = (count: number): string[][] => Array.from({ length: count }, (_, i) => [`#${i}`])
const used = (text: string): string[] => [...new Set(text.match(/#\d/g) ?? [])].sort()

const zh = new Map(flatten(TABLES['zh-Hant'] as unknown as Entry))

describe.each(LANGUAGES)('%s', (language) => {
  const table = new Map(flatten(TABLES[language] as unknown as Entry))

  it('項目和中文相同，而且沒有空白', () => {
    expect([...table.keys()].sort()).toEqual([...zh.keys()].sort())
    for (const [path, value] of table) if (typeof value === 'string') expect(value.trim(), path).not.toBe('')
  })

  it('帶參數的句子用到相同的參數', () => {
    for (const [path, value] of zh) {
      if (typeof value === 'string') continue
      const other = table.get(path)
      if (typeof other !== 'function') throw new Error(`${path} 應該是函式`)
      expect(used(other(...tokens(value.length))), path).toEqual(used(value(...tokens(value.length))))
      for (const n of [0, 1, 3]) {
        // 清單參數不能傳數字，所以只檢查沒有清單的句子
        if (path.endsWith('.skipped')) continue
        expect(other(...Array(value.length).fill(n)), path).not.toMatch(/undefined|NaN|^$/)
      }
    }
  })
})

it('英文裡沒有漏翻的中文或日文', () => {
  for (const [path, value] of flatten(TABLES.en as unknown as Entry)) {
    const text = typeof value === 'function' ? value(...tokens(value.length)) : value
    expect(text, path).not.toMatch(/[぀-鿿]/)
  }
})
