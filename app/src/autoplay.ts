import { LANES } from './chart'
import type { HitEvent, Judge } from './judge'

/** 音效要提前這麼久排程，才能準確落在拍點上。 */
export const SOUND_AHEAD_MS = 200

/** 自動演奏：依時間替玩家按下每一顆音符。遊玩與譜面預覽共用。 */
export class Autoplay {
  private next = 0
  private nextSound = 0
  private readonly flashes: number[] = new Array(LANES).fill(-Infinity)

  constructor(private readonly judge: Judge) {}

  /** 打完 time 以前的音符，並把長按推進到 time。now 是 performance 時間，供按鍵亮燈使用。 */
  advance(time: number, now: number): HitEvent[] {
    const { judge } = this
    const events: HitEvent[] = []
    while (this.next < judge.notes.length && judge.notes[this.next].time <= time) {
      const note = judge.notes[this.next++]
      // 先結束同一軌前一個長按，掉幀時才不會擋住這顆
      events.push(...judge.update(note.time), ...judge.press(note.lane, note.time))
      this.flashes[note.lane] = now
    }
    events.push(...judge.update(time))
    return events
  }

  /** 接下來該排程的打擊音效時間。heard 是目前聽到的位置。 */
  sounds(heard: number): number[] {
    const { notes } = this.judge
    const times: number[] = []
    while (this.nextSound < notes.length && notes[this.nextSound].time <= heard + SOUND_AHEAD_MS) {
      const { time } = notes[this.nextSound++]
      if (time >= heard) times.push(time)
    }
    return times
  }

  /** 停止播放時，還沒播出的音效會被取消，之後要重新排程。 */
  resetSounds(): void {
    this.nextSound = this.next
  }

  /** 這一軌看起來是否按著。 */
  down(lane: number, now: number): boolean {
    return this.judge.isHolding(lane) || now - this.flashes[lane] < 90
  }
}
