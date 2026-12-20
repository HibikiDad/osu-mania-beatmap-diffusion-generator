import type { TimingPoint } from '../chart'

/** 節拍的計算。時間一律是實際聽到的毫秒；規則和 model/chart.py 的 build_grid 相同。 */

export interface Beat {
  time: number
  /** 小節的第一拍。 */
  bar: boolean
}

export const bpmOf = (line: TimingPoint): number => 60000 / line.beatLength
export const bpmLabel = (bpm: number): string => String(Math.round(bpm * 100) / 100)

const sorted = (lines: TimingPoint[]): TimingPoint[] => [...lines].sort((a, b) => a.time - b.time)

/** 這個時間點屬於第幾段。第一段之前也算第一段。 */
export const segmentAt = (lines: TimingPoint[], time: number): number =>
  Math.max(0, lines.findLastIndex((l) => l.time <= time))

/** from（含）到 to（不含）之間的拍點。 */
export function beatsBetween(lines: TimingPoint[], from: number, to: number): Beat[] {
  const beats: Beat[] = []
  lines.forEach((line, i) => {
    const begin = i === 0 ? from : Math.max(from, line.time)
    // 離下一段不到半列（1/24 拍）的拍點不算，避免兩個拍點幾乎重疊
    const stop = Math.min(to, i + 1 < lines.length ? lines[i + 1].time - line.beatLength / 24 : Infinity)
    for (let k = Math.ceil((begin - line.time) / line.beatLength - 1e-6); ; k++) {
      const time = line.time + k * line.beatLength
      if (time >= stop) break
      beats.push({ time, bar: k % line.meter === 0 })
    }
  })
  return beats
}

/** 整首變快或變慢：factor 2 代表 BPM 變兩倍。 */
export const scaleTempo = (lines: TimingPoint[], factor: number): TimingPoint[] =>
  lines.map((l) => ({ ...l, beatLength: l.beatLength / factor }))

export const shiftLines = (lines: TimingPoint[], ms: number): TimingPoint[] =>
  lines.map((l) => ({ ...l, time: l.time + ms }))

/** 修改一段。時間變了就重新排序。 */
export const changeLine = (lines: TimingPoint[], index: number, change: Partial<TimingPoint>): TimingPoint[] =>
  sorted(lines.map((l, i) => (i === index ? { ...l, ...change } : l)))

/** 在 time 新增一段，先沿用當地的速度。 */
export function addLine(lines: TimingPoint[], time: number): TimingPoint[] {
  const { beatLength, meter } = lines[segmentAt(lines, time)]
  return sorted([...lines, { time, beatLength, meter }])
}

/** 讓 time 成為小節的開頭。只有一段時移動整首的格線，變速歌只移動那一段。 */
export function setBar(lines: TimingPoint[], time: number): TimingPoint[] {
  const index = segmentAt(lines, time)
  const { time: start, beatLength, meter } = lines[index]
  const bar = beatLength * meter
  return changeLine(lines, index, { time: time - Math.round((time - start) / bar) * bar })
}

/** 改成固定 BPM，取持續最久的那個速度。 */
export function toFixed(lines: TimingPoint[], duration: number): TimingPoint[] {
  const length = (i: number) => (lines[i + 1]?.time ?? duration) - (i === 0 ? 0 : lines[i].time)
  const longest = lines.reduce((best, _, i) => (length(i) > length(best) ? i : best), 0)
  const { time, beatLength, meter } = lines[longest]
  const bar = beatLength * meter
  return [{ time: ((time % bar) + bar) % bar, beatLength, meter }]
}

/** 至少要打這麼多下才算得準。 */
export const MIN_TAPS = 8

/** 由跟著打的拍子推算固定 BPM。手打有誤差，但歌曲多半是整數 BPM，所以取整數；第一下當作小節開頭。 */
export function fromTaps(taps: number[], meter = 4): TimingPoint[] | null {
  if (taps.length < MIN_TAPS) return null
  // 中間漏打時，間隔會是好幾拍，所以先用中位數算出每一下是第幾拍
  const gaps = taps.slice(1).map((t, i) => t - taps[i]).sort((a, b) => a - b)
  const gap = gaps[gaps.length >> 1]
  let beat = 0
  const points = taps.map((t, i) => [beat += i === 0 ? 0 : Math.max(1, Math.round((t - taps[i - 1]) / gap)), t])
  const meanBeat = points.reduce((a, [b]) => a + b, 0) / points.length
  const meanTime = points.reduce((a, [, t]) => a + t, 0) / points.length
  const slope = points.reduce((a, [b, t]) => a + (b - meanBeat) * (t - meanTime), 0)
    / points.reduce((a, [b]) => a + (b - meanBeat) ** 2, 0)
  const bpm = Math.round(60000 / slope)
  if (!(bpm >= 20 && bpm <= 999)) return null
  const beatLength = 60000 / bpm
  return [{ time: meanTime - meanBeat * beatLength, beatLength, meter }]
}

export const clock = (ms: number, digits = 0): string => {
  const total = Math.max(0, ms) / 1000
  const unit = 10 ** digits
  const rounded = Math.floor(total * unit + 1e-6) / unit
  const seconds = (rounded % 60).toFixed(digits).padStart(digits ? 3 + digits : 2, '0')
  return `${Math.floor(rounded / 60)}:${seconds}`
}
