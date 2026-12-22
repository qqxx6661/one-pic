import { useState } from 'react'
import { ChevronDown, ChevronRight, Folder, Images, Inbox, Search } from 'lucide-react'
import { arrange, inside, leafName, plan, type Role, type Roles } from './demoTree'
import type { FolderInfo } from './Folders'
import { simulation } from './operations'

type Report = ReturnType<typeof plan>
type TreeProps = {
  root: FolderInfo
  roles: Roles
  labels: Map<string, string>
  report: Report
  onChange: (next: Roles) => void
}

// Share the same indentation, folding and search for scope and filing rules.
function Branches({
  root,
  report,
  render,
  tools,
}: {
  root: FolderInfo
  report: Report
  render: (path: string, name: string) => React.ReactNode
  tools?: React.ReactNode
}) {
  const [query, search] = useState('')
  const [folded, set] = useState<Set<string>>(new Set())
  const filter = query.toLowerCase().trim()
  const name = (path: string) => leafName(path) || root.name
  const matches = (path: string) => name(path).toLowerCase().includes(filter)
  const paths = [...report.rows.keys()].filter(matches)
  function row(path: string, depth: number): React.ReactNode {
    if (filter && !paths.some((p) => inside(p, path))) return null
    const node = report.rows.get(path)!
    const open = !!filter || !folded.has(path)
    return (
      <div key={path}>
        <div
          className="branchLine"
          style={{ paddingInlineStart: 'calc(' + Math.min(depth, 6) + ' * var(--indent))' }}
        >
          {node.children.length ? (
            <button
              className="branchToggle"
              aria-expanded={open}
              disabled={!!filter}
              aria-label={(open ? '收起' : '展开') + name(path)}
              onClick={() => {
                const next = new Set(folded)
                if (open) next.add(path)
                else next.delete(path)
                set(next)
              }}
            >
              <ChevronRight size={16} />
            </button>
          ) : (
            <span className="branchToggle" />
          )}
          {render(path, name(path))}
        </div>
        {open && node.children.map((c) => row(c, depth + 1))}
      </div>
    )
  }
  return (
    <div className="branchList">
      <div className="branchBar">
        <label>
          <Search size={15} />
          <input
            type="search"
            placeholder="搜索目录"
            aria-label="搜索目录"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
        </label>
        {filter ? <button onClick={() => search('')}>清除筛选</button> : tools}
      </div>
      {report.roots.map((path) => row(path, 0))}
      {!paths.length && <p>没有符合条件的目录。</p>}
    </div>
  )
}

export function FolderScope({
  root,
  range,
  single,
  select,
}: {
  root: FolderInfo
  range: string[]
  single: boolean
  select: (next: string[]) => void
}) {
  const demo = simulation!
  const report = plan(demo.trees[+root.id].roles, demo.folderFiles(root.id))
  return (
    <Branches
      root={root}
      report={report}
      render={(path, title) => {
        const current = range.includes(path)
        return (
          <label className="branchScope">
            <input
              type={single ? 'radio' : 'checkbox'}
              name="scope"
              checked={current}
              onChange={() => {
                if (single) select([path])
                else if (current) select(range.filter((p) => p !== path))
                else select([...range.filter((p) => !inside(p, path) && !inside(path, p)), path])
              }}
            />
            <span>
              {title}
              {!path ? '（整个文件夹）' : ''}
            </span>
            <small>
              {!current && range.some((p) => inside(path, p)) ? '已包含 · ' : ''}
              {report.rows.get(path)!.ids.length} 项
            </small>
          </label>
        )
      }}
    />
  )
}

export function DemoFolderTree({ root, report, roles, labels, onChange }: TreeProps) {
  const presets = (
    <label className="mountSelect">
      <select
        aria-label="批量设置"
        value=""
        onChange={(e) => {
          const preset = e.target.value
          if (preset === 'children' || preset === 'auto' || preset === 'inbox')
            onChange(arrange(roles, report, report.roots, preset))
        }}
      >
        <option value="" disabled>
          批量设置
        </option>
        <option value="children">一级子目录各建相册</option>
        <option value="auto">有影像的目录各建相册</option>
        <option value="inbox">全部设为待整理</option>
      </select>
      <ChevronDown size={14} />
    </label>
  )
  return (
    <>
      <p className="mountHint">子目录默认跟随上级。单独指定后，影像只归入最近的相册。</p>
      <Branches
        root={root}
        report={report}
        tools={presets}
        render={(path, title) => {
          const row = report.rows.get(path)!
          const base = report.roots.includes(path)
          const target =
            row.album === null ? '待整理' : labels.get(row.album)?.trim() || leafName(row.album) || root.name
          const Icon = row.role === 'album' ? Images : row.role === 'inbox' ? Inbox : Folder
          return (
            <>
              <Icon size={16} className="branchIcon" data-role={row.role} />
              <span className="branchName" title={path || title}>
                {title}
                <small>
                  {row.ids.length} 项
                  {row.role === 'album'
                    ? (target === title ? '' : ' · 「' + target + '」') +
                      ' · 收录 ' +
                      report.albums.get(path)!.length +
                      ' 项'
                    : !base && row.role === 'inherit'
                      ? ' · ' + target
                      : ''}
                </small>
              </span>
              <label className="mountSelect">
                <select
                  aria-label={title + '的归属'}
                  value={base && row.role === 'inherit' ? 'inbox' : row.role}
                  onChange={(e) => onChange({ ...roles, [path]: e.target.value as Role })}
                >
                  {!base && <option value="inherit">跟随上级</option>}
                  <option value="album">相册</option>
                  <option value="inbox">待整理</option>
                </select>
                <ChevronDown size={14} />
              </label>
            </>
          )
        }}
      />
    </>
  )
}
