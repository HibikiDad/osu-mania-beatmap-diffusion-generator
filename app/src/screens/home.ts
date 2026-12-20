import { t } from '../i18n'
import { button } from '../ui'
import { showCalibrate } from './calibrate'
import { showSelect } from './select'
import { showSettings } from './settings'
import { showTitle } from './title'

/** 手機版的主畫面。 */
export function showHome(): void {
  showTitle({
    subtitle: 'AI BEATMAP PLAYER',
    choices: [
      button(t.play, 'lit', () => void showSelect()),
      button(t.calibration, '', showCalibrate),
      button(t.title.playSettings, '', () => showSettings()),
    ],
    showHome,
  })
}
