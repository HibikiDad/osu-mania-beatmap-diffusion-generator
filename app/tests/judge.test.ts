import { describe, expect, it } from 'vitest'
import { Judge } from '../src/judge'

describe('點按', () => {
  it.each([[40, 'perfect'], [-40, 'perfect'], [41, 'great'], [80, 'great'], [81, 'good'], [-120, 'good']])(
    '誤差 %i ms 判定為 %s', (delta, grade) => {
      const judge = new Judge([{ time: 1000, lane: 0 }], 40, 120)
      expect(judge.press(0, 1000 + delta)).toMatchObject([{ grade, delta }])
    })

  it('太早按不會消耗音符', () => {
    const judge = new Judge([{ time: 1000, lane: 0 }], 40, 120)
    expect(judge.press(0, 879)).toEqual([])
    expect(judge.press(0, 1000)[0]?.grade).toBe('perfect')
  })

  it('超過 120 ms 沒按算漏按並中斷連擊', () => {
    const judge = new Judge([{ time: 0, lane: 1 }, { time: 1000, lane: 0 }], 40, 120)
    judge.press(1, 0)
    expect(judge.update(1120)).toEqual([])
    expect(judge.update(1121)).toMatchObject([{ grade: 'miss', lane: 0 }])
    expect(judge.summary()).toMatchObject({ combo: 0, maxCombo: 1, score: 500_000 })
  })

  it('放寬 Perfect 範圍時，其他等級也跟著放寬', () => {
    const judge = new Judge([{ time: 1000, lane: 0 }, { time: 1000, lane: 1 }], 80, 160)
    expect(judge.press(0, 1080)[0]?.grade).toBe('perfect')
    expect(judge.press(1, 1160)[0]?.grade).toBe('good')
  })

  it('漏掉一顆後按準下一顆，不會讓同軌後面連續錯位', () => {
    const judge = new Judge([1000, 1140, 1280].map((time) => ({ time, lane: 0 })), 80, 160)
    expect(judge.press(0, 1140)).toMatchObject([{ grade: 'miss' }, { grade: 'perfect', delta: 0 }])
    expect(judge.press(0, 1280)).toMatchObject([{ grade: 'perfect', delta: 0 }])
  })

  it('同軌連打稍微按晚時，仍算在原本那顆', () => {
    const judge = new Judge([1000, 1100].map((time) => ({ time, lane: 0 })), 80, 160)
    expect(judge.press(0, 1070)).toMatchObject([{ grade: 'perfect', delta: 70 }])
    expect(judge.press(0, 1170)).toMatchObject([{ grade: 'perfect', delta: 70 }])
  })

  it('四軌同時按下各自判定', () => {
    const judge = new Judge([0, 1, 2, 3].map((lane) => ({ time: 500, lane })), 40, 120)
    for (let lane = 0; lane < 4; lane++) expect(judge.press(lane, 500)[0]?.grade).toBe('perfect')
    expect(judge.summary()).toMatchObject({ combo: 4, score: 1_000_000, accuracy: 1 })
  })
})

describe('長按', () => {
  const hold = () => new Judge([{ time: 1000, lane: 0, end: 2000 }, { time: 1500, lane: 1 }], 40, 120)

  it('按到底就成功，期間其他軌照常判定', () => {
    const judge = hold()
    judge.press(0, 1000)
    expect(judge.press(1, 1500)[0]?.grade).toBe('perfect')
    expect(judge.update(1999)).toEqual([])
    expect(judge.update(2000)).toMatchObject([{ grade: 'perfect', part: 'tail' }])
    expect(judge.release(0, 2100)).toBeNull()
    expect(judge.summary().score).toBe(1_000_000)
  })

  it('提早 120 ms 內放開仍成功，再早就斷掉', () => {
    const ok = hold()
    ok.press(0, 1000)
    expect(ok.release(0, 1880)).toMatchObject({ grade: 'perfect', part: 'tail' })
    const broken = hold()
    broken.press(0, 1000)
    expect(broken.release(0, 1879)).toBeNull()
    expect(broken.update(2000)[0]).toMatchObject({ grade: 'miss', part: 'tail' })
  })

  it('途中短暫離開，在容許時間內按回去就不會斷', () => {
    const judge = hold()
    judge.press(0, 1000)
    judge.release(0, 1300)
    expect(judge.update(1420)).toEqual([])
    expect(judge.press(0, 1420)).toEqual([])
    expect(judge.update(1499)).toEqual([])
    const gone = hold()
    gone.press(0, 1000)
    gone.release(0, 1300)
    expect(gone.update(1421)).toMatchObject([{ grade: 'miss', part: 'tail' }])
  })

  it('開頭漏按時，尾端也算漏按', () => {
    expect(hold().update(1200).map((e) => e.part)).toEqual(['head', 'tail'])
  })

  it('暫停後按回去可以接續，沒按回去就斷掉', () => {
    const back = hold()
    back.press(0, 1000)
    back.suspendHolds(1300)
    expect(back.release(0, 1300)).toBeNull()
    back.press(0, 1290)
    back.press(1, 1500)
    expect(back.update(2000)).toMatchObject([{ grade: 'perfect', part: 'tail' }])
    const gone = hold()
    gone.press(0, 1000)
    gone.suspendHolds(1300)
    expect(gone.update(1421)).toMatchObject([{ grade: 'miss', part: 'tail' }])
  })
})

