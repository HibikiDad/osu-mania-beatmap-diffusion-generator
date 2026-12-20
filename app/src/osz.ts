import type { ChartMeta, Song } from './app'
import { parseOsu, tempoText, type Chart } from './chart'
import { t } from './i18n'
import { zh } from './locales/zh'
import { openZip } from './zip'

/** osu! 譜面的時間比實際起音早約 20 ms，和 model/features.py 的 OSU_EARLY_MS 相同。 */
const OSU_OFFSET_MS = 20

export interface ImportedSong {
  song: Song
  /** 檔名 → 內容，包含音樂與各難度的 .osu。 */
  files: Record<string, Blob>
}

export interface ImportResult {
  songs: ImportedSong[]
  /** 略過的難度與原因。 */
  skipped: string[]
}

/** 變速歌曲顯示範圍。 */
export const bpmText = ({ timing }: Chart): string => tempoText(timing.map((point) => 60000 / point.beatLength))

const MIME: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' }

const folderOf = (file: string): string => file.slice(0, file.lastIndexOf('/') + 1)

/** 讀取 .osz。一般只有一首歌；不同難度使用不同音檔時會拆成多首。 */
export async function readOsz(data: ArrayBuffer): Promise<ImportResult> {
  const zip = openZip(data)
  // osu! 在 Windows 上不分大小寫，檔名常常對不起來
  const names = new Map([...zip.keys()].map((name) => [name.toLowerCase(), name]))
  /** 找出和譜面放在同一個資料夾的檔案。 */
  const find = (osu: string, file: string): string | undefined =>
    names.get((folderOf(osu) + file.replaceAll('\\', '/')).toLowerCase())
  const skipped: string[] = []
  const groups = new Map<string, { file: string, text: string, chart: Chart }[]>()
  const osuFiles = [...zip.keys()].filter((name) => name.toLowerCase().endsWith('.osu'))
  if (osuFiles.length === 0) throw new Error(t.file.noCharts)

  for (const file of osuFiles) {
    const text = new TextDecoder().decode(await zip.get(file)!())
    try {
      const chart = parseOsu(text)
      if (chart.notes.length === 0) throw new Error(t.file.noNotes)
      const audio = find(file, chart.audioFile)
      if (!audio) throw new Error(t.file.noAudio(chart.audioFile))
      groups.set(audio, [...(groups.get(audio) ?? []), { file, text, chart }])
    } catch (error) {
      const version = /^Version:(.*)$/m.exec(text)?.[1].trim() || file
      skipped.push(t.file.reason(version, error instanceof Error ? error.message : String(error)))
    }
  }

  const songs: ImportedSong[] = []
  for (const [audio, entries] of groups) {
    entries.sort((a, b) => a.chart.notes.length - b.chart.notes.length)
    const { title, artist, creator } = entries[0].chart
    const files: Record<string, Blob> = { [audio]: new Blob([await zip.get(audio)!()]) }
    const image = entries.map((e) => e.chart.image && find(e.file, e.chart.image)).find(Boolean)
    const type = image && MIME[image.slice(image.lastIndexOf('.') + 1).toLowerCase()]
    const cover = image && type ? await zip.get(image)!().then((data) => new Blob([data], { type })).catch(() => undefined) : undefined
    for (const { file, text } of entries) files[file] = new Blob([text])
    songs.push({
      files,
      song: {
        // 重新匯入同一首歌時會取代舊的
        id: `osz:${artist}|${title}|${creator}|${audio}`,
        // 這三個佔位文字顯示時由 localSong 換成目前的語言
        title: title || zh.untitled,
        artist: artist || zh.unknown,
        audio,
        offset: OSU_OFFSET_MS,
        imported: true,
        ...(cover && { cover }),
        charts: entries.map(({ file, chart }): ChartMeta => ({
          id: file, label: chart.version || zh.chart, file, notes: chart.notes.length, bpm: bpmText(chart),
        })),
      },
    })
  }
  return { songs, skipped }
}
