import { LANES, type Note } from './chart'

export type Grade = 'perfect' | 'great' | 'good' | 'miss'

/** 由 Perfect 的範圍推出各級判定（±毫秒）。 */
export const judgeWindows = (perfect: number) => ({ perfect, great: perfect + 40, good: perfect + 80 })

const WEIGHT: Record<Grade, number> = { perfect: 1, great: 0.8, good: 0.5, miss: 0 }

/** 按在縫隙附近時，隔壁軌的音符要近這麼多才會優先於手指所在的軌道。 */
const NEARBY_PENALTY_MS = 25

export type NoteState = 'waiting' | 'holding' | 'done' | 'missed'

export interface JudgedNote extends Note {
  state: NoteState
  /** 離拍點最近的一次滑動（毫秒，負值為提早），等拍點到了才結算。 */
  slide?: number
}

export interface HitEvent {
  grade: Grade
  lane: number
  /** 打擊誤差：負值代表太早。漏按、滑動與長按尾端為 null。 */
  delta: number | null
  part: 'head' | 'tail'
}

export interface Summary {
  counts: Record<Grade, number>
  combo: number
  maxCombo: number
  score: number
  accuracy: number
}

/** 判定與計分。時間單位都是毫秒的歌曲時間，不依賴畫面與音訊。 */
export class Judge {
  readonly notes: JudgedNote[]
  private readonly lanes: JudgedNote[][]
  private readonly next: number[] = new Array(LANES).fill(0)
  private readonly held: (JudgedNote | null)[] = new Array(LANES).fill(null)
  /** 長按途中手指離開（或暫停）時的期限，在這之前按回去就不算斷。 */
  private readonly regrabBy: (number | null)[] = new Array(LANES).fill(null)
  /** 手指是否在這一軌上，用來判斷滑動觸發的長按有沒有被按住。 */
  private readonly touching: boolean[] = new Array(LANES).fill(false)
  /** 上一顆由滑動打中的音符時間；緊接著的點按若是針對它，不可以吃掉下一顆。 */
  private readonly slidTime: (number | null)[] = new Array(LANES).fill(null)
  private readonly total: number
  private readonly windows: ReturnType<typeof judgeWindows>
  private weight = 0
  private combo = 0
  private maxCombo = 0
  private readonly counts: Record<Grade, number> = { perfect: 0, great: 0, good: 0, miss: 0 }

  /** tailMs：長按可以提早多久放開，也是途中手指離開的容許時間。 */
  constructor(notes: Note[], perfectMs: number, private readonly tailMs: number) {
    this.windows = judgeWindows(perfectMs)
    this.notes = notes.map((n) => ({ ...n, state: 'waiting' }))
    this.lanes = Array.from({ length: LANES }, (_, lane) => this.notes.filter((n) => n.lane === lane))
    // 長按的開頭與尾端各算一次判定
    this.total = notes.reduce((sum, n) => sum + (n.end === undefined ? 1 : 2), 0)
  }

  /** nearby：按在縫隙附近時，也可以算數的其他軌道。一次按下最多只打中一顆。 */
  press(lane: number, time: number, nearby: number[] = []): HitEvent[] {
    this.touching[lane] = true
    const events = [lane, ...nearby].flatMap((l) => this.settleSlide(l, time))
    const regrabbed = this.held[lane] !== null && this.regrabBy[lane] !== null
    for (const l of [lane, ...nearby]) if (this.held[l]) this.regrabBy[l] = null
    if (regrabbed) return events

    let target = lane
    let best = this.distanceTo(lane, time)
    for (const l of nearby) {
      const distance = this.distanceTo(l, time) + NEARBY_PENALTY_MS
      if (distance < best) [target, best] = [l, distance]
    }
    if (best === Infinity) return events
    this.touching[target] = true
    const absorbed = this.isForSlidNote(target, time)
    this.slidTime[target] = null
    if (absorbed) return events
    for (let skip = this.skipCount(target, time); skip > 0; skip--) events.push(...this.missNext(target))
    const delta = time - this.lanes[target][this.next[target]].time
    events.push(this.hitNext(target, Math.abs(delta), delta))
    return events
  }

  /** 手指滑進這一軌，或在軌內移動。提早滑到時先記著，等拍點到了再結算，搓的時候才不會全部偏早。 */
  slide(lane: number, time: number): HitEvent[] {
    this.touching[lane] = true
    const events = this.settleSlide(lane, time)
    if (this.held[lane]) {
      this.regrabBy[lane] = null
      return events
    }
    const note = this.lanes[lane][this.next[lane]]
    if (!note) return events
    const delta = time - note.time
    if (Math.abs(delta) > this.windows.good) return events
    if (note.slide === undefined || Math.abs(delta) < Math.abs(note.slide)) note.slide = delta
    return [...events, ...this.settleSlide(lane, time)]
  }

  release(lane: number, time: number): HitEvent | null {
    this.touching[lane] = false
    const note = this.held[lane]
    if (!note || this.regrabBy[lane] !== null) return null
    if (time >= note.end! - this.tailMs) return this.finishHold(lane, note, true)
    this.regrabBy[lane] = time + this.tailMs
    return null
  }

