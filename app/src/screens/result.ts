import type { ChartMeta, Song } from '../app'
import { t } from '../i18n'
import type { Summary } from '../judge'
import { cover } from '../theme/art'
import { button, h, home, show, signed } from '../ui'
import { showGame } from './game'

export interface Result {
  /** 從歌曲的第幾毫秒開始玩，再玩一次時沿用。 */
  from: number
  summary: Summary
  autoplay: boolean
  /** 打擊誤差的平均值；沒有打中任何音符時為 null。 */
  meanDelta: number | null
}

const rank = (accuracy: number, misses: number): string => {
  if (accuracy === 1) return 'SS'
  if (accuracy >= 0.95 && misses === 0) return 'S'
  if (accuracy >= 0.9) return 'A'
  if (accuracy >= 0.8) return 'B'
  return accuracy >= 0.7 ? 'C' : 'D'
}

const stat = (label: string, value: string | number): HTMLElement =>
  h('div', { className: 'stat' }, h('span', { textContent: label }), h('b', { textContent: String(value) }))

export function showResult(song: Song, chart: ChartMeta, { from, summary, autoplay, meanDelta }: Result): void {
  const { counts } = summary
  const tendency = meanDelta === null || Math.abs(meanDelta) < 10 ? '' : meanDelta > 0 ? t.result.late : t.result.early
  const url = song.cover ? URL.createObjectURL(song.cover) : null
  show(h('main', { className: 'screen result' },
    url !== null && cover(url).node,
    h('h2', { className: 'title', textContent: song.title }),
    h('p', { className: 'muted', textContent: `${chart.label}${autoplay ? `・${t.result.autoplay}` : ''}` }),
    h('div', { className: 'rank glitch', textContent: rank(summary.accuracy, counts.miss) }),
    h('div', { className: 'score', textContent: summary.score.toLocaleString() }),
    h('div', { className: 'stats pixel' },
      stat(t.result.accuracy, `${(summary.accuracy * 100).toFixed(2)}%`),
      stat(t.result.maxCombo, summary.maxCombo),
      stat('Perfect', counts.perfect),
      stat('Great', counts.great),
      stat('Good', counts.good),
      stat('Miss', counts.miss),
      meanDelta !== null && !autoplay && stat(t.result.meanError, signed(meanDelta) + tendency)),
    h('div', { className: 'row' },
      button(t.result.again, 'primary', () => void showGame(song, chart, from)),
      button(home.label, 'secondary', home.show))), () => {
    if (url !== null) URL.revokeObjectURL(url)
  })
}
