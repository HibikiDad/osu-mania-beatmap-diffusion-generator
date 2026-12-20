/**
 * 把 performance.now() 的時間軸換算成「此刻喇叭正在播放的 AudioContext 時間」。
 * 觸控事件的 timeStamp 也在 performance 時間軸上，所以可以直接換算成歌曲時間。
 */
export class OutputClock {
  private offset: number | null = null

  constructor(private readonly ctx: AudioContext) {}

  /** 每幀呼叫一次。回報值會有幾毫秒抖動，所以用平滑追蹤；差太多才直接跳過去。 */
  sync(): void {
    const sample = this.sample()
    if (this.offset === null || Math.abs(sample - this.offset) > 30) this.offset = sample
    else this.offset += (sample - this.offset) * 0.05
  }

  reset(): void {
    this.offset = null
  }

  /** 回傳毫秒。 */
  contextTimeAt(perfTime: number): number {
    if (this.offset === null) this.sync()
    return perfTime + this.offset!
  }

  private sample(): number {
    const { contextTime, performanceTime } = this.ctx.getOutputTimestamp?.() ?? {}
    if (contextTime && performanceTime) return contextTime * 1000 - performanceTime
    return (this.ctx.currentTime - (this.ctx.outputLatency || 0)) * 1000 - performance.now()
  }
}