  /** 每幀呼叫一次，處理漏按的音符與按到底的長按。 */
  update(time: number): HitEvent[] {
    const events: HitEvent[] = []
    for (let lane = 0; lane < LANES; lane++) {
      events.push(...this.settleSlide(lane, time))
      const held = this.held[lane]
      if (held) {
        const deadline = this.regrabBy[lane]
        if (deadline !== null && deadline < held.end!) {
          if (time > deadline) events.push(this.finishHold(lane, held, false))
        } else if (time >= held.end!) events.push(this.finishHold(lane, held, true))
      }
      let note = this.lanes[lane][this.next[lane]]
      while (note && time > note.time + this.windows.good) {
        events.push(...this.missNext(lane))
        note = this.lanes[lane][this.next[lane]]
      }
    }
    return events
  }

  /** 暫停時呼叫：按住中的長按先保留，繼續後要在期限內按回去。 */
  suspendHolds(resumeTime: number): void {
    this.touching.fill(false)
    this.held.forEach((note, lane) => {
      if (note) this.regrabBy[lane] = resumeTime + this.windows.good
    })
  }

  isHolding(lane: number): boolean {
    return this.held[lane] !== null
  }

  summary(): Summary {
    const judged = this.counts.perfect + this.counts.great + this.counts.good + this.counts.miss
    return {
      counts: { ...this.counts },
      combo: this.combo,
      maxCombo: this.maxCombo,
      score: this.total ? Math.round((1_000_000 * this.weight) / this.total) : 0,
      accuracy: judged ? this.weight / judged : 1,
    }
  }

  /** 現在按下這一軌，離會被算到的音符有多遠。沒有音符可打時為 Infinity。 */
  private distanceTo(lane: number, time: number): number {
    if (this.held[lane]) return Infinity
    if (this.isForSlidNote(lane, time)) return Math.abs(time - this.slidTime[lane]!)
    const note = this.lanes[lane][this.next[lane] + this.skipCount(lane, time)]
    const distance = note ? Math.abs(time - note.time) : Infinity
    return distance <= this.windows.good ? distance : Infinity
  }

  /** 這次點按其實是針對剛才已經由滑動打中的那一顆。 */
  private isForSlidNote(lane: number, time: number): boolean {
    const slid = this.slidTime[lane]
    if (slid === null || Math.abs(time - slid) > this.windows.good) return false
    const upcoming = this.lanes[lane][this.next[lane]]
    return !upcoming || time - slid < upcoming.time - time
  }

  /** 漏掉一顆後準準按到下一顆時，要算在下一顆上，否則同軌後面會連續錯位。回傳要跳過幾顆。 */
  private skipCount(lane: number, time: number): number {
    const notes = this.lanes[lane].slice(this.next[lane], this.next[lane] + 8)
    let skip = 0
    while (notes[skip + 1] && time - notes[skip].time > this.windows.great
      && Math.abs(time - notes[skip + 1].time) <= this.windows.perfect) skip++
    return skip
  }

  /** 滑動打中的音符：已經是 Perfect 就在拍點結算，否則等到不可能有更近的滑動為止。 */
  private settleSlide(lane: number, time: number): HitEvent[] {
    const note = this.lanes[lane][this.next[lane]]
    if (note?.slide === undefined) return []
    const distance = Math.abs(note.slide)
    if (time < note.time + (distance <= this.windows.perfect ? 0 : distance)) return []
    const event = this.hitNext(lane, distance, null)
    this.slidTime[lane] = note.time
    // 手指只是滑過長按的開頭，要在期限內回來按住
    if (this.held[lane] && !this.touching[lane]) this.regrabBy[lane] = note.time + this.tailMs
    return [event]
  }

  private hitNext(lane: number, distance: number, delta: number | null): HitEvent {
    const note = this.lanes[lane][this.next[lane]++]
    if (note.end === undefined) {
      note.state = 'done'
    } else {
      note.state = 'holding'
      this.held[lane] = note
    }
    const { perfect, great } = this.windows
    const grade = distance <= perfect ? 'perfect' : distance <= great ? 'great' : 'good'
    return this.record({ grade, lane, delta, part: 'head' })
  }

  private missNext(lane: number): HitEvent[] {
    const note = this.lanes[lane][this.next[lane]++]
    note.state = 'missed'
    const events = [this.record({ grade: 'miss', lane, delta: null, part: 'head' })]
    if (note.end !== undefined) events.push(this.record({ grade: 'miss', lane, delta: null, part: 'tail' }))
    return events
  }

  private finishHold(lane: number, note: JudgedNote, ok: boolean): HitEvent {
    this.held[lane] = null
    this.regrabBy[lane] = null
    note.state = ok ? 'done' : 'missed'
    return this.record({ grade: ok ? 'perfect' : 'miss', lane, delta: null, part: 'tail' })
  }

  private record(event: HitEvent): HitEvent {
    this.counts[event.grade]++
    this.weight += WEIGHT[event.grade]
    this.combo = event.grade === 'miss' ? 0 : this.combo + 1
    this.maxCombo = Math.max(this.maxCombo, this.combo)
    return event
  }
}
