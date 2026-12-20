import { t } from '../i18n'
import { showSettings } from '../screens/settings'
import { showTitle } from '../screens/title'
import { meter } from '../theme/art'
import { button, h } from '../ui'
import { isBusy } from './api'
import { blip } from './hover'
import { showPlay } from './play'
import { deviceText, drop, onChange, reload, store } from './store'
import { addFiles, showStudio } from './studio'

export function showHome(): void {
  const progress = h('small')
  const make = button(t.studio.title, '', () => showStudio())
  make.append(progress)
  const bar = meter(14)
  const footer = h('footer', { className: 'muted' })

  function update(): void {
    const { songs, notice } = store.state
    const busy = songs.filter(isBusy)
    const current = busy.find((s) => s.status === 'generating')
    bar.node.classList.toggle('idle', !current)
    bar.set(current?.progress ?? 0)
    progress.textContent = current ? `${Math.round(current.progress * 100)}%` : busy.length > 0 ? t.app.busy : ''
    const device = deviceText()
    footer.textContent = device.bad ? device.text
      : current ? t.app.generating(current.title, busy.length - 1) : notice || device.text
    footer.classList.toggle('bad', device.bad)
  }

  const stop = onChange(update)
  showTitle({
    subtitle: 'BEATMAP GENERATOR',
    choices: [button(t.play, '', () => showPlay()), make, button(t.title.playSettings, '', () => showSettings(true))],
    showHome,
    wide: { top: bar.node, bottom: footer, onMove: blip },
    onLanguage: reload,
    onLeave: () => {
      stop()
      drop.accept = null
    },
  })
  drop.accept = (files) => {
    showStudio()
    void addFiles(files)
  }
  update()
}
