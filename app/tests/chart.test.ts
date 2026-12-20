import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { barTimes, cleanNotes, MIN_HOLD_MS, MIN_LANE_GAP_MS, parseOsu, shift, tempoText, type Note } from '../src/chart'

const osu = (timing: string, objects: string, keys = 4, mode = 3) =>
  `osu file format v14\r\n\r\n[General]\r\nAudioFilename: a: b.mp3\r\nMode: ${mode}\r\n\r\n[Difficulty]\r\nCircleSize:${keys}\r\n\r\n` +
  `[TimingPoints]\r\n${timing}\r\n\r\n[HitObjects]\r\n${objects}\r\n`

describe('parseOsu', () => {
  it('讀出音檔、軌道、點按與長按', () => {
    const chart = parseOsu(osu('100,500,4,1,0,70,1,0', '64,192,100,1,0,0:0:0:0:\r\n448,192,600,128,0,1100:0:0:0:0:'))
    expect(chart.audioFile).toBe('a: b.mp3')
    expect(chart.notes).toEqual([{ time: 100, lane: 0 }, { time: 600, lane: 3, end: 1100 }])
  })

  it('保留多條紅線並忽略綠線', () => {
    const chart = parseOsu(osu('0,500,4,1,0,70,1,0\r\n1000,-100,4,1,0,70,0,0\r\n4000,250,3,1,0,70,1,0', '64,192,0,1,0,0:0:0:0:'))
    expect(chart.timing.map((t) => t.beatLength)).toEqual([500, 250])
    expect(barTimes(chart.timing, 5000)).toEqual([0, 2000, 4000, 4750])
  })

  it('拒絕非 4K 譜面', () => {
    expect(() => parseOsu(osu('0,500,4,1,0,70,1,0', '64,192,0,1,0,0:0:0:0:', 7))).toThrow('4K')
  })
})

describe('cleanNotes', () => {
  it('長按太靠近下一顆時縮短', () => {
    expect(cleanNotes([{ time: 0, lane: 0, end: 490 }, { time: 500, lane: 0 }])[0].end).toBe(440)
  })
  it('縮短後太短就改成點按', () => {
    expect(cleanNotes([{ time: 0, lane: 0, end: 140 }, { time: 150, lane: 0 }])[0].end).toBeUndefined()
  })
  it('兩顆點按太近時刪掉後面那顆，不影響其他軌', () => {
    expect(cleanNotes([{ time: 0, lane: 0 }, { time: 30, lane: 0 }, { time: 30, lane: 1 }])).toEqual([
      { time: 0, lane: 0 }, { time: 30, lane: 1 },
    ])
  })
})

const index = new URL('../public/songs/index.json', import.meta.url)
describe.skipIf(!existsSync(index))('匯入的譜面', () => {
  const songs = existsSync(index) ? JSON.parse(readFileSync(index, 'utf8')) : []
  for (const song of songs) for (const meta of song.charts) {
    it(`${song.id}/${meta.id} 清理後都打得到`, () => {
      const { notes } = parseOsu(readFileSync(new URL(`${song.id}/${meta.file}`, index), 'utf8'))
      expect(notes.length).toBeGreaterThan(meta.notes * 0.97)
      const last: (Note | undefined)[] = []
      for (const n of notes) {
        const prev = last[n.lane]
        if (prev) expect(n.time - (prev.end ?? prev.time)).toBeGreaterThanOrEqual(MIN_LANE_GAP_MS)
        if (n.end !== undefined) expect(n.end - n.time).toBeGreaterThanOrEqual(MIN_HOLD_MS)
        last[n.lane] = n
      }
    })
  }
})

describe('tempoText', () => {
  it('固定速度顯示一個數字，變速顯示範圍', () => {
    expect(tempoText([138])).toBe('138')
    expect(tempoText([169.96, 170.2])).toBe('170')
    expect(tempoText([150, 96.4, 201.7])).toBe('96～202')
  })
})

describe('shift', () => {
  it('紅線、音符與長按結尾一起平移', () => {
    const chart = shift(parseOsu(osu('100,500,4,1,0,70,1,0', '64,192,100,1,0,0:0:0:0:\r\n448,192,600,128,0,1100:0:0:0:0:')), 20)
    expect(chart.timing[0].time).toBe(120)
    expect(chart.notes).toEqual([{ time: 120, lane: 0 }, { time: 620, lane: 3, end: 1120 }])
  })
})
