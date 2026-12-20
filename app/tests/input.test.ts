import { beforeEach, describe, expect, it } from 'vitest'
import { FingerTracker } from '../src/input'

let log: string[]
let tracker: FingerTracker
beforeEach(() => {
  log = []
  const add = (kind: string) => (lane: number, time: number) => { log.push(`${kind}${lane}@${Math.round(time)}`) }
  tracker = new FingerTracker({ press: add('按'), slide: add('滑'), release: add('放') })
})

describe('手指追蹤', () => {
  it('小幅晃動不算滑動，累積移動夠遠才算', () => {
    tracker.down(1, 0.5, 5, 0)
    tracker.move(1, 0.4, 5, 10)
    expect(log).toEqual(['按0@0'])
    tracker.move(1, 0.28, 5, 20)
    tracker.move(1, 0.5, 5, 30)
    tracker.move(1, 0.5, 5.3, 40)
    expect(log).toEqual(['按0@0', '滑0@20', '滑0@30', '滑0@40'])
  })

  it('在起點兩側小幅來回搓，也會觸發', () => {
    tracker.down(1, 0.5, 5, 0)
    for (let i = 1; i <= 4; i++) tracker.move(1, i % 2 ? 0.38 : 0.62, 5, i * 10)
    expect(log.filter((e) => e.startsWith('滑0'))).toEqual(['滑0@20', '滑0@30', '滑0@40'])
  })

  it('快速滑過多軌時，中間的軌道也依經過時間觸發', () => {
    tracker.down(1, 0.5, 5, 0)
    tracker.move(1, 3.5, 5, 30)
    expect(log).toEqual(['按0@0', '滑1@5', '滑2@15', '滑3@25', '滑3@30', '放0@30'])
    tracker.up(1, 40)
    expect(log.at(-1)).toBe('放3@40')
  })

  it('往左滑也一樣', () => {
    tracker.down(1, 2.5, 5, 0)
    tracker.move(1, 0.5, 5, 20)
    expect(log).toEqual(['按2@0', '滑1@5', '滑0@15', '滑0@20', '放2@20'])
  })

  it('稍微滑出軌道邊緣不算放開，離得夠遠才算', () => {
    tracker.down(1, 0.9, 5, 0)
    tracker.move(1, 1.3, 5, 10)
    expect(log.some((e) => e.startsWith('放'))).toBe(false)
    tracker.move(1, 1.5, 5, 20)
    expect(log.at(-1)).toBe('放0@20')
  })

  it('按在縫隙附近時，隔壁軌也可以算', () => {
    const near: number[][] = []
    const t = new FingerTracker({ press: (lane, _, nearby) => { near.push([lane, ...nearby]) }, slide() {}, release() {} })
    ;[1.5, 1.8, 2.2, 0.1, 3.9].forEach((x) => {
      t.down(1, x, 5, 0)
      t.up(1, 10)
    })
    expect(near).toEqual([[1], [1, 2], [2, 1], [0], [3]])
  })

  it('兩指都偏向同一邊時，後按的可以改打先按那指旁邊的軌道', () => {
    const near: number[][] = []
    const t = new FingerTracker({ press: (lane, _, nearby) => { near.push([lane, ...nearby]) }, slide() {}, release() {} })
    t.down(1, 2.1, 5, 0)
    t.down(2, 2.6, 5, 10)
    t.down(3, 0.5, 5, 10)
    expect(near).toEqual([[2, 1], [2, 1], [0]])
  })

  it('同一軌還有其他手指時不算放開', () => {
    tracker.down(1, 0.5, 5, 0)
    tracker.down(2, 0.6, 5, 5)
    tracker.up(1, 10)
    expect(log.some((e) => e.startsWith('放'))).toBe(false)
    tracker.up(2, 20)
    expect(log.at(-1)).toBe('放0@20')
  })
})
