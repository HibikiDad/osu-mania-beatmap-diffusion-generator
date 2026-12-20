import { LANES } from './chart'

const KEYS: Record<string, number> = { KeyD: 0, KeyF: 1, KeyJ: 2, KeyK: 3 }

/** 手指移動的範圍達到這麼大就算滑動一次（單位是軌道寬度），太小會把點按時的晃動當成滑動。 */
const SLIDE_STEP = 0.2
/** 手指超出軌道邊緣多少以內仍算按著，長按時稍微滑出去才不會斷。 */
const EDGE = 0.4
/** 按在離縫隙這麼近的位置時，隔壁軌也可以算。不可以大於 EDGE，否則隔壁軌的長按收不到放開。 */
const SEAM = 0.35

export interface InputHandler {
  /** nearby 是按在縫隙附近時，也可以算數的其他軌道。 */
  press(lane: number, perfTime: number, nearby: number[]): void
  /** 按著的手指滑進這一軌，或在軌內移動了一段距離。 */
  slide(lane: number, perfTime: number): void
  release(lane: number, perfTime: number): void
}

/** 位置的單位都是軌道寬度，x 的整數部分就是軌道。 */
interface Finger {
  x: number
  y: number
  time: number
  /** 上一次觸發之後移動過的範圍。只看離起點多遠的話，在起點兩側來回搓會永遠不觸發。 */
  minX: number
  maxX: number
  minY: number
  maxY: number
}

const rangeAt = (x: number, y: number) => ({ minX: x, maxX: x, minY: y, maxY: y })

const laneOf = (x: number) => Math.min(LANES - 1, Math.max(0, Math.floor(x)))

/** 這個位置可以算數的軌道：所在的軌道，以及靠近縫隙時的隔壁軌。 */
function reachable(x: number): number[] {
  const lane = laneOf(x)
  const neighbour = x - lane < SEAM ? lane - 1 : lane + 1 - x < SEAM ? lane + 1 : -1
  return neighbour >= 0 && neighbour < LANES ? [lane, neighbour] : [lane]
}

/** 記錄每根手指的位置，把按下、滑動、放開轉成各軌的事件。時間是 performance.now() 的毫秒。 */
export class FingerTracker {
  private readonly fingers = new Map<number | string, Finger>()

  constructor(private readonly handler: InputHandler) {}

  get count(): number {
    return this.fingers.size
  }

  get ids(): (number | string)[] {
    return [...this.fingers.keys()]
  }

  isDown(lane: number): boolean {
    return [...this.fingers.values()].some((f) => laneOf(f.x) === lane)
  }

  down(id: number | string, x: number, y: number, time: number): void {
    const lane = laneOf(x)
    const lanes = new Set(reachable(x))
    // 雙押時兩指都偏向同一邊，先按的那指可能用掉這一軌的音符，這時後按的要能改打它旁邊那軌
    for (const finger of this.fingers.values()) {
      const shared = reachable(finger.x)
      if (shared.includes(lane)) shared.forEach((l) => lanes.add(l))
    }
    lanes.delete(lane)
    this.fingers.set(id, { x, y, time, ...rangeAt(x, y) })
    this.handler.press(lane, time, [...lanes])
  }

  move(id: number | string, x: number, y: number, time: number): void {
    const finger = this.fingers.get(id)
    if (!finger) return
    const before = this.covered()
    const from = { ...finger }
    Object.assign(finger, {
      x, y, time,
      minX: Math.min(finger.minX, x), maxX: Math.max(finger.maxX, x),
      minY: Math.min(finger.minY, y), maxY: Math.max(finger.maxY, y),
    })
    const target = laneOf(x)
    let lane = laneOf(from.x)
    if (lane !== target) {
      // 滑得快時一次會跨過好幾軌，中間的軌道也要依經過的時間觸發
      const step = Math.sign(target - lane)
      while (lane !== target) {
        const edge = step > 0 ? lane + 1 : lane
        lane += step
        this.handler.slide(lane, from.time + (time - from.time) * ((edge - from.x) / (x - from.x)))
      }
    }
    if (laneOf(from.x) !== target || Math.hypot(finger.maxX - finger.minX, finger.maxY - finger.minY) >= SLIDE_STEP) {
      Object.assign(finger, rangeAt(x, y))
      this.handler.slide(target, time)
    }
    this.releaseUncovered(before, time)
  }

  up(id: number | string, time: number): void {
    const before = this.covered()
    if (this.fingers.delete(id)) this.releaseUncovered(before, time)
  }

  private covered(): boolean[] {
    const fingers = [...this.fingers.values()]
    return Array.from({ length: LANES }, (_, lane) =>
      fingers.some((f) => laneOf(f.x) === lane || (f.x > lane - EDGE && f.x < lane + 1 + EDGE)))
  }

  private releaseUncovered(before: boolean[], time: number): void {
    const after = this.covered()
    before.forEach((was, lane) => { if (was && !after[lane]) this.handler.release(lane, time) })
  }
}

/** 多指觸控與鍵盤輸入。 */
export class LaneInput {
  private readonly tracker: FingerTracker
  private readonly abort = new AbortController()

  constructor(surface: HTMLElement, handler: InputHandler) {
    const tracker = this.tracker = new FingerTracker(handler)
    const { signal } = this.abort
    const locate = (e: PointerEvent): [number, number, number] => {
      const rect = surface.getBoundingClientRect()
      const unit = rect.width / LANES
      return [(e.clientX - rect.left) / unit, (e.clientY - rect.top) / unit, rect.height / unit]
    }
    surface.addEventListener('pointerdown', (e) => {
      const [x, y, height] = locate(e)
      if (x < 0 || x >= LANES || y < height / 2) return
      tracker.down(e.pointerId, x, y, e.timeStamp)
    }, { signal })
    window.addEventListener('pointermove', (e) => {
      // 兩次畫面更新之間的移動會合併成一個事件，拆開才有準確的時間；區網 HTTP 沒有這個 API
      const parts = e.getCoalescedEvents?.() ?? []
      for (const part of parts.length ? parts : [e]) {
        const [x, y] = locate(part)
        tracker.move(e.pointerId, x, y, part.timeStamp)
      }
    }, { signal })
    for (const type of ['pointerup', 'pointercancel'] as const) {
      window.addEventListener(type, (e) => tracker.up(e.pointerId, e.timeStamp), { signal })
    }
    window.addEventListener('keydown', (e) => {
      const lane = KEYS[e.code]
      if (lane !== undefined && !e.repeat) tracker.down(e.code, lane + 0.5, 0, e.timeStamp)
    }, { signal })
    window.addEventListener('keyup', (e) => tracker.up(e.code, e.timeStamp), { signal })
    window.addEventListener('blur', () => {
      for (const id of tracker.ids) tracker.up(id, performance.now())
    }, { signal })
    // 避免長按跳出選單
    surface.addEventListener('contextmenu', (e) => e.preventDefault(), { signal })
  }

  get touches(): number {
    return this.tracker.count
  }

  isDown(lane: number): boolean {
    return this.tracker.isDown(lane)
  }

  dispose(): void {
    this.abort.abort()
  }
}