describe('滑動', () => {
  const at = (...times: number[]) => new Judge(times.map((time) => ({ time, lane: 0 })), 80, 250)

  it('提早滑到時，等拍點到了才算 Perfect', () => {
    const judge = at(1000)
    expect(judge.slide(0, 930)).toEqual([])
    expect(judge.update(999)).toEqual([])
    expect(judge.update(1000)).toMatchObject([{ grade: 'perfect', delta: null }])
  })

  it('連續搓動時取離拍點最近的一次', () => {
    const judge = at(1000)
    judge.slide(0, 850)
    judge.slide(0, 890)
    expect(judge.slide(0, 1030)).toMatchObject([{ grade: 'perfect' }])
  })

  it('只有很早滑到一次時，依距離給較低的判定', () => {
    const judge = at(1000)
    judge.slide(0, 850)
    expect(judge.update(1149)).toEqual([])
    expect(judge.update(1150)).toMatchObject([{ grade: 'good' }])
  })

  it('持續搓動可以打完同軌連打', () => {
    const judge = at(1000, 1110, 1220, 1330)
    for (let time = 900; time <= 1400; time += 35) {
      judge.update(time)
      judge.slide(0, time)
    }
    expect(judge.summary().counts).toEqual({ perfect: 4, great: 0, good: 0, miss: 0 })
  })

  it('滑動已經打中後，緊接著的點按不會吃掉下一顆', () => {
    const judge = at(1000, 1150)
    judge.slide(0, 960)
    judge.update(1000)
    expect(judge.press(0, 1030)).toEqual([])
    expect(judge.press(0, 1150)).toMatchObject([{ grade: 'perfect', delta: 0 }])
  })

  it('點按時手指晃動，不影響下一顆的點按', () => {
    const judge = at(1000, 1150)
    judge.press(0, 1000)
    judge.slide(0, 1020)
    expect(judge.press(0, 1150)).toMatchObject([{ grade: 'perfect', delta: 0 }])
    expect(judge.summary().counts.perfect).toBe(2)
  })

  it('可以滑進長按並按住；只是滑過就會斷', () => {
    const notes = [{ time: 1000, lane: 0, end: 2000 }]
    const stay = new Judge(notes, 80, 250)
    stay.slide(0, 960)
    expect(stay.update(1000)).toMatchObject([{ part: 'head', grade: 'perfect' }])
    expect(stay.update(2000)).toMatchObject([{ part: 'tail', grade: 'perfect' }])
    const pass = new Judge(notes, 80, 250)
    pass.slide(0, 960)
    pass.release(0, 980)
    pass.update(1000)
    expect(pass.update(1251)).toMatchObject([{ part: 'tail', grade: 'miss' }])
  })
})

describe('按在縫隙附近', () => {
  const at = (...notes: [number, number][]) => new Judge(notes.map(([time, lane]) => ({ time, lane })), 80, 250)

  it('所在軌道沒有音符時，算隔壁軌', () => {
    expect(at([1000, 2]).press(1, 1010, [2])).toMatchObject([{ lane: 2, grade: 'perfect', delta: 10 }])
  })
  it('兩軌都有時只打一顆：同時出現選所在軌道，否則選時間近的', () => {
    expect(at([1000, 1], [1000, 2]).press(1, 1000, [2])).toMatchObject([{ lane: 1 }])
    expect(at([1000, 1], [1100, 2]).press(1, 1095, [2])).toMatchObject([{ lane: 2 }])
    expect(at([1000, 1], [1100, 2]).press(1, 1055, [2])).toMatchObject([{ lane: 1 }])
  })
  it('所在軌道正在長按時，也能打隔壁軌', () => {
    const judge = new Judge([{ time: 1000, lane: 1, end: 3000 }, { time: 2000, lane: 2 }], 80, 250)
    judge.press(1, 1000)
    expect(judge.press(1, 2000, [2])).toMatchObject([{ lane: 2, grade: 'perfect' }])
    expect(judge.isHolding(1)).toBe(true)
  })
  it('長按途中離開後，按回縫隙附近也能接續', () => {
    const judge = new Judge([{ time: 1000, lane: 1, end: 3000 }], 80, 250)
    judge.press(1, 1000)
    judge.release(1, 1500)
    judge.press(2, 1600, [1])
    expect(judge.update(2900)).toEqual([])
    expect(judge.update(3000)).toMatchObject([{ part: 'tail', grade: 'perfect' }])
  })
})
