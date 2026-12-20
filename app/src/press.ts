import { getEngine } from './app'
import { settings } from './settings'

/** 按下按鈕的音效：三個往上的音，比滑鼠移入的低而長。 */
const NOTES = [523, 784, 1047]

/** 第一次按下時還沒解鎖，要等解鎖完成才有聲音。 */
export async function pressSound(): Promise<void> {
  if (settings.uiVolume === 0) return
  const engine = getEngine()
  if (engine.ctx.state !== 'running') await engine.unlock()
  engine.blip(settings.uiVolume, NOTES, 0.028, 0.13)
}

/**
 * 按下任何按鈕、摺疊標題或勾選框時發聲，手機與電腦版共用。只用一個全域監聽，新增的按鈕不必另外設定。
 * 用 click 而不是 pointerdown：觸控只有 click 能啟動音訊，滑動清單時也不會誤響。
 * 不該響的按鈕（例如跟著音樂點的）設 data-quiet。
 */
export function enablePressSound(): void {
  window.addEventListener('click', (event) => {
    if (!(event.target instanceof Element)) return
    // 點標籤文字會再產生一次勾選框的 click，所以只算勾選框那次
    const control = event.target.closest('button, summary, input[type=checkbox]')
    if (control && !control.matches('[data-quiet]')) void pressSound()
  })
}
