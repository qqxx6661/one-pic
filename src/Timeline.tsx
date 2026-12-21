import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { CalendarDays } from 'lucide-react'
import type { Month } from './Catalog'

export function localMonths(items: { date: string }[]) {
  const counts = new Map<string, number>()
  for (const { date } of items) {
    const month = date.slice(0, 7)
    counts.set(month, (counts.get(month) ?? 0) + 1)
  }
  return Array.from(counts, ([month, count]) => ({ month, count }))
}
export function monthName(month: string) {
  return month.slice(0, 4) + '年' + Number(month.slice(5)) + '月'
}

export function Timeline({
  months,
  jump,
  loaded,
}: {
  months: Month[]
  jump: (month: string) => void
  loaded: number
}) {
  const [active, mark] = useState(months[0].month)
  const [hover, preview] = useState<number>()
  const rail = useRef<HTMLDivElement>(null)
  const [height, resize] = useState(400)
  useEffect(() => {
    const node = rail.current!
    const observer = new ResizeObserver(() => resize(node.clientHeight))
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    const days = document.querySelectorAll<HTMLElement>('.day[data-month]')
    const header = document.querySelector('header')!
    let frame = 0
    function update() {
      frame = 0
      const edge = header.offsetHeight + 48
      let lo = 0,
        hi = days.length
      while (lo < hi) {
        const mid = (lo + hi) >> 1
        if (days[mid].getBoundingClientRect().top <= edge) lo = mid + 1
        else hi = mid
      }
      const end =
        window.scrollY > 0 && window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 1
      const day = days[end ? days.length - 1 : Math.max(0, lo - 1)]
      if (day) mark(day.dataset.month!)
    }
    const scroll = () => {
      if (!frame) frame = requestAnimationFrame(update)
    }
    update()
    window.addEventListener('scroll', scroll)
    window.addEventListener('resize', scroll)
    return () => {
      window.removeEventListener('scroll', scroll)
      window.removeEventListener('resize', scroll)
      cancelAnimationFrame(frame)
    }
  }, [months, loaded])
  const current = Math.max(
    0,
    months.findIndex((m) => m.month === active),
  )
  const last = months.length - 1
  const position = (i: number) => ({ top: (100 * i) / last + '%' })
  const indexAt = (e: PointerEvent<HTMLDivElement>) => {
    const bounds = e.currentTarget.getBoundingClientRect()
    return Math.max(0, Math.min(last, Math.round(((e.clientY - bounds.top) / bounds.height) * last)))
  }
  const focus = hover ?? current
  let label = -Infinity
  return (
    <aside className="timeline" aria-label="时间轴">
      <label title="按年月跳转">
        <CalendarDays size={17} />
        <select aria-label="按年月跳转" value={months[current].month} onChange={(e) => jump(e.target.value)}>
          {months.map(({ month, count }) => (
            <option key={month} value={month}>
              {monthName(month)} · {count} 项
            </option>
          ))}
        </select>
      </label>
      <div
        className="timeRail"
        style={{ maxHeight: 'min(55vh, ' + Math.min(months.length * 62, 620) + 'px)' }}
        ref={rail}
        aria-hidden="true"
        onPointerDown={(e) => {
          if (e.button !== 0) return
          e.currentTarget.setPointerCapture(e.pointerId)
          preview(indexAt(e))
        }}
        onPointerMove={(e) => preview(indexAt(e))}
        onPointerLeave={(e) => {
          if (!e.currentTarget.hasPointerCapture(e.pointerId)) preview(undefined)
        }}
        onPointerCancel={() => preview(undefined)}
        onPointerUp={(e) => {
          if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
          preview(undefined)
          jump(months[indexAt(e)].month)
        }}
      >
        {months.map(({ month }, i) => {
          const year = month.slice(0, 4)
          const first = year !== months[i - 1]?.month.slice(0, 4)
          const y = (i * height) / last
          const show = first && y - label > 24
          if (show) label = y
          return (
            <span key={month} style={position(i)} className={i === focus ? 'selected' : ''}>
              {show && <b>{year}</b>}
              {!first && height / last > 28 && <em>{Number(month.slice(5))}月</em>}
            </span>
          )
        })}
        {hover !== undefined && months[hover] && (
          <output style={position(hover)}>
            {monthName(months[hover].month)} · {months[hover].count} 项
          </output>
        )}
      </div>
    </aside>
  )
}
