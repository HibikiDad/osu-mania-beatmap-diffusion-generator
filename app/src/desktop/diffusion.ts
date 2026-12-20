import { LANES } from '../chart'
import { LANE_COLORS } from '../theme/palette'
import { h } from '../ui'
import { getImage, type SongState } from './api'

/** 每一欄放幾列，是小節長度（48 列）的倍數。 */
const COLUMN_ROWS = 192
const BAR_ROWS = 48
const MIN_COLUMN_WIDTH = 22
const GAP = 2
const EMPTY = [12, 10, 26]
const NOTE = LANE_COLORS.map((color) => [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16)))
const HOLD = NOTE.map((c) => c.map((v, i) => v * 0.5 + EMPTY[i] * 0.5))

/**
 * 把模型正在處理的圖畫出來。data 是 3 個類別（空、點按、長按）各 [列, 4 軌]，0～255。
 * 整首歌切成很多欄：由左到右、每欄由下往上，和遊玩時音符的方向一致。
 */
export function drawImage(canvas: HTMLCanvasElement, data: Uint8Array): void {
  const rows = data.length / (3 * LANES)
  const most = Math.max(1, Math.floor(canvas.clientWidth / MIN_COLUMN_WIDTH))
  const perColumn = Math.max(COLUMN_ROWS, Math.ceil(rows / most / BAR_ROWS) * BAR_ROWS)
  const columns = Math.max(1, Math.ceil(rows / perColumn))
  const width = columns * (LANES + GAP) - GAP
  const image = new ImageData(width, perColumn)
  const size = rows * LANES
  for (let i = 0; i < size; i++) {
    const row = Math.floor(i / LANES)
    const lane = i % LANES
    const column = Math.floor(row / perColumn)
    const at = ((perColumn - 1 - (row % perColumn)) * width + column * (LANES + GAP) + lane) * 4
    const [empty, note, hold] = [data[i], data[size + i], data[2 * size + i]]
    const total = empty + note + hold || 1
    for (let c = 0; c < 3; c++) {
      image.data[at + c] = (EMPTY[c] * empty + NOTE[lane][c] * note + HOLD[lane][c] * hold) / total
    }
    image.data[at + 3] = 255
  }
  // 先放大整數倍，縮放到畫面寬度時每一列才會一樣粗
  canvas.width = width * 6
  canvas.height = perColumn * 4
  const source = new OffscreenCanvas(width, perColumn)
  source.getContext('2d')!.putImageData(image, 0, 0)
  const ctx = canvas.getContext('2d')!
  ctx.imageSmoothingEnabled = false
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height)
}

/** 顯示一首歌某個難度的圖，有新版本時自動更新。 */
export class DiffusionView {
  readonly canvas = h('canvas', { className: 'diffusion' })
  private readonly observer = new ResizeObserver(() => this.draw())
  private drawn = { level: -1, version: -1, data: new Uint8Array() }
  private wanted: { id: string, level: number, version: number } | null = null
  private fetching = false

  constructor() {
    this.observer.observe(this.canvas)
  }

  dispose(): void {
    this.observer.disconnect()
    this.wanted = null
  }

  show(song: SongState, level: number): void {
    const image = song.images.find((x) => x.level === level)
    this.wanted = image ? { id: song.id, level, version: image.version } : null
    if (!image) this.drawn = { level: -1, version: -1, data: new Uint8Array() }
    this.canvas.style.visibility = image ? '' : 'hidden'
    void this.fetch()
  }

  private async fetch(): Promise<void> {
    if (this.fetching) return
    this.fetching = true
    while (this.wanted && (this.wanted.level !== this.drawn.level || this.wanted.version !== this.drawn.version)) {
      const { id, level, version } = this.wanted
      // 讀取失敗代表這首歌剛被移除或重新開始生成，等下一次狀態更新
      const data = await getImage(id, level).catch(() => new Uint8Array())
      this.drawn = { level, version, data }
      this.draw()
    }
    this.fetching = false
  }

  private draw(): void {
    if (this.drawn.data.length > 0 && this.canvas.clientWidth > 0) drawImage(this.canvas, this.drawn.data)
  }
}
