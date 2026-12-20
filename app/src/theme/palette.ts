/** 音符、波形格線與擴散畫面共用的軌道顏色：外側青、內側粉紫。 */
export const LANE_COLORS = ['#5fe0e0', '#f27cf2', '#f27cf2', '#5fe0e0']
export const PIXEL_FONT = '"Press Start 2P", "Cubic 11", system-ui, sans-serif'

/** canvas 不會自己觸發字型下載，要先載入才畫得出來。 */
export const loadFonts = (): Promise<unknown> =>
  Promise.allSettled([document.fonts.load('22px "Press Start 2P"', 'A0'), document.fonts.load('22px "Cubic 11"', '太早')])
