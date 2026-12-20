import { language, t, TABLES, type Language } from '../i18n'
import type { Messages } from '../locales/zh'
import { button, h, slider } from '../ui'
import { setOutput, type GenerateRequest } from './api'
import { fold } from './fold'
import { fail, store } from './store'

const KEY = 'desktop-generate'
const MAX_LEVELS = 4

interface Options {
  levels: GenerateRequest['levels']
  hold: number
  /** null 代表依裝置決定。 */
  steps: number | null
  /** 難度的預設名稱是哪個語言。 */
  language: Language
}

const DEFAULTS: Options = {
  levels: [{ name: TABLES['zh-Hant'].generate.normal, density: 4.5 }, { name: TABLES['zh-Hant'].generate.hard, density: 6.5 }],
  hold: 0.15,
  steps: null,
  language: 'zh-Hant',
}

function load(): Options {
  try {
    return { ...structuredClone(DEFAULTS), ...JSON.parse(localStorage.getItem(KEY) ?? '{}') }
  } catch {
    return structuredClone(DEFAULTS)
  }
}
const options = load()

const presetNames = ({ generate }: Messages): string[] =>
  [generate.normal, generate.hard, ...Array.from({ length: MAX_LEVELS }, (_, i) => generate.level(i + 1))]

/** 切換語言後，把預設的難度名稱換成目前的語言；使用者自己取的名稱不變。 */
function localize(): void {
  const before = presetNames(TABLES[options.language] ?? TABLES['zh-Hant'])
  const after = presetNames(t)
  for (const level of options.levels) level.name = after[before.indexOf(level.name)] ?? level.name
  options.language = language
}

/** 沒有指定種子就每次隨機，所以再按一次就會得到另一張譜面。 */
export function requestFor(seed: number | null = null): GenerateRequest {
  localize()
  return {
    levels: options.levels,
    hold: options.hold,
    steps: options.steps ?? store.state.defaultSteps ?? 50,
    seed: seed ?? Math.floor(Math.random() * 1_000_000),
  }
}

async function chooseOutput(): Promise<void> {
  if (store.state.canChoose) {
    await setOutput({ choose: true })
    return
  }
  const path = prompt(t.generate.askFolder, store.state.output)?.trim()
  if (path) await setOutput({ path })
}

/** 「生成設定」：密度、長按比例、種子、步數與輸出位置，所有歌曲共用。 */
export class OptionsFold {
  readonly node: HTMLDetailsElement
  private readonly seedInput = h('input', { type: 'number', min: '0', step: '1', placeholder: t.generate.random })
  private readonly note = h('span', { className: 'muted' })
  private readonly content = h('div', { className: 'advanced' })
  private readonly path = h('code')
  private readonly change = button(t.generate.change, 'secondary', () => void chooseOutput().catch(fail))
  private readonly reset = button(t.generate.resetFolder, 'secondary', () => void setOutput({ reset: true }).catch(fail))

  constructor() {
    localize()
    this.node = fold(t.generate.title, this.note, this.content,
      h('div', { className: 'where' }, h('span', { textContent: t.generate.folder }), this.path, this.change, this.reset))
    // 剛開啟程式時還不知道裝置，展開時才產生
    this.node.ontoggle = () => { if (this.node.open) this.render() }
    this.summarize()
    this.sync()
  }

  /** 沒有填就是 null。 */
  get seed(): number | null {
    return this.seedInput.value === '' ? null : Math.max(0, Math.floor(Number(this.seedInput.value)))
  }

  sync(): void {
    const { output, defaultOutput, songs } = store.state
    this.path.textContent = output
    this.reset.hidden = defaultOutput
    const busy = songs.some((s) => s.status === 'wait-generate' || s.status === 'generating')
    this.change.disabled = this.reset.disabled = busy
    this.change.title = busy ? t.generate.folderBusy : ''
  }

  private save(): void {
    localStorage.setItem(KEY, JSON.stringify(options))
    this.summarize()
  }

  private summarize(): void {
    this.note.textContent = [...options.levels.map((l) => `${l.name} ${l.density.toFixed(1)}`),
      t.generate.holdSummary(Math.round(options.hold * 100))].join('・')
  }

  private render(): void {
    const suggested = store.state.defaultSteps ?? 50
    const change = (apply: () => void) => () => {
      apply()
      this.save()
      this.render()
    }
    const levels = options.levels.map((level, i) => {
      const name = h('input', { type: 'text', value: level.name, maxLength: 40, ariaLabel: t.generate.levelName })
      name.onchange = change(() => { level.name = name.value.trim() || t.generate.level(i + 1) })
      const remove = button('✕', 'index', change(() => { options.levels.splice(i, 1) }))
      remove.ariaLabel = t.generate.removeLevel(level.name)
      remove.hidden = options.levels.length === 1
      return h('div', { className: 'level' }, name,
        slider(t.generate.density, 4.5, 7, 0.1, level.density, (v) => t.generate.perSecond(v.toFixed(1)), (v) => {
          level.density = v
          this.save()
        }), remove)
    })
    const add = button(t.generate.addLevel, 'small', change(() => {
      options.levels.push({ name: t.generate.level(options.levels.length + 1), density: 5.5 })
    }))
    add.hidden = options.levels.length >= MAX_LEVELS
    this.content.replaceChildren(
      ...levels, add,
      slider(t.generate.hold, 0, 0.6, 0.05, options.hold, (v) => `${Math.round(v * 100)}%`, (v) => {
        options.hold = v
        this.save()
      }),
      slider(t.generate.steps, 8, 100, 1, options.steps ?? suggested,
        (v) => t.generate.stepCount(v, v === suggested), (v) => {
          options.steps = v === suggested ? null : v
          this.save()
        }),
      h('label', { className: 'seed' }, h('span', { textContent: t.generate.seed }), this.seedInput,
        h('span', { className: 'muted', textContent: t.generate.seedNote })),
      button(t.generate.reset, 'small', change(() => {
        Object.assign(options, structuredClone(DEFAULTS))
        localize()
        this.seedInput.value = ''
      })))
  }
}
