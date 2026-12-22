import { useState } from 'react'
import { ChevronDown, Folder, Search } from 'lucide-react'
import { flatDirectories, inside, leafName, plan, type Roles } from './demoTree'
import type { FolderInfo } from './Folders'
import { simulation } from './operations'

type Report = ReturnType<typeof plan>

function DirectorySearch({ query, search }: { query: string; search: (text: string) => void }) {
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
  const [query, search] = useState('')
  const report = plan(demo.trees[+root.id].roles, demo.folderFiles(root.id))
  const rows = [...report.rows.values()].filter((row) =>
    demo.pathFor(root, row.path).toLowerCase().includes(query.trim().toLowerCase()),
  )
  return (
    <div className="branchList">
      <div className="branchBar">
        <DirectorySearch query={query} search={search} />
      </div>
      {rows.map(({ path, ids }) => {
        const current = range.includes(path)
        return (
          <label key={path} className="branchScope branchLine">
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
            <span>{path || root.name + '（整个文件夹）'}</span>
            <small>
              {!current && range.some((p) => inside(path, p)) ? '已包含 · ' : ''}
              {ids.length} 项
            </small>
          </label>
        )
      })}
      {!rows.length && <p>没有符合条件的目录。</p>}
    </div>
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
  const demo = simulation!
  const tree = demo.trees[+root.id]
  const filter = query.trim().toLowerCase()
  const all = flatDirectories(report, tree.roles[''] === 'album')
  const rows = all.filter((row) => demo.pathFor(root, row.path).toLowerCase().includes(filter))
  return (
    <>
      <p className="mountHint">每行只设置本层影像，子文件夹单独选择。相册名可在下一步修改。</p>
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
                  if (action === 'auto' && !row.direct.length) continue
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
              <option value="inbox">设为待整理</option>
            </select>
            <ChevronDown size={14} />
          </label>
        </div>
        <div className="flatList">
          {rows.map(({ path, direct, role }) => {
            const name = leafName(path) || root.name
            const existing = tree.roles[path] === 'album' || tree.labels.has(path)
            const label = labels.get(path)?.trim() || name
            return (
              <div key={path} className="branchLine">
                <Folder size={17} className="branchIcon" data-role={role} />
                <div className="branchName">
                  <strong>
                    {name}
                    {!path ? '（根目录）' : ''}
                  </strong>
                  <span>{direct.length} 项</span>
                  <small>{demo.pathFor(root, path)}</small>
                  {(existing || role === 'album') && (
                    <small className="flatTitle">
                      {role === 'album' ? '对应相册' : '可关联'} · {label}
                    </small>
                  )}
                </div>
                <div className="flatChoice" role="group" aria-label={(path || root.name) + '的归属'}>
                  <button
                    aria-pressed={role === 'inbox'}
                    onClick={() => onChange({ ...roles, [path]: 'inbox' })}
                  >
                    待整理
                  </button>
                  <button
                    aria-pressed={role === 'album'}
                    onClick={() => onChange({ ...roles, [path]: 'album' })}
                  >
                    {existing ? '关联相册' : '新建相册'}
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
