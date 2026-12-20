import { enterFullscreen, getEngine, type ChartMeta, type Song } from '../app'
import { Autoplay } from '../autoplay'
import { barTimes, LANES, notesFrom, parseOsu, shift, type Chart } from '../chart'
import { t } from '../i18n'
import { LaneInput } from '../input'
import { Judge, type HitEvent } from '../judge'
import { loadFile } from '../library'
import { pressSound } from '../press'
import { Renderer } from '../render'
import { approachMs, saveSettings, settings } from '../settings'
import { button, h, home, show, signed, slider } from '../ui'
import { showResult } from './result'

const LEAD_IN_MS = 2000
const OUTRO_MS = 1500

async function loadChart(song: Song, meta: ChartMeta): Promise<Chart> {
  return parseOsu(new TextDecoder().decode(await loadFile(song, meta.file)))
}

export async function showGame(song: Song, meta: ChartMeta, from = 0): Promise<void> {
  // 音訊與全螢幕都必須直接在點擊事件裡啟動
  const engine = getEngine()
  const unlocked = engine.unlock()
  void enterFullscreen()

  const loading = h('main', { className: 'screen center' }, h('p', { textContent: t.game.loading(song.title) }))
  let cancelled = false
  show(loading, () => { cancelled = true })
  try {
    const [chart, music] = await Promise.all([loadChart(song, meta), loadFile(song, song.audio).then((data) => engine.decode(data)), unlocked])
    if (cancelled) return
    // 把每首歌的微調直接加到譜面上，之後所有時間都和音樂位置相同
    const shifted = shift(chart, song.offset + (settings.songOffsets[song.id] ?? 0))
    runGame(song, meta, from, from > 0 ? { ...shifted, notes: notesFrom(shifted.notes, from) } : shifted, music)
  } catch (error) {
    if (cancelled) return
    loading.replaceChildren(
      h('p', { textContent: t.game.failed(error instanceof Error ? error.message : String(error)) }),
      button(t.back(home.label), 'secondary', home.show))
  }
}

