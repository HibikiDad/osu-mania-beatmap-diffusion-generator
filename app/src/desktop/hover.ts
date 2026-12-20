import { getEngine } from '../app'
import { settings } from '../settings'

/** 滑鼠移入的短促提示音。瀏覽器還不允許發聲時不會響。 */
export const blip = (): void => getEngine().blip(settings.uiVolume, [880, 1320], 0.018, 0.06)

/** 滑鼠所在的可操作物件。標籤和它的輸入欄算同一個。 */
function controlAt(target: EventTarget | null): Element | null {
  if (!(target instanceof Element)) return null
  const control = target.closest('label') ?? target.closest('button, summary, input')
  if (!control || control.matches(':disabled') || control.querySelector('input:disabled')) return null
  // 遊玩中不響，暫停選單可以
  return control.closest('.game') && !control.closest('.overlay') ? null : control
}

/** 滑鼠移到按鈕、滑桿等物件上時發聲。只用一個全域監聽，新增的按鈕不必另外設定。 */
export function enableHoverSound(): void {
  let current: Element | null = null
  let x = -1
  let y = -1
  const move = (event: PointerEvent): void => { [x, y] = [event.clientX, event.clientY] }

  document.addEventListener('pointerover', (event) => {
    const control = event.pointerType === 'mouse' ? controlAt(event.target) : null
    if (control && control !== current) {
      // 生成中的清單會一直重建、換畫面時按鈕會出現在游標下，這些都不是使用者把滑鼠移過去
      const box = control.getBoundingClientRect()
      const already = x >= box.left && x < box.right && y >= box.top && y < box.bottom
      if (!already) blip()
    }
    current = control
    move(event)
  })
  document.addEventListener('pointermove', move)
  document.documentElement.addEventListener('pointerleave', () => {
    current = null
    x = y = -1
  })

  // 瀏覽器要先有點擊或按鍵才允許發聲；獨立視窗一開始就可以（見 model/gui/main.py）
  const unlock = (): void => void getEngine().unlock()
  window.addEventListener('pointerdown', unlock, { once: true })
  window.addEventListener('keydown', unlock, { once: true })
}
