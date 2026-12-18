import { useState } from 'react'
import { CalendarDays, X } from 'lucide-react'

export type Selection = { kind?: 'photo' | 'live' | 'video'; from?: string; to?: string; mount?: string }
type Folders = { id: string; name: string; mode: string | null }[]
const kinds = { photo: '照片', live: '实况照片', video: '视频' }
function day(d: Date) {
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, '0'),
    String(d.getDate()).padStart(2, '0'),
  ].join('-')
}

export function ActiveFilters({
  value,
  folders,
  reset,
}: {
  value: Selection
  folders: Folders
  reset: () => void
}) {
  const { from, to, kind, mount } = value
  const date =
    from === to ? from : from && to ? from + ' 至 ' + to : from ? from + ' 起' : to ? '截至 ' + to : null
  return (
    <div className="activeFilters">
      {kind && <span>{kinds[kind]}</span>}
      {mount && <span>{folders.find((f) => f.id === mount)?.name ?? '已移除的目录'}</span>}
      {date && (
        <span>
          <CalendarDays size={14} />
          {date}
        </span>
      )}
      <button onClick={reset}>
        <X size={15} />
        清除筛选
      </button>
    </div>
  )
}
export function GalleryFilters({
  value,
  folders,
  videos,
  apply,
}: {
  value: Selection
  folders: Folders
  videos: boolean
  apply: (s: Selection) => void
}) {
  const [draft, set] = useState(value)
  const { from, to } = draft
  const today = new Date()
  const year = today.getFullYear()
  const options = folders.filter((f) => f.mode)
  const ranges = [
    ['近 30 天', day(new Date(year, today.getMonth(), today.getDate() - 29)), day(today)],
    ['今年', year + '-01-01', year + '-12-31'],
    ['去年', year - 1 + '-01-01', year - 1 + '-12-31'],
  ]
  return (
    <form
      className="filterForm"
      onSubmit={(e) => {
        e.preventDefault()
        apply(Object.fromEntries(Object.entries(draft).filter(([, v]) => v)))
      }}
    >
      {!videos && (
        <fieldset>
          <legend>媒体类型</legend>
          <div className="choices">
            <button
              type="button"
              aria-pressed={!draft.kind}
              onClick={() => set({ ...draft, kind: undefined })}
            >
              全部
            </button>
            {(Object.keys(kinds) as (keyof typeof kinds)[]).map((kind) => (
              <button
                type="button"
                key={kind}
                aria-pressed={draft.kind === kind}
                onClick={() => set({ ...draft, kind })}
              >
                {kinds[kind]}
              </button>
            ))}
          </div>
        </fieldset>
      )}
      <fieldset>
        <legend>时间范围</legend>
        <div className="choices">
          {ranges.map(([label, start, end]) => (
            <button
              type="button"
              key={label}
              aria-pressed={from === start && to === end}
              onClick={() => set({ ...draft, from: start, to: end })}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="dateFields">
          <label>
            开始日期
            <input
              type="date"
              className="field"
              value={from ?? ''}
              max={to || '9999-12-31'}
              onChange={(e) => set({ ...draft, from: e.target.value })}
            />
          </label>
          <label>
            结束日期
            <input
              type="date"
              className="field"
              value={to ?? ''}
              min={from}
              max="9999-12-31"
              onChange={(e) => set({ ...draft, to: e.target.value })}
            />
          </label>
        </div>
        <p>
          {from && to && from > to
            ? '结束日期应晚于或等于开始日期。'
            : '按拍摄日期筛选，缺失时使用文件修改日期。'}
        </p>
      </fieldset>
      {options.length > 1 && (
        <label>
          图库目录
          <select
            className="field"
            value={draft.mount ?? ''}
            onChange={(e) => set({ ...draft, mount: e.target.value })}
          >
            <option value="">全部目录</option>
            {options.map((f) => (
              <option value={f.id} key={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="dialogButtons">
        <button type="button" className="soft" onClick={() => set({})}>
          重置
        </button>
        <button className="primary" disabled={!!from && !!to && from > to}>
          应用筛选
        </button>
      </div>
    </form>
  )
}