function runGame(song: Song, meta: ChartMeta, from: number, chart: Chart, music: AudioBuffer): void {
  const engine = getEngine()
  const { autoplay } = settings
  const judge = new Judge(chart.notes, settings.perfectMs, settings.tailMs)
  const lastTime = Math.max(...chart.notes.map((n) => n.end ?? n.time))
  const bars = barTimes(chart.timing, lastTime)

  const canvas = h('canvas')
  const overlay = h('div', { className: 'overlay', hidden: true })
  const pauseButton = button('Ⅱ', 'pause', pause)
  // 其他手指還按著時，瀏覽器不會產生 click，所以觸控要在按下時就處理
  pauseButton.onpointerdown = () => {
    pause()
    void pressSound()
  }
  pauseButton.dataset.quiet = ''
  pauseButton.ariaLabel = t.game.pause

  let state: 'playing' | 'paused' | 'countdown' = 'playing'
  let frame = 0
  let countdown = 0
  let lastFrameAt = 0
  let fps = 60
  let lastDelta: number | null = null
  const deltas: number[] = []
  const robot = new Autoplay(judge)

  /** 玩家聽到的位置，已扣除延遲校正。 */
  const songTime = (perfTime: number) => engine.position(perfTime) - settings.latencyMs

  function emit(event: HitEvent | null): void {
    if (!event) return
    renderer.effect(event, performance.now())
    if (event.delta !== null) {
      lastDelta = event.delta
      deltas.push(event.delta)
    }
  }

  /** 處理玩家造成的判定，打中時播放音效。 */
  function emitPlayed(events: HitEvent[]): void {
    if (settings.sfxVolume > 0 && events.some((e) => e.part === 'head' && e.grade !== 'miss')) engine.hit()
    events.forEach(emit)
  }

  const input = new LaneInput(canvas, {
    press(lane, perfTime, nearby) {
      if (state === 'playing' && !autoplay) emitPlayed(judge.press(lane, songTime(perfTime), nearby))
    },
    slide(lane, perfTime) {
      if (state === 'playing' && !autoplay) emitPlayed(judge.slide(lane, songTime(perfTime)))
    },
    release(lane, perfTime) {
      if (state === 'playing' && !autoplay) emit(judge.release(lane, songTime(perfTime)))
    },
  })

  function runAutoplay(now: number): void {
    const sounds = robot.sounds(engine.position(now))
    if (settings.sfxVolume > 0) sounds.forEach((at) => engine.scheduleHit(at))
    robot.advance(songTime(now), now).forEach(emit)
  }

  function tick(now: number): void {
    frame = requestAnimationFrame(tick)
    if (lastFrameAt) fps += (1000 / Math.max(1, now - lastFrameAt) - fps) * 0.05
    lastFrameAt = now
    engine.sync()
    const time = songTime(now)
    if (state === 'playing') {
      if (autoplay) runAutoplay(now)
      else emitPlayed(judge.update(time))
      if (time > lastTime + OUTRO_MS) return finish()
    }
    const { combo, score } = judge.summary()
    renderer.draw({
      time, now, notes: judge.notes, bars, combo, score,
      down: Array.from({ length: LANES }, (_, lane) => (autoplay ? robot.down(lane, now) : input.isDown(lane))),
      debug: settings.debug
        ? [`${Math.round(fps)} FPS`, t.game.touches(input.touches), t.game.error(lastDelta === null ? '—' : signed(lastDelta)),
          t.game.audioLatency(Math.round(engine.reportedLatency()))]
        : null,
    })
  }

  function finish(): void {
    const meanDelta = deltas.length ? deltas.reduce((a, b) => a + b, 0) / deltas.length : null
    showResult(song, meta, { from, summary: judge.summary(), autoplay, meanDelta })
  }

  function pause(): void {
    if (state === 'paused') return
    clearInterval(countdown)
    if (state === 'playing') {
      engine.stop()
      judge.suspendHolds(songTime(0))
      robot.resetSounds()
    }
    state = 'paused'
    pauseButton.hidden = true
    overlay.hidden = false
    overlay.replaceChildren(
      h('h2', { textContent: t.game.pause }),
      button(t.game.resume, 'primary', resume),
      button(t.game.restart, 'secondary', () => void showGame(song, meta, from)),
      button(t.back(home.label), 'secondary', home.show),
      slider(t.game.offset, -200, 200, 5, settings.songOffsets[song.id] ?? 0, signed, (v) => {
        settings.songOffsets[song.id] = v
        saveSettings()
      }),
      h('p', { className: 'muted', textContent: t.game.offsetNote }))
  }

  function resume(): void {
    void enterFullscreen()
    const unlocked = engine.unlock()
    state = 'countdown'
    let left = 3
    const number = h('div', { className: 'countdown', textContent: String(left) })
    overlay.replaceChildren(number)
    countdown = window.setInterval(async () => {
      left--
      if (left > 0) {
        number.textContent = String(left)
        return
      }
      clearInterval(countdown)
      await unlocked
      if (state !== 'countdown') return
      overlay.hidden = true
      pauseButton.hidden = false
      engine.play(music, engine.position(0))
      state = 'playing'
      // 倒數時已經把手指放回長按的軌道，就直接接續
      for (let lane = 0; lane < LANES; lane++) {
        if (judge.isHolding(lane) && (autoplay || input.isDown(lane))) judge.press(lane, songTime(0))
      }
    }, 1000)
  }

  const abort = new AbortController()
  const { signal } = abort
  document.addEventListener('visibilitychange', () => { if (document.hidden) pause() }, { signal })
  document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) pause() }, { signal })
  window.addEventListener('keydown', (e) => { if (e.code === 'Escape') pause() }, { signal })
  engine.onInterrupt = pause

  show(h('main', { className: 'game' }, canvas, pauseButton, overlay), () => {
    cancelAnimationFrame(frame)
    clearInterval(countdown)
    // 離開後，等待中的倒數不可以再開始播放
    state = 'paused'
    abort.abort()
    input.dispose()
    renderer.dispose()
    engine.onInterrupt = null
    engine.stop()
  }, () => {
    // 返回鍵：先暫停，已經暫停時才回首頁
    if (state === 'paused') home.show()
    else pause()
  })
  const renderer = new Renderer(canvas, {
    perspective: settings.perspective,
    lineHeight: settings.lineHeight,
    approach: approachMs(settings.speed),
  })
  engine.setVolume(settings.musicVolume, settings.sfxVolume)
  const start = chart.notes[0].time - LEAD_IN_MS
  engine.play(music, from > 0 ? start : Math.min(0, start))
  if (import.meta.env.DEV) Object.assign(window, { __game: { judge, engine, songTime, deltas, music } })
  frame = requestAnimationFrame(tick)
  if (document.hidden) pause()
}
