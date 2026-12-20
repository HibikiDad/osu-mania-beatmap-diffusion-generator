export function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = sorted.length >> 1
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

/** 校正節拍的間隔，也是能分辨的延遲總範圍。 */
export const BEAT_MS = 900
/**
 * 可測量的最小延遲。有些手機回報的輸出延遲過大，校正值會是很大的負值；
 * 藍牙則可能是很大的正值，所以兩邊都要留空間。
 */
export const MIN_LATENCY_MS = -360
export const MAX_LATENCY_MS = MIN_LATENCY_MS + BEAT_MS

/** 把點擊時間換算成離節拍多遠，結果介於 MIN_LATENCY_MS 與 MAX_LATENCY_MS。 */
export function foldDelay(time: number): number {
  return ((((time - MIN_LATENCY_MS) % BEAT_MS) + BEAT_MS) % BEAT_MS) + MIN_LATENCY_MS
}
