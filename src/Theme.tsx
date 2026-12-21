import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { Check, Monitor, Moon, Sun } from 'lucide-react'
import { read, save, showcase } from './library'

const options = [
  ['auto', '跟随系统', Monitor],
  ['light', '日间', Sun],
  ['dark', '夜间', Moon],
] as const
type Choice = (typeof options)[number][0]
const system = matchMedia('(prefers-color-scheme: dark)')
const saved = showcase ? new URLSearchParams(location.search).get('theme') : read<string>('theme', 'auto')
const initial = options.find(([key]) => key === saved)?.[0] ?? 'auto'
const Theme = createContext<{ choice: Choice; change: (value: Choice) => void }>({
  choice: initial,
  change: () => {},
})

function paint(choice: Choice) {
  const dark = choice === 'auto' ? system.matches : choice === 'dark'
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#191a18' : '#faf9f5')
}
paint(initial)

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [choice, set] = useState<Choice>(initial)
  useEffect(() => {
    if (choice !== 'auto') return
    const update = () => paint('auto')
    update()
    system.addEventListener('change', update)
    return () => system.removeEventListener('change', update)
  }, [choice])
  function change(value: Choice) {
    paint(value)
    set(value)
    if (showcase) {
      // Public demos have no access to browser storage. Keep shared deep links usable.
      const url = new URL(location.href)
      if (value === 'auto') url.searchParams.delete('theme')
      else url.searchParams.set('theme', value)
      history.replaceState(history.state, '', url)
    } else save('theme', value)
  }
  return <Theme.Provider value={{ choice, change }}>{children}</Theme.Provider>
}

export function ThemeMenu() {
  const { choice, change } = useContext(Theme)
  const [open, toggle] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const [, label, Icon] = options.find(([value]) => value === choice)!
  useEffect(() => {
    if (!open) return
    const outside = (e: Event) => {
      if (!root.current?.contains(e.target as Node)) toggle(false)
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        toggle(false)
        trigger.current?.focus()
      }
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    document.addEventListener('keydown', key, true)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
      document.removeEventListener('keydown', key, true)
    }
  }, [open])
  return (
    <div className="themeMenu" ref={root}>
      <button
        ref={trigger}
        type="button"
        title={'外观 · ' + label}
        aria-label={'外观 · ' + label}
        aria-expanded={open}
        onClick={() => toggle(!open)}
      >
        <Icon size={19} />
      </button>
      {open && (
        <div className="themeChoices" role="group" aria-label="外观">
          {options.map(([value, text, Glyph]) => (
            <button
              type="button"
              key={value}
              aria-pressed={value === choice}
              onClick={() => {
                change(value)
                toggle(false)
                trigger.current?.focus()
              }}
            >
              <Glyph size={16} />
              {text}
              {choice === value && <Check size={15} />}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
