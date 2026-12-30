import { useState } from 'react'
import { ChevronDown, Folder, Search } from 'lucide-react'
import { plan, type Roles } from './demoTree'
import { type Folder as FolderInfo, treeFor, canWrite, pathFor } from './directoryModel'

type Report = ReturnType<typeof plan>

export function DirectorySearch({ query, search }: { query: string; search: (text: string) => void }) {
  return (
    <label>
      <Search size={15} />
      <input
        type="search"
        placeholder="搜索文件夹或路径"
        aria-label="搜索目录"
        value={query}
        onChange={(e) => search(e.target.value)}
      />
    </label>
  )
}

export function FlatFolders({
  root,
  report,
  roles,
  labels,
  onChange,
}: {
  root: FolderInfo
  roles: Roles
  labels: Map<string, string>
  report: Report
  onChange: (next: Roles) => void
}) {
  const [query, search] = useState('')
  const tree = treeFor(root)
  const filter = query.trim().toLowerCase()
  const all = [...report.rows.values()]
  const rows = all.filter((row) => pathFor(root, row.path).toLowerCase().includes(filter))
  return (
    <>
      <p className="mountHint">已平铺为 {all.length} 个独立文件夹。每行只包含本层影像，可以逐行调整。</p>
      <div className="branchList">
        <div className="branchBar">
          <DirectorySearch query={query} search={search} />
          <label className="mountSelect">
            <select
              aria-label="批量设置"
              disabled={!rows.length}
              value=""
              onChange={(e) => {
                const action = e.target.value
                const next = { ...roles }
                for (const row of rows) {
                  if (action === 'inbox' && !canWrite(root, row.path)) continue
                  if (action === 'auto' && !(row.count ?? row.direct.length)) continue
                  next[row.path] = action === 'inbox' ? 'inbox' : 'album'
                }
                onChange(next)
              }}
            >
              <option value="" disabled>
                {filter ? '设置匹配项' : '批量设置'} · {rows.length}
              </option>
              <option value="album">分别设为相册</option>
              <option value="auto">仅将有影像的设为相册</option>
              {root.allowWrite && <option value="inbox">设为待整理</option>}
            </select>
            <ChevronDown size={14} />
          </label>
        </div>
        <div className="flatList">
          {rows.map(({ path, direct, role, count }) => {
            const qualified = path
              ? [root.name, ...path.split('/').filter(Boolean)].join(' - ').slice(0, 100)
              : root.name
            const existing = tree.roles[path] === 'album' || tree.labels.has(path)
            const label = labels.get(path)?.trim() || qualified
            return (
              <div key={path} className="branchLine">
                <Folder size={17} className="branchIcon" data-role={role} />
                <div className="branchName">
                  <strong>
                    {qualified}
                    {!path ? '（根目录）' : ''}
                  </strong>
                  <span>{count ?? direct.length} 项</span>
                  <small>
                    {pathFor(root, path)}
                    {!canWrite(root, path) && ' · 只读'}
                  </small>
                  {(existing || role === 'album') && (
                    <small className="flatTitle">
                      {role === 'album' ? '对应相册' : '可关联'} · {label}
                    </small>
                  )}
                </div>
                <div className="flatChoice" role="group" aria-label={(path || root.name) + '的归属'}>
                  <button
                    disabled={!canWrite(root, path)}
                    aria-pressed={role === 'inbox'}
                    onClick={() => onChange({ ...roles, [path]: 'inbox' })}
                  >
                    待整理
                  </button>
                  <button
                    aria-pressed={role === 'album'}
                    onClick={() => onChange({ ...roles, [path]: 'album' })}
                  >
                    完整相册
                  </button>
                </div>
              </div>
            )
          })}
          {!rows.length && <p>没有符合条件的目录。</p>}
        </div>
      </div>
    </>
  )
}
