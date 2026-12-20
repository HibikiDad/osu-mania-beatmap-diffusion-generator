import { t as messages } from './i18n'

export const LANES = 4
/** 同軌前後兩個動作至少要隔這麼久，否則手指來不及抬起再按下。 */
export const MIN_LANE_GAP_MS = 60
/** 短於這個長度的長按，實際上和點按沒有分別。 */
export const MIN_HOLD_MS = 100

export interface Note {
  time: number
  lane: number
  /** 只有長按才有。 */
  end?: number
}

export interface TimingPoint {
  time: number
  beatLength: number
  meter: number
}

export interface Chart {
  title: string
  artist: string
  creator: string
  /** 難度名稱。 */
  version: string
  audioFile: string
  /** 背景圖片的檔名，當作封面；沒有時是空字串。 */
  image: string
  timing: TimingPoint[]
  notes: Note[]
}

/** 解析 osu!mania 的 .osu 檔。只支援 4K；綠線（變速捲動）會被忽略。 */
export function parseOsu(text: string): Chart {
  let section = ''
  let audioFile = ''
  let image = ''
  let mode = 0
  let keys = 0
  const meta: Record<string, string> = {}
  const timing: TimingPoint[] = []
  const objects: string[][] = []

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('//')) continue
    const header = /^\[(.+)\]$/.exec(line)
    if (header) {
      section = header[1]
      continue
    }
    if (section === 'General' && line.startsWith('AudioFilename:')) {
      audioFile = line.slice('AudioFilename:'.length).trim()
    } else if (section === 'General' && line.startsWith('Mode:')) {
      mode = Number(line.slice('Mode:'.length))
    } else if (section === 'Events') {
      // 例：0,0,"cover.jpg",0,0。檔名可能含逗號
      image ||= /^0,0,(?:"([^"]*)"|([^,]*))/.exec(line)?.slice(1).find(Boolean) ?? ''
    } else if (section === 'Metadata') {
      const colon = line.indexOf(':')
      if (colon > 0) meta[line.slice(0, colon)] = line.slice(colon + 1).trim()
    } else if (section === 'Difficulty' && line.startsWith('CircleSize:')) {
      keys = Number(line.slice('CircleSize:'.length))
    } else if (section === 'TimingPoints') {
      const p = line.split(',')
      const beatLength = Number(p[1])
      if (p[6] === '1' && beatLength > 0) {
        timing.push({ time: Number(p[0]), beatLength, meter: Number(p[2]) || 4 })
      }
    } else if (section === 'HitObjects') {
      objects.push(line.split(','))
    }
  }

  if (mode !== 3) throw new Error(messages.file.notMania)
  if (keys !== LANES) throw new Error(messages.file.only4K(keys))
  if (timing.length === 0) throw new Error(messages.file.noBpm)

  const notes = objects
    .filter((p) => p.length >= 5)
    .map((p): Note => {
      const lane = Math.min(LANES - 1, Math.max(0, Math.floor((Number(p[0]) * LANES) / 512)))
      const time = Number(p[2])
      const isHold = (Number(p[3]) & 128) !== 0
      const end = isHold ? Number(p[5].split(':')[0]) : 0
      return end > time ? { time, lane, end } : { time, lane }
    })

  timing.sort((a, b) => a.time - b.time)
  return {
    title: meta.TitleUnicode || meta.Title || '',
    artist: meta.ArtistUnicode || meta.Artist || '',
    creator: meta.Creator ?? '',
    version: meta.Version ?? '',
    audioFile,
    image,
    timing,
    notes: cleanNotes(notes),
  }
}

/** 移除人手打不到的音符：同軌間隔過短的長按會縮短、點按會刪除。 */
export function cleanNotes(notes: Note[]): Note[] {
  const result: Note[] = []
  for (let lane = 0; lane < LANES; lane++) {
    const kept: Note[] = []
    for (const source of notes.filter((n) => n.lane === lane).sort((a, b) => a.time - b.time)) {
      const note = { ...source }
      const prev = kept[kept.length - 1]
      if (prev) {
        if (note.time - prev.time < MIN_LANE_GAP_MS) continue
        if (prev.end !== undefined && note.time - prev.end < MIN_LANE_GAP_MS) {
          prev.end = note.time - MIN_LANE_GAP_MS
        }
      }
      kept.push(note)
    }
    for (const note of kept) {
      if (note.end !== undefined && note.end - note.time < MIN_HOLD_MS) delete note.end
      result.push(note)
    }
  }
  return result.sort((a, b) => a.time - b.time || a.lane - b.lane)
}

/** 產生每一小節的時間點，變速時每段各自從紅線重新起算。 */
export function barTimes(timing: TimingPoint[], until: number): number[] {
  const bars: number[] = []
  timing.forEach((point, i) => {
    const stop = Math.min(until, timing[i + 1]?.time ?? Infinity)
    const step = point.beatLength * point.meter
    for (let k = 0, t = point.time; t < stop - 1; k++, t = point.time + k * step) bars.push(t)
  })
  return bars
}

/** 把整張譜面平移 offset 毫秒，之後的時間都和音樂位置相同。 */
export const shift = (chart: Chart, offset: number): Chart => ({
  ...chart,
  timing: chart.timing.map((t) => ({ ...t, time: t.time + offset })),
  notes: chart.notes.map((n) => ({
    ...n, time: n.time + offset, ...(n.end !== undefined && { end: n.end + offset }),
  })),
})

/** 把各段速度寫成一個數字，變速歌曲顯示「低～高」。 */
export function tempoText(values: number[]): string {
  const bpms = values.map((bpm) => Math.round(bpm * 10) / 10)
  const low = Math.min(...bpms)
  const high = Math.max(...bpms)
  return high - low < 0.5 ? String(bpms[0]) : `${Math.round(low)}～${Math.round(high)}`
}

/** 只留下 from 毫秒之後的音符；後面沒有音符時就玩整首。 */
export const notesFrom = (notes: Note[], from: number): Note[] => {
  const rest = notes.filter((n) => n.time >= from)
  return rest.length > 0 ? rest : notes
}
