import { MAX_LATENCY_MS, MIN_LATENCY_MS } from '../calibration'
import { t } from '../i18n'
import { saveSettings, settings, type Settings } from '../settings'
import cubic from '../theme/fonts/Cubic_11-OFL.txt?raw'
import pressStart from '../theme/fonts/PressStart2P-OFL.txt?raw'
import { button, h, home, show, signed, slider } from '../ui'
import { showCalibrate } from './calibrate'

type Key<T> = { [K in keyof Settings]: Settings[K] extends T ? K : never }[keyof Settings]

const range = (label: string, key: Key<number>, min: number, max: number, step: number, format: (v: number) => string) =>
  slider(label, min, max, step, settings[key], format, (v) => {
    settings[key] = v
    saveSettings()
  })

const toggle = (label: string, key: Key<boolean>): HTMLElement => {
  const input = h('input', { type: 'checkbox', checked: settings[key] })
  input.onchange = () => {
    settings[key] = input.checked
    saveSettings()
  }
  return h('label', { className: 'field toggle' }, h('span', { textContent: label }), input)
}

/** 電腦版由按鈕決定是否自動演奏，不顯示那個選項。 */
export function showSettings(desktop = false): void {
  const percent = (v: number) => `${Math.round(v * 100)}%`
  const volume = (v: number) => (v === 0 ? t.options.off : percent(v))
  show(h('main', { className: 'screen' },
    h('header', {}, h('h1', { textContent: t.settings }), button(t.done, 'ghost', home.show)),
    range(t.options.speed, 'speed', 2, 12, 0.5, String),
    range(t.options.lineHeight, 'lineHeight', 0.12, 0.35, 0.01, percent),
    range(t.options.perfect, 'perfectMs', 40, 120, 10, (v) => `±${v} ms`),
    range(t.options.tail, 'tailMs', 100, 500, 10, (v) => `${v} ms`),
    range(t.options.music, 'musicVolume', 0, 1, 0.05, percent),
    range(t.options.sfx, 'sfxVolume', 0, 1, 0.05, volume),
    range(t.options.ui, 'uiVolume', 0, 1, 0.05, volume),
    range(t.options.latency, 'latencyMs', MIN_LATENCY_MS, MAX_LATENCY_MS, 1, signed),
    button(t.options.measure, 'secondary', showCalibrate),
    toggle(t.options.perspective, 'perspective'),
    !desktop && toggle(t.options.autoplay, 'autoplay'),
    toggle(t.options.debug, 'debug'),
    h('details', { className: 'licenses' },
      h('summary', { textContent: t.options.licenses }),
      h('p', { className: 'muted', textContent: t.options.licenseNote }),
      h('pre', { textContent: cubic }),
      h('pre', { textContent: pressStart }))))
}
