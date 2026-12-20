import { describe, expect, it } from 'vitest'
import { notesFrom } from '../src/chart'
import { addLine, beatsBetween, bpmOf, clock, fromTaps, scaleTempo, segmentAt, setBar, toFixed } from '../src/desktop/grid'

const line = (time: number, bpm: number, meter = 4) => ({ time, beatLength: 60000 / bpm, meter })
const times = (beats: { time: number }[]) => beats.map((b) => Math.round(b.time))

describe('拍點', () => {
  it('第一段往前延伸，小節位置不變', () => {
    const beats = beatsBetween([line(1200, 120)], 0, 3000)
    expect(times(beats)).toEqual([200, 700, 1200, 1700, 2200, 2700])
    expect(beats.map((b) => b.bar)).toEqual([false, false, true, false, false, false])
  })

  it('變速時每段各自起算，不會和下一段重疊', () => {
    const beats = beatsBetween([line(0, 120), line(1001, 60, 3)], 0, 4100)
    expect(times(beats)).toEqual([0, 500, 1001, 2001, 3001, 4001])
    expect(beats.map((b) => b.bar)).toEqual([true, false, true, false, false, true])
  })

  it('浮點誤差不會漏掉剛好在起點的拍', () => {
    const lines = [line(100, 170)]
    const at = beatsBetween(lines, 0, 60000)[50].time
    expect(beatsBetween(lines, at, at + 1)).toHaveLength(1)
  })
})

describe('修改', () => {
  it('×2 與分段', () => {
    expect(bpmOf(scaleTempo([line(0, 90)], 2)[0])).toBeCloseTo(180)
    const lines = [line(1000, 100), line(5000, 150)]
    expect([0, 1000, 4999, 5000].map((t) => segmentAt(lines, t))).toEqual([0, 0, 0, 1])
    expect(addLine(lines, 3000).map((l) => Math.round(bpmOf(l)))).toEqual([100, 100, 150])
  })

  it('設成小節開頭時，只移動最近的距離', () => {
    expect(setBar([line(0, 120)], 4100)[0].time).toBeCloseTo(100)
    expect(setBar([line(0, 120)], 3900)[0].time).toBeCloseTo(-100)
    const moved = setBar([line(0, 120), line(10000, 60)], 14100)
    expect(moved.map((l) => l.time)).toEqual([0, 10100])
  })

  it('固定 BPM 取最久的一段', () => {
    const [only, ...rest] = toFixed([line(0, 90), line(2000, 120), line(50000, 180)], 60000)
    expect(rest).toEqual([])
    expect(bpmOf(only)).toBeCloseTo(120)
    expect(beatsBetween([only], 2000, 2001)).toEqual([{ time: 2000, bar: true }])
  })
})

describe('跟著打拍子', () => {
  it('有誤差與漏打也能算出 BPM', () => {
    const jitter = [8, -12, 5, 0, -9, 14, -3, 6, -11, 4, 9, -6]
    const taps = jitter.map((j, i) => 1000 + (i < 6 ? i : i + 1) * (60000 / 132) + j)
    const [only] = fromTaps(taps)!
    expect(bpmOf(only)).toBeCloseTo(132)
    expect(Math.abs(only.time - 1000)).toBeLessThan(15)
  })

  it('太少下不計算', () => expect(fromTaps([0, 500, 1000])).toBeNull())
})

it('時間顯示', () => {
  expect([0, 59999, 61500].map((t) => clock(t))).toEqual(['0:00', '0:59', '1:01'])
  expect([61500, 59999, 1234].map((t) => clock(t, 2))).toEqual(['1:01.50', '0:59.99', '0:01.23'])
})

it('從中間開始玩', () => {
  const notes = [0, 1000, 2000].map((time) => ({ time, lane: 0 }))
  expect(notesFrom(notes, 900)).toHaveLength(2)
  expect(notesFrom(notes, 5000)).toHaveLength(3)
})
