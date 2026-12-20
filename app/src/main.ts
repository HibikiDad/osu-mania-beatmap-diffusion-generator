import './style.css'
import { enablePressSound } from './press'
import { showHome } from './screens/home'
import { loadFonts } from './theme/palette'
import { backAction, home } from './ui'

/** 由 MainActivity.java 在按下返回鍵時呼叫；回傳 false 代表要離開 app。 */
Object.assign(window, {
  appBack(): boolean {
    const back = backAction()
    if (back === null) return false
    if (back) back()
    else home.show()
    return true
  },
})

enablePressSound()
// 遊玩畫面用 Canvas 寫字，字型要先載入
void loadFonts().then(showHome)
