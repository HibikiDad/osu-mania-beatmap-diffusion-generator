import { describe, expect, it } from 'vitest'
import { Autoplay, SOUND_AHEAD_MS } from '../src/autoplay'
import type { Note } from '../src/chart'
import { Judge } from '../src/judge'

const NOTES: Note[] = [
  { time: 1000, lane: 0 },
  { time: 1500, lane: 1, end: 2500 },
  { time: 2600, lane: 1 },
  { time: 3000, lane: 0 },
  { time: 3000, lane: 3 },
]
const start = () => {
  const judge = new Judge(NOTES, 80, 250)
  return { judge, robot: new Autoplay(judge) }
}

describe('Autoplay', () => {
  it('整首都是 Perfect', () => {
    const { judge, robot } = start()
    for (let t = 0; t <= 5000; t += 16) robot.advance(t, t)
    const { counts, accuracy } = judge.summary()
    expect(counts.miss).toBe(0)
    expect(accuracy).toBe(1)
  })
  it('一次跳過一大段也不會漏', () => {
    const { judge, robot } = start()
    robot.advance(5000, 0)
    expect(judge.summary().counts.miss).toBe(0)
  })
  it('跳到長按中間時，那一軌是按著的', () => {
    const { judge, robot } = start()
    robot.advance(2000, 0)
    expect(judge.isHolding(1)).toBe(true)
    expect(robot.down(1, 10_000)).toBe(true)
    expect(robot.down(0, 10_000)).toBe(false)
    expect(judge.notes.filter((n) => n.state === 'waiting')).toHaveLength(3)
  })
  it('音效只排程一次，暫停後從還沒播出的地方重來', () => {
    const { robot } = start()
    expect(robot.sounds(1000 - SOUND_AHEAD_MS)).toEqual([1000])
    expect(robot.sounds(900)).toEqual([])
    robot.resetSounds()
    expect(robot.sounds(900)).toEqual([1000])
    expect(robot.sounds(2900)).toEqual([3000, 3000])
  })
})
