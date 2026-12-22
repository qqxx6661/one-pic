import { useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  ChevronRight,
  Check,
  ChevronDown,
  Folder,
  FolderOpen,
  Images,
  Inbox,
  LockKeyhole,
  PencilLine,
  RefreshCcw,
  Search,
  X,
} from 'lucide-react'
import { simulation } from './operations'
import { arrange, blocked, inside, leafName, parentPath, plan, type Role, type Preset } from './demoTree'
import type { FolderInfo } from './Folders'
import './demoTree.css'

type Props = {
  root: FolderInfo
  back: () => void
  range: () => void
  saved: () => void
}
const roles: Record<Role, string> = { album: '相册', inherit: '跟随上级', inbox: '待整理' }
const presets: Record<Preset, string> = {
  whole: '整体作为相册',
  children: '按一级子目录',
  auto: '智能识别',
  inbox: '全部待整理',
}
const hints: Record<Preset, string> = {
  whole: '每个已选目录各建一个相册，所有下级影像归入其中。',
  children: '每个一级子目录各建一个相册，本层散放的影像进入待整理。',
  auto: '有直接存放影像的目录各建一个相册，纯分类目录保留层级。',
  inbox: '取消所选范围内的相册归属，所有影像进入待整理。',
}
const modes = { ro: '只读', rw: '读写' } as const
export function DemoFolderTree({ root, back, range, saved }: Props) {
  const demo = simulation!
  const tree = demo.trees[Number(root.id)]
  const media = demo.items().filter((m) => m.filingMount === root.id)
  const files = Object.fromEntries(media.map((m) => [m.id, tree.files[m.id]]))
  const scope = root.selection!.map((c) => c.relative)
  const initial = demo.folderPlan(root.id)
  const [draft, set] = useState(tree.roles)
  const [mode, access] = useState(root.mode!)
  const [choice, pick] = useState(
    initial.rows.get(initial.roots[0])?.children.find((p) => initial.rows.get(p)?.role === 'album') ??
      initial.roots[0],
  )
  const [folds, fold] = useState<Set<string>>(new Set())
  const [zoom, focus] = useState<string | null>(null)
  const [query, search] = useState('')
  const [only, filter] = useState<'all' | 'album' | 'inbox'>('all')
  const [preset, mark] = useState<Preset>()
  const [applied, notice] = useState(false)
  const confirm = useRef<HTMLDialogElement>(null)
  const pane = useRef<HTMLDivElement>(null)
  const result = plan(draft, files, scope)
  const changed = mode !== root.mode || Object.keys(draft).some((path) => draft[path] !== tree.roles[path])
  const changedFiles = Object.values(files).filter(
    (path) => result.rows.get(path)?.album !== initial.rows.get(path)?.album,
  ).length
  const name = (path: string) => leafName(path) || root.name
  const crumbs = (path: string) => [...result.rows.keys()].filter((p) => inside(path, p))
  const searching = !!query.trim() || only !== 'all'
  const start = zoom === null ? result.roots : [zoom]
  const matched = (path: string) => {
    const row = result.rows.get(path)!
    return (
      (only === 'all' || (only === 'album' ? row.role === 'album' : row.pending > 0)) &&
      name(path).toLowerCase().includes(query.trim().toLowerCase())
    )
  }
  const show = new Set<string>()
  if (searching)
    for (const row of result.rows.values()) {
      if (matched(row.path)) for (const path of crumbs(row.path)) show.add(path)
    }
  const visible: string[] = []
  function visit(path: string) {
    if (searching && !show.has(path)) return
    visible.push(path)
    if (searching || !folds.has(path)) result.rows.get(path)!.children.forEach(visit)
  }
  start.forEach(visit)
  const picked =
    visible.includes(choice) && (!searching || matched(choice)) ? choice : (visible.find(matched) ?? start[0])
  const active = result.rows.get(picked)!
  const locked = mode === 'ro' || blocked(tree, picked)
  const origins = new Map<string | null, string[]>()
  for (const id of active.ids) {
    const album = result.rows.get(files[id])!.album
    origins.set(album, [...(origins.get(album) ?? []), id])
  }

  const allOpen = folds.size === 0
  const scopeNote =
    zoom !== null && (result.roots.length > 1 || zoom !== result.roots[0])
      ? '仅对「' + name(zoom) + '」及下级生效。'
      : ''
  function clearFilters() {
    search('')
    filter('all')
  }
  function jump(path: string | null) {
    focus(path)
    pick(path ?? result.roots[0])
    fold(new Set())
    clearFilters()
    mark(undefined)
    pane.current?.scrollTo(0, 0)
  }
  function update(next: typeof draft, kind?: Preset) {
    set(next)
    mark(kind)
    notice(false)
  }
  function batch(kind: Preset) {
    update(arrange(draft, result, start, kind), kind)
    pick(start[0])
    fold(new Set())
    pane.current?.scrollTo(0, 0)
  }
  function restore() {
    update(tree.roles)
    access(root.mode!)
    jump(null)
  }
  function leave(next: () => void) {
    if (!changed || window.confirm('放弃这次未应用的相册和权限设置？')) next()
  }
  function save() {
    if (!changed || (mode === 'rw' && !root.allowWrite)) return
    tree.roles = { ...draft }
    if (root.mode !== mode) demo.bind(root.id, root.selection!, mode)
    confirm.current?.close()
    mark(undefined)
    notice(true)
    saved()
  }
  const pendingWarning = mode === 'ro' && result.inbox.length > 0
  return (
    <section className="treeEditor" aria-label="目录与相册">
      <div className="treeBack">
        <button onClick={() => leave(back)}>
          <ArrowLeft size={16} />
          图库文件夹
        </button>
        <ChevronRight size={13} />
        相册归属
      </div>
      <div className="treeHeader">
        <div>
          <h1>{root.name}</h1>
          <button className="treeRange" onClick={() => leave(range)} title="修改扫描范围">
            {root.containerPath}
            {scope.length === 1 && scope[0]
              ? '/' + scope[0]
              : scope.length > 1
                ? ' · 已选 ' + scope.length + ' 个目录'
                : ''}
            <PencilLine size={13} />
            修改范围
          </button>
        </div>
        <div className="treeModes" role="group" aria-label="目录权限">
          {(['ro', 'rw'] as const).map((m) => (
            <button
              key={m}
              disabled={m === 'rw' && !root.allowWrite}
              aria-pressed={mode === m}
              onClick={() => {
                access(m)
                notice(false)
              }}
            >
              {m === 'ro' ? <LockKeyhole size={14} /> : <PencilLine size={14} />}
              {modes[m]}
            </button>
          ))}
        </div>
      </div>
      <div className="treePresets" role="group" aria-label="批量设置">
        <span>{scopeNote ? '局部设置' : '批量设置'}</span>
        {(Object.keys(presets) as Preset[]).map((p) => (
          <button
            key={p}
            disabled={searching}
            aria-pressed={preset === p}
            onClick={() => batch(p)}
            title={hints[p]}
          >
            {presets[p]}
          </button>
        ))}
      </div>
      <div className="treeNote" role="status">
        {searching ? (
          '筛选时可逐个设置目录。清除筛选后可批量设置。'
        ) : (
          <>
            {scopeNote}
            {preset ? hints[preset] : '目录项数含下级。每项影像只归入最近的相册。'}
          </>
        )}
      </div>
      <div className="treeColumns">
        <div className="treeList">
          <div className="treeFilter">
            <label>
              <Search size={16} />
              <input
                type="search"
                aria-label="搜索目录"
                placeholder="搜索目录"
                value={query}
                onChange={(e) => search(e.target.value)}
              />
            </label>
            <div className="treeSelect">
              <select
                aria-label="筛选目录"
                value={only}
                onChange={(e) => filter(e.target.value as typeof only)}
              >
                <option value="all">全部目录</option>
                <option value="album">只看相册</option>
                <option value="inbox">只看待整理</option>
              </select>
              <ChevronDown size={13} />
            </div>
            <button
              onClick={() =>
                searching
                  ? clearFilters()
                  : fold(
                      allOpen
                        ? new Set([...result.rows.keys()].filter((p) => !start.includes(p)))
                        : new Set(),
                    )
              }
            >
              {searching ? '清除筛选' : allOpen ? '收起全部' : '展开全部'}
            </button>
          </div>
          {zoom !== null && (
            <div className="treeZoom">
              <button onClick={() => jump(null)}>全部目录</button>
              {crumbs(zoom).map((path) => (
                <button key={path} onClick={() => jump(path)}>
                  <ChevronRight size={12} />
                  {name(path)}
                </button>
              ))}
            </div>
          )}
          <div className="treeRows" ref={pane}>
            {visible.map((path) => {
              const node = result.rows.get(path)!
              const depth = crumbs(path).length - (zoom === null ? 1 : crumbs(zoom).length)
              const expanded = searching || !folds.has(path)
              const Icon =
                node.role === 'album'
                  ? Images
                  : node.role === 'inbox'
                    ? Inbox
                    : expanded && node.children.length
                      ? FolderOpen
                      : Folder
              return (
                <div
                  className="treeLine"
                  key={path}
                  data-selected={picked === path}
                  data-role={node.role}
                  style={{ paddingInlineStart: 'calc(' + Math.min(depth, 6) + ' * var(--indent))' }}
                >
                  {node.children.length > 0 ? (
                    <button
                      className="treeExpand"
                      aria-label={(expanded ? '收起' : '展开') + name(path)}
                      aria-expanded={expanded}
                      disabled={searching}
                      onClick={() => {
                        const next = new Set(folds)
                        if (expanded) {
                          next.add(path)
                          if (inside(picked, path)) pick(path)
                        } else next.delete(path)
                        fold(next)
                      }}
                    >
                      <ChevronRight size={15} />
                    </button>
                  ) : (
                    <span className="treeExpand" />
                  )}
                  <button
                    className="treePick"
                    aria-pressed={picked === path}
                    onClick={() => {
                      if (searching && !matched(path)) {
                        clearFilters()
                        fold(new Set())
                      }
                      pick(path)
                    }}
                    title={[root.name, path].filter(Boolean).join(' / ')}
                  >
                    <Icon size={17} />
                    <span>{name(path)}</span>
                    <small>
                      {node.role === 'inherit'
                        ? result.roots.includes(path)
                          ? '普通目录'
                          : '跟随'
                        : roles[node.role]}
                    </small>
                    <span className="treeCount">{node.ids.length}</span>
                  </button>
                </div>
              )
            })}
            {!visible.length && <div className="noPaths">没有符合条件的目录</div>}
          </div>
        </div>
        {visible.length > 0 && (
          <div className="treeInspector">
            <div className="treeCrumb">
              {crumbs(picked)
                .slice(0, -1)
                .map((path) => (
                  <button key={path} onClick={() => jump(path)}>
                    {name(path)}
                    <ChevronRight size={12} />
                  </button>
                ))}
              {!crumbs(picked).slice(0, -1).length && '当前目录'}
            </div>
            <div className="treeTitle">
              <h2>{name(picked)}</h2>
              {!!active.children.length && zoom !== picked && (
                <button onClick={() => jump(picked)}>
                  只看此处
                  <ArrowRight size={14} />
                </button>
              )}
            </div>
            <div className="treeRoles" role="group" aria-label="当前目录归属">
              {(Object.keys(roles) as Role[]).map((role) => (
                <button
                  key={role}
                  aria-pressed={active.role === role}
                  onClick={() => update({ ...draft, [picked]: role })}
                >
                  {role === 'inherit' && result.roots.includes(picked) ? '普通目录' : roles[role]}
                </button>
              ))}
            </div>
            <p>
              {active.role === 'album'
                ? '此相册收录 ' + result.albums.get(picked)!.length + ' 项，子相册和待整理中的影像单独计算。'
                : active.role === 'inbox'
                  ? '从这里停止继承。下级仍可独立设为相册。'
                  : active.album !== null
                    ? '本层影像跟随「' + name(active.album) + '」。'
                    : '当前没有可继承的相册，本层影像进入待整理。'}
            </p>
            {!!active.children.length && (
              <button
                className="treeBatchChild"
                onClick={() => {
                  const next = { ...draft }
                  for (const child of active.children) next[child] = 'album'
                  update(next)
                  fold((old) => {
                    const n = new Set(old)
                    n.delete(picked)
                    return n
                  })
                }}
              >
                将 {active.children.length} 个直接子目录设为相册
              </button>
            )}
            <div className="treePreview" aria-live="polite">
              <div className="treePreviewTitle">
                <strong>归属预览</strong>
                <span>
                  本层 {active.direct.length} 项 · 含子目录共 {active.ids.length} 项
                </span>
              </div>
              {[...origins].map(([target, ids]) => (
                <div className="treeGroup" key={target === null ? 'pending' : 'album/' + target}>
                  <div className="treePhotos">
                    {ids.slice(0, 3).map((id) => {
                      const m = media.find((m) => m.id === id)!
                      return <img key={id} src={m.poster} alt={m.title} title={m.title} />
                    })}
                  </div>
                  <span>{target === null ? '待整理' : name(target)}</span>
                  <small>{ids.length} 项</small>
                </div>
              ))}
              {!active.ids.length && <p>这个目录里还没有影像。</p>}
            </div>
            {locked && (
              <p className="treeCaution">
                <LockKeyhole size={14} />
                {!root.allowWrite ? '来源仅允许读取。' : mode === 'rw' ? '此目录受单独的只读保护。' : ''}
                只读时可设置相册，不能移动或删除原件。
              </p>
            )}
          </div>
        )}
      </div>
      <div className="treeFoot">
        <div className="treeTotals" role="status">
          <strong>{result.albums.size} 个相册</strong>
          <span>已整理 {result.total - result.inbox.length} 项</span>
          <span>待整理 {result.inbox.length} 项</span>
        </div>
        {applied ? (
          <div className="treeApplied" role="status">
            <Check size={16} />
            已更新示例图库 <a href="#albums">查看相册</a>
            <a href="#inbox">前往待整理</a>
          </div>
        ) : (
          <div className="treeActions">
            <button className="treeReset" disabled={!changed} onClick={restore}>
              <RefreshCcw size={14} />
              还原
            </button>
            <button className="primary" disabled={!changed} onClick={() => confirm.current?.showModal()}>
              应用设置
            </button>
          </div>
        )}
      </div>
      <dialog ref={confirm} className="treeConfirm" aria-labelledby="tree-confirm-title">
        <button className="icon" aria-label="关闭" onClick={() => confirm.current?.close()}>
          <X size={18} />
        </button>
        <h2 id="tree-confirm-title">确认相册归属</h2>
        <p>
          「{root.name}」将设为{modes[mode]}。{changedFiles} 项影像更改归属，磁盘原件保持原位。
        </p>
        <p>
          {result.albums.size} 个相册 · 已整理 {result.total - result.inbox.length} 项 · 待整理{' '}
          {result.inbox.length} 项
        </p>
        {pendingWarning && (
          <p className="treeCaution">
            仍可浏览和收藏这 {result.inbox.length} 项待整理影像。逐张移入相册前，需要来源和目标都可写。
          </p>
        )}
        {root.mode === 'ro' && mode === 'rw' && (
          <p className="treeCaution">开启读写后，移动和删除操作会影响原件。</p>
        )}
        <div className="treeActions">
          <button className="soft" onClick={() => confirm.current?.close()}>
            返回修改
          </button>
          <button className="primary" onClick={save}>
            {pendingWarning ? '继续只读' : '确认应用'}
          </button>
        </div>
      </dialog>
    </section>
  )
}
