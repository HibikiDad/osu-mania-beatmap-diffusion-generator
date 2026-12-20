import { crc32, deflateRawSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { readOsz } from '../src/osz'
import { openZip } from '../src/zip'

/** 產生 zip。奇數順位的檔案用 deflate，其他不壓縮。 */
function zip(files: Record<string, string>): ArrayBuffer {
  const body: Buffer[] = []
  const directory: Buffer[] = []
  let offset = 0
  Object.entries(files).forEach(([name, text], i) => {
    const raw = Buffer.from(text)
    const data = i % 2 ? deflateRawSync(raw) : raw
    const path = Buffer.from(name)
    const common = Buffer.alloc(26)
    common.writeUInt16LE(20, 0)
    common.writeUInt16LE(0x800, 2)
    common.writeUInt16LE(i % 2 ? 8 : 0, 4)
    common.writeUInt32LE(crc32(raw), 10)
    common.writeUInt32LE(data.length, 14)
    common.writeUInt32LE(raw.length, 18)
    common.writeUInt16LE(path.length, 22)
    const extra = Buffer.alloc(5) // 本地檔頭的附加欄位長度常與目錄不同
    common.writeUInt16LE(extra.length, 24)
    body.push(Buffer.from('PK\x03\x04', 'latin1'), common, path, extra, data)
    common.writeUInt16LE(0, 24)
    const tail = Buffer.alloc(14)
    tail.writeUInt32LE(offset, 10)
    directory.push(Buffer.from('PK\x01\x02\x14\x00', 'latin1'), Buffer.from(common), tail, path)
    offset += 4 + 26 + path.length + extra.length + data.length
  })
  // 上面 common 先後供兩處使用，本地檔頭要補回附加欄位長度
  for (let i = 1; i < body.length; i += 5) {
    body[i] = Buffer.from(body[i])
    body[i].writeUInt16LE(5, 24)
  }
  const list = Buffer.concat(directory)
  const end = Buffer.alloc(22)
  end.write('PK\x05\x06', 0, 'latin1')
  end.writeUInt16LE(Object.keys(files).length, 8)
  end.writeUInt16LE(Object.keys(files).length, 10)
  end.writeUInt32LE(list.length, 12)
  end.writeUInt32LE(offset, 16)
  return new Uint8Array(Buffer.concat([...body, list, end])).buffer
}

interface Options { version?: string, keys?: number, mode?: number, audio?: string, notes?: number, timing?: string, events?: string }
const osu = ({ version = '普通', keys = 4, mode = 3, audio = 'audio.mp3', notes = 2, timing = '100,500,4,1,0,70,1,0', events = '' }: Options = {}) =>
  `osu file format v14\r\n\r\n[General]\r\nAudioFilename: ${audio}\r\nMode: ${mode}\r\n\r\n` +
  `[Metadata]\r\nTitle:Tetris\r\nTitleUnicode:テトリス\r\nArtist:Hiiragi\r\nArtistUnicode:柊\r\nCreator:AI\r\nVersion:${version}\r\n\r\n` +
  `[Difficulty]\r\nCircleSize:${keys}\r\n\r\n[Events]\r\n${events}\r\n\r\n[TimingPoints]\r\n${timing}\r\n\r\n[HitObjects]\r\n` +
  Array.from({ length: notes }, (_, i) => `64,192,${100 + i * 500},1,0,0:0:0:0:`).join('\r\n')

describe('openZip', () => {
  it('讀出壓縮與未壓縮的檔案', async () => {
    const files = openZip(zip({ 'a.txt': '甲', '資料夾\\乙.txt': '乙'.repeat(100) }))
    expect([...files.keys()]).toEqual(['a.txt', '資料夾/乙.txt'])
    const read = async (name: string) => new TextDecoder().decode(await files.get(name)!())
    expect(await read('a.txt')).toBe('甲')
    expect(await read('資料夾/乙.txt')).toBe('乙'.repeat(100))
  })
  it('拒絕不是 zip 的檔案', () => {
    expect(() => openZip(new Uint8Array(100).buffer)).toThrow('不是 .osz')
    expect(() => openZip(new ArrayBuffer(3))).toThrow('不是 .osz')
  })
})

describe('readOsz', () => {
  it('讀出封面，不分大小寫，也接受檔名裡的逗號', async () => {
    const { songs } = await readOsz(zip({
      'a.osu': osu({ events: '//Background\r\n0,0,"Cover, 1.JPG",0,0' }), 'audio.mp3': '音樂', 'cover, 1.jpg': '圖片',
    }))
    expect(songs[0].song.cover?.type).toBe('image/jpeg')
    expect(await songs[0].song.cover!.text()).toBe('圖片')
  })
  it('沒有封面、找不到圖片或不是圖片時照樣匯入', async () => {
    for (const events of ['', '0,0,"missing.jpg",0,0', '0,0,"audio.mp3",0,0']) {
      const { songs } = await readOsz(zip({ 'a.osu': osu({ events }), 'audio.mp3': '音樂' }))
      expect(songs[0].song).not.toHaveProperty('cover')
    }
  })
  it('讀出歌名與各難度，由簡單排到困難', async () => {
    const { songs, skipped } = await readOsz(zip({
      'hard.osu': osu({ version: '困難', notes: 9 }), 'normal.osu': osu(), 'audio.mp3': '音樂',
    }))
    expect(skipped).toEqual([])
    expect(songs).toHaveLength(1)
    const { song, files } = songs[0]
    expect(song).toMatchObject({ title: 'テトリス', artist: '柊', audio: 'audio.mp3', offset: 20, imported: true })
    expect(song.charts.map((c) => [c.label, c.notes, c.bpm])).toEqual([['普通', 2, '120'], ['困難', 9, '120']])
    expect(await files['audio.mp3'].text()).toBe('音樂')
    expect(await files['hard.osu'].text()).toContain('Version:困難')
  })
  it('略過其他模式與鍵數，並說明原因', async () => {
    const { songs, skipped } = await readOsz(zip({
      'a.osu': osu(), 'b.osu': osu({ version: '七鍵', keys: 7 }), 'c.osu': osu({ version: '圈圈', mode: 0 }), 'audio.mp3': '',
    }))
    expect(songs[0].song.charts).toHaveLength(1)
    expect(skipped).toHaveLength(2)
    expect(skipped[0]).toContain('七鍵')
    expect(skipped[1]).toContain('不是 osu!mania')
  })
  it('音檔名稱大小寫不同也找得到', async () => {
    const { songs } = await readOsz(zip({ 'a.osu': osu({ audio: 'Audio.MP3' }), 'audio.mp3': '' }))
    expect(songs[0].song.audio).toBe('audio.mp3')
  })
  it('找不到音檔時不匯入', async () => {
    const { songs, skipped } = await readOsz(zip({ 'a.osu': osu() }))
    expect(songs).toEqual([])
    expect(skipped[0]).toContain('找不到音樂')
  })
  it('不同音檔拆成不同歌曲', async () => {
    const { songs } = await readOsz(zip({ 'a.osu': osu(), 'b.osu': osu({ audio: 'b.mp3' }), 'audio.mp3': '', 'b.mp3': '' }))
    expect(new Set(songs.map((s) => s.song.id)).size).toBe(2)
  })
  it('變速歌曲顯示 BPM 範圍', async () => {
    const { songs } = await readOsz(zip({
      'a.osu': osu({ timing: '0,500,4,1,0,70,1,0\r\n4000,333.3333,4,1,0,70,1,0' }), 'audio.mp3': '',
    }))
    expect(songs[0].song.charts[0].bpm).toBe('120～180')
  })
  it('沒有譜面時丟出錯誤', async () => {
    await expect(readOsz(zip({ 'audio.mp3': '' }))).rejects.toThrow('沒有譜面')
  })
})
