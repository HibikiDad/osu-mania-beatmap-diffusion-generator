import { expect, it } from 'vitest'
import { foldDelay, median } from '../src/calibration'

it.each([[3600, 0], [3560, -40], [3630, 30], [4050, 450], [3300, -300]])('點在 %i ms 的延遲是 %i ms', (time, delay) => {
  expect(foldDelay(time)).toBe(delay)
})

it('中位數不受少數失誤影響', () => {
  expect(median([40, 42, 400, 41])).toBe(41.5)
  expect(median([3, 1, 2])).toBe(2)
})
