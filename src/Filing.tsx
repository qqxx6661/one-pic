import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Archive,
  BookmarkCheck,
  Calendar,
  Check,
  FolderUp,
  Heart,
  Inbox,
  Undo2,
  Trash2,
  ArrowRight,
  Plus,
  Folder,
  Upload,
  Lock,
  LockOpen,
  ChevronDown,
  Layers,
  LayoutList,
  Smartphone,
} from 'lucide-react'
import { read, save, showcase, type Media } from './library'
import { Poster } from './Previews'
import { blocked, leafName } from './demoTree'
import { simulation } from './operations'
import type { CompletedFolder } from './demo'
import './filing.css'

function defaultDeviceFolder() {
  if (showcase) return '手机备份'
  const existing = read<string>('device-folder', '')
  if (existing) return existing
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : ''
  const label = /iPhone/i.test(ua)
    ? 'iPhone'
    : /iPad/i.test(ua)
      ? 'iPad'
      : /Android/i.test(ua)
        ? 'Android'
        : /Macintosh|Mac OS/i.test(ua)
          ? 'Mac'
          : /Windows/i.test(ua)
            ? 'Windows'
            : '设备'
  const tag = Math.floor(Math.random() * 0x10000)
    .toString(16)
    .padStart(4, '0')
  const name = label + '-' + tag
  save('device-folder', name)
  return name
}

function monthPrefix(date?: string) {
  const m = date?.match(/^(\d{4})-(\d{2})/)
  return m ? m[1] + m[2] + '-' : ''
}

type Place = {
  context?: string
  id: string
  name: string
  writable: boolean
  managed?: boolean
  mode?: 'rw' | 'ro'
  canEnable?: boolean
  base?: string
  relative?: string
  mount?: string
  source?: string
  owner?: string
}
type Source = { id: string; name: string; count: number; canPromote?: boolean }
type State = {
  sources?: Source[]
  remaining?: number
  folders: Place[]
  spaces: Place[]
  albums: Place[]
  count: number
}
type Command = {
  action: string
  id?: string
  name?: string
  base?: string
  owner?: string
  token?: string
  mode?: string
  previous?: string
  confirmWrite?: boolean
  ids?: string[]
  media?: string
  album?: string
  location?: string
  version?: string
  confirm?: string
  items?: { media: string; version?: string; location?: string }[]
  source?: string
  lock?: boolean
  peer?: boolean
}
const empty: State = { folders: [], spaces: [], albums: [], count: 0 }
// Group the demo inbox by the actual source directory. The server inbox
// is paginated and must not be filtered client-side.
function sourceOf(id: string) {
  const demo = simulation!
  const mount = demo.mountOf(id)
  const path = demo.trees[+mount].files[id]
  return mount + '/' + path
}
function sourceName(key: string) {
  const i = key.indexOf('/')
  return leafName(key.slice(i + 1)) || simulation!.folders[Number(key.slice(0, i))].name
}
function demoLocations(spaces: Place[], albums: Place[]): State {
  const demo = simulation!
  const folders = demo.folders.flatMap((f) =>
    f.mode
      ? (f.selection ?? []).map((c) => ({
          id: 'root:' + f.id + '/' + c.relative,
          mount: f.id,
          relative: c.relative,
          name: [f.name, c.relative].filter(Boolean).join(' / '),
          writable: f.mode === 'rw' && !blocked(demo.trees[+f.id], c.relative),
        }))
      : [],
  )
  return {
    folders,
    albums,
    count: 0,
    spaces: spaces.flatMap((p) => {
      const f = folders.find((f) => p.mount === f.mount && p.relative === f.relative)
      if (!f) return []
      const writable = f.writable && !blocked(demo.trees[+f.mount], p.relative!)
      return [{ ...p, writable, mode: writable ? ('rw' as const) : ('ro' as const), canEnable: f.writable }]
    }),
  }
}
async function post(data: object, path = 'filing', part?: Blob) {
  if (showcase) throw Error('公开演示只使用示例照片')
  const r = await fetch('/api/v1/' + path, {
    method: 'POST',
    headers: part
      ? { 'Content-Type': 'application/octet-stream', ...data }
      : { 'Content-Type': 'application/json' },
    body: part ?? JSON.stringify(data),
  })
  const result = await r.json().catch(() => ({}))
  if (!r.ok) throw Error(result.error || '操作未完成，请检查权限和连接')
  return result
}
function error(e: unknown) {
  return e instanceof Error ? e.message : '操作未完成，请重试'
}
function compatible(item: Media, p: Place) {
  return !item.filingMount || (item.filingMount === p.mount && (item.filingOwner || '') === (p.owner || ''))
}
export function useFiling(active: boolean, inbox: boolean, refresh: () => void, toast: (s: string) => void) {
  const [saved, set] = useState<State>(
    showcase
      ? {
          ...empty,
          spaces: [
            {
              id: 'phone',
              name: '手机备份',
              relative: '手机备份',
              mount: '0',
              source: '镰仓的夏天',
              writable: true,
            },
          ],
        }
      : empty,
  )
  const layout = simulation?.layout()
  const state = layout ? demoLocations(saved.spaces, layout.albums) : saved
  const [items, show] = useState<Media[]>([])
  const [undo, remember] = useState<string[]>([])
  const [waiting, wait] = useState(false)
  const lock = useRef(false),
    ticket = useRef(0)
  const [source, setSource] = useState('')
  const [batchLimit, setBatchLimit] = useState(24)
  const [completed, setCompleted] = useState<
    CompletedFolder & { source?: string; token?: string; revision?: string }
  >()
  // Leaving the prompt is the default choice. Keeping a folder needs no write.
  function selectSource(id: string) {
    setCompleted(undefined)
    if (!showcase && source !== id) show([])
    setSource(id)
  }
  const diskMoves = useRef(new Map<string, string>())
  const [queue, order] = useState(['s0', 's2', 's4', 's5'])
  const groups: Record<string, string> = layout?.groups ?? {}
  const history = useRef(new Map<string, { id: string; from: string; to: string }>())
  const pending = new Set(layout?.pending)
  const ordered = [...new Set([...queue, ...pending])].filter((id) => pending.has(id))
  const sample = simulation?.items() ?? []
  const visible = ordered.flatMap((id) => sample.filter((m) => m.id === id))
  const matches = (id: string) => !source || source === sourceOf(id)
  const filtered = source ? visible.filter((m) => matches(m.id)) : visible
  const counts = new Map<string, number>()
  for (const m of visible) {
    const id = sourceOf(m.id)
    counts.set(id, (counts.get(id) ?? 0) + 1)
  }
  const sources: Source[] = showcase
    ? [
        { id: '', name: '全部来源', count: visible.length },
        ...[...counts].map(([id, count]) => ({ id, count, name: sourceName(id) })),
      ]
    : []
  const names = new Map<string, number>()
  for (const opt of sources) {
    if (opt.id) names.set(opt.name, (names.get(opt.name) ?? 0) + 1)
  }
  for (const opt of sources) {
    if (!opt.id || names.get(opt.name) === 1) continue
    const i = opt.id.indexOf('/')
    opt.name = simulation!.pathFor(simulation!.folders[+opt.id.slice(0, i)], opt.id.slice(i + 1))
  }
  // Filter by the original directory. The file has already moved to the destination.
  const undoSource = completed?.source ?? (completed ? completed.mount + '/' + completed.path : source)
  const lastMove = undo.find((token) => {
    if (!simulation) return !undoSource || diskMoves.current.get(token) === undoSource
    const move = history.current.get(token)
    return move && (!undoSource || undoSource === simulation.mountOf(move.id) + '/' + move.from)
  })
  async function finishFolder(choice: 'keep' | 'remove') {
    if (!completed || lock.current) return
    const { mount, path, name } = completed
    if (choice === 'keep') {
      selectSource('')
      toast('已保留「' + name + '」，新影像会继续加入待整理')
      return
    }
    if (!simulation) {
      lock.current = true
      wait(true)
      try {
        await post({
          action: 'removeEmpty',
          mount,
          path,
          token: completed.token,
          revision: completed.revision,
        })
        remember(undo.filter((token) => diskMoves.current.get(token) !== completed.source))
        refresh()
        toast('已移出「' + name + '」，文件和相册均已保留')
      } catch (e) {
        toast(error(e))
      } finally {
        lock.current = false
        wait(false)
        selectSource('')
        void load('')
      }
      return
    }
    selectSource('')
    if (!simulation.removeCompleted(completed)) {
      toast('文件夹内容或归属已变化，未移出图库')
      return
    }
    // Undo must never put originals back into a detached folder.
    for (const [token, move] of history.current) {
      if (move.from === path && simulation.mountOf(move.id) === mount) history.current.delete(token)
    }
    remember(undo.filter((token) => history.current.has(token)))
    refresh()
    toast('已移出「' + name + '」，磁盘文件和已归档的影像均已保留')
  }
  function rulesChanged() {
    history.current.clear()
    diskMoves.current.clear()
    remember([])
    selectSource('')
    refresh()
  }
  async function load(selected = source, limit = batchLimit) {
    if (showcase || !active) return
    const id = ++ticket.current
    try {
      const [s, p] = await Promise.all([
        post({ action: 'state', source: selected }),
        inbox ? post({ action: 'pending', source: selected, limit }) : null,
      ])
      if (ticket.current === id) {
        set(s)
        if (p) show(p.items)
      }
    } catch (e) {
      if (ticket.current === id) toast(error(e))
    }
  }
  useEffect(() => {
    void load()
    return () => {
      ticket.current++
    }
  }, [active, inbox, source, batchLimit])
  function simulate(d: Command) {
    const id = d.media!
    const demo = simulation!
    function checkCompletion(mount: string, path: string) {
      if (!inbox) return
      const folder = demo.completedFolder(mount, path)
      if (folder) {
        demo.dismiss(mount, path)
        setCompleted(folder)
      }
    }
    if (d.action === 'mode') {
      const place = [...state.spaces, ...state.albums].find((p) => p.id === d.id)
      if (!place || (d.mode === 'rw' && !place.canEnable)) throw Error('上级目录只读')
      const tree = demo.trees[Number(place.mount)]
      if (d.mode === 'ro' && demo.hasPending(place.mount!, place.relative!))
        throw Error('这里还有待整理影像，需保留读写权限')
      demo.configure(place.mount!, [
        { path: place.relative!, role: tree.roles[place.relative!], access: d.mode === 'rw' ? 'rw' : 'ro' },
      ])
    }
    if (d.action === 'space' || d.action === 'album') {
      const base = [...state.spaces, ...state.folders].find((p) => p.id === d.base)
      if (!base?.writable) throw Error('上级目录只读')
      const tree = demo.trees[Number(base.mount)]
      const name = d.name!.trim()
      if (!name || /[/\\]/.test(name) || ['.', '..'].includes(name)) throw Error('请填写单个目录名')
      const path = [base.relative, name].filter(Boolean).join('/')
      if (Object.hasOwn(tree.roles, path)) throw Error('已有同名目录，可直接修改它的相册归属')
      tree.roles[path] = d.action === 'space' ? 'inbox' : 'album'
      demo.configure(base.mount!, [{ path, role: tree.roles[path], access: 'rw', name }])
      const key = base.mount + '/' + path
      if (d.action === 'space')
        set({
          ...saved,
          spaces: [
            ...saved.spaces,
            {
              id: 'space:' + key,
              mount: base.mount,
              relative: path,
              writable: true,
              owner: d.owner,
              name,
              source: demo.folders[Number(base.mount)].name,
            },
          ],
        })
      return { id: key }
    }
    if (d.action === 'move' || d.action === 'undo') {
      const old = d.action === 'undo' ? history.current.get(d.token!) : undefined
      const file = old?.id ?? id
      const m = demo.items().find((m) => m.id === file)
      const tree = demo.trees[Number(m?.filingMount)]
      const dest = demo.layout().albums.find((a) => a.id === d.album)
      const to = old?.from ?? dest?.relative
      if (
        !m?.writable ||
        !tree ||
        to === undefined ||
        blocked(tree, to) ||
        (old ? tree.files[file] !== old.to : dest?.mount !== m.filingMount || !dest?.writable)
      )
        throw Error('请检查来源和目标的读写权限')
      const from = tree.files[file]
      tree.files[file] = to
      if (old) {
        setCompleted(undefined)
        history.current.delete(d.token!)
        order((q) => [file, ...q.filter((i) => i !== file)])
      } else {
        const token = crypto.randomUUID()
        history.current.set(token, { id: file, from, to })
        checkCompletion(m.filingMount, from)
        return { undo: token }
      }
    }
    if (d.action === 'trash') {
      if (!sample.find((m) => m.id === id)?.writable) throw Error('来源只读')
      const mount = demo.mountOf(id)
      demo.trash(id, true)
      checkCompletion(mount, demo.trees[+mount].files[id])
    }
    if (d.action === 'skip') order([...ordered.filter((i) => i !== id), id])
    return {}
  }
  async function run(data: Command) {
    if (lock.current) return
    lock.current = true
    wait(true)
    try {
      const result = showcase ? simulate(data) : await post(data)
      if (!showcase) {
        if (result.undo) diskMoves.current.set(result.undo, result.source)
        if (data.action === 'undo') {
          setCompleted(undefined)
          diskMoves.current.delete(data.token!)
        }
        if (inbox && result.completed) setCompleted(result.completed)
      }
      if (result.undo) remember((prev) => [result.undo, ...prev.slice(0, 19)])
      if (Array.isArray(result.tokens) && result.tokens.length) {
        for (const tok of result.tokens) diskMoves.current.set(tok, source)
        remember((prev) => [...result.tokens.slice().reverse(), ...prev].slice(0, 20))
      }
      if (data.action === 'undo') remember((prev) => prev.filter((token) => token !== data.token))
      if (data.action === 'queue') toast('已加入待整理 · ' + result.added + ' 项')
      if (data.action === 'batchMove') {
        const ok = result.moved?.length ?? 0
        const skipCount = result.skipped?.length ?? 0
        toast(
          skipCount
            ? `已归档 ${ok} 项，跳过 ${skipCount} 项（可撤销）`
            : `已批量归档 ${ok} 项（可撤销）`,
        )
      }
      if (data.action === 'promote') {
        selectSource('')
        toast(
          result.lifted
            ? `已提升为平级相册「${result.name}」${result.mode === 'ro' ? '并归档锁定' : ''}`
            : `已转为完整相册「${result.name}」${result.mode === 'ro' ? '并归档锁定' : ''}`,
        )
      }
      if (!['skip', 'queue'].includes(data.action)) refresh()
      await load()
      return result
    } catch (e) {
      toast(error(e))
      await load()
    } finally {
      lock.current = false
      wait(false)
    }
  }
  const move = (item: Media, album: string) =>
    run({ action: 'move', media: item.id, location: item.placement, album })
  const batchMove = async (batch: Media[], album: string) => {
    if (!batch.length) return
    if (showcase) {
      let moved = 0
      for (const m of batch) {
        if (await move(m, album)) moved++
      }
      if (moved) toast(`已批量归档 ${moved} 项`)
      return { moved: batch.map((m) => m.id) }
    }
    return run({
      action: 'batchMove',
      album,
      items: batch.map((m) => ({ media: m.id, version: m.version, location: m.placement })),
    })
  }
  const promote = (src: string, name: string, lock: boolean) =>
    run({ action: 'promote', source: src, name, lock, peer: true })
  const allowed = (item: Media, a: Place) =>
    compatible(item, a) &&
    item.canFile !== false &&
    (!showcase || item.writable) &&
    a.writable &&
    (!a.base || state.spaces.find((s) => s.id === a.base)?.writable !== false) &&
    !(showcase ? groups[item.id] === a.id : item.collections?.includes(a.id))
  return {
    ...state,
    rulesChanged,
    items: showcase ? filtered : items,
    count: showcase ? filtered.length : state.count,
    sample,
    sources: showcase ? sources : (state.sources ?? []),
    source,
    selectSource,
    setBatchLimit,
    completed,
    finishFolder,
    remaining: showcase ? visible.length : (state.remaining ?? state.count),
    groups,
    run,
    move,
    batchMove,
    promote,
    allowed,
    waiting,
    undo: lastMove ? () => run({ action: 'undo', token: lastMove }) : undefined,
    load,
    refresh,
    toast,
  }
}
type Store = ReturnType<typeof useFiling>
function Choice({ options, id, choose }: { options: Place[]; id: string; choose: (id: string) => void }) {
  return (
    <select aria-label="存储位置" value={id} onChange={(e) => choose(e.target.value)}>
      {options.map((p) => (
        <option key={p.id} value={p.id}>
          {p.name}
          {!p.writable ? ' · 只读' : ''}
        </option>
      ))}
    </select>
  )
}
function Mode({ p, s }: { p: Place; s: Store }) {
  const next = p.mode === 'rw' ? 'ro' : 'rw'
  if (next === 'ro' && simulation?.hasPending(p.mount!, p.relative!))
    return <span className="subtle">整理中（读写）· 含待整理影像</span>
  return (
    <button
      className="soft"
      disabled={s.waiting || (!p.canEnable && next === 'rw')}
      onClick={() => {
        if (next === 'rw' && !confirm('取消归档「' + p.name + '」，设为可读写以便移入或整理照片？')) return
        void s.run({ action: 'mode', id: p.id, previous: p.mode, mode: next, confirmWrite: true })
      }}
    >
      {!p.writable ? <Lock size={13} /> : <Archive size={13} />}
      {p.writable ? '整理中 · 归档锁定' : '已归档（只读）· 取消归档'}
    </button>
  )
}
export function FilingLocations({ s }: { s: Store }) {
  const [users, set] = useState<{ id: string; username: string }[]>([])
  const [owner, choose] = useState(''),
    [name, edit] = useState(''),
    [base, where] = useState('')
  const selected = s.folders.find((f) => f.id === base) ?? s.folders.find((f) => f.writable) ?? s.folders[0]
  const [directories, list] = useState<{ relative: string; token: string }[]>([]),
    [after, next] = useState('')
  useEffect(() => {
    if (!showcase)
      fetch('/api/users')
        .then((r) => r.json())
        .then((u) =>
          set(u.filter((a: { role: string; disabled: boolean }) => a.role === 'reader' && !a.disabled)),
        )
        .catch(() => {})
  }, [])
  useEffect(() => {
    list([])
    next('')
  }, [selected?.id])
  async function browse() {
    try {
      const r = await post({ relative: selected.relative, after }, 'folders/' + selected.mount + '/browse')
      list(r.entries.filter((p: { token: string }) => p.token))
      next(r.after ?? '')
      if (!r.entries.length) s.toast('没有可关联的子目录')
    } catch (e) {
      s.toast(error(e))
    }
  }
  return (
    <section className="tool filing">
      <h2>自建图库</h2>
      <p>在已授权的目录中新建文件夹，接收上传并整理原件。个人图库只有指定用户和管理员可见。</p>
      {selected ? (
        <>
          <div className="fileRow">
            <Choice options={s.folders} id={selected.id} choose={where} />
            {!showcase && !selected.managed && (
              <button className="soft" onClick={browse}>
                {after ? '下一页目录' : '关联已有子目录为相册'}
              </button>
            )}
          </div>
          {directories.map((d) => (
            <div className="fileRow" key={d.token}>
              <span>{d.relative}</span>
              <button
                className="soft"
                onClick={() =>
                  void s.run({
                    action: 'bind',
                    name: d.relative.split('/').pop(),
                    token: d.token,
                    base: selected.id,
                  })
                }
              >
                关联为只读相册
              </button>
            </div>
          ))}
          {selected.writable ? (
            <form
              className="fileRow"
              onSubmit={async (e) => {
                e.preventDefault()
                if (await s.run({ action: 'space', name, base: selected.id, owner })) {
                  edit('')
                  s.toast('已创建图库')
                }
              }}
            >
              <input
                required
                maxLength={100}
                placeholder="新图库名称"
                value={name}
                onChange={(e) => edit(e.target.value)}
              />
              <select aria-label="图库归属" value={owner} onChange={(e) => choose(e.target.value)}>
                <option value="">管理员 · 沿用上级可见范围</option>
                {users.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.username} · 个人
                  </option>
                ))}
              </select>
              <button className="primary" disabled={s.waiting}>
                <Plus size={16} />
                新建图库
              </button>
            </form>
          ) : (
            <p>新建图库需要将上级目录设为读写。</p>
          )}
        </>
      ) : (
        <p>请先添加一个图库文件夹。</p>
      )}
      {s.spaces.map((p) => (
        <div className="fileRow" key={p.id}>
          <b>{p.name}</b>
          <span>
            {p.source} / {p.relative} ·{' '}
            {p.owner ? users.find((a) => a.id === p.owner)?.username || '个人' : '管理员'}
          </span>
          <Mode p={p} s={s} />
        </div>
      ))}
    </section>
  )
}
export function AlbumPanel({
  s,
  item,
  batch,
  suggestedDate,
  done,
}: {
  s: Store
  item?: Media
  batch?: Media[]
  suggestedDate?: string
  done: () => void
}) {
  const seed = monthPrefix(suggestedDate ?? item?.date ?? batch?.[0]?.date)
  const [name, edit] = useState(seed),
    [target, set] = useState('')
  const refItem = item ?? batch?.[0]
  // Prefer writable parent mount root first (Plan A: peer-level album directories),
  // then fall back to writable spaces.
  const options = [...s.folders, ...s.spaces].filter((p) => p.writable && (!refItem || compatible(refItem, p)))
  const base = options.find((p) => p.id === target) ?? options[0]
  async function move(id: string) {
    if (batch && batch.length > 0) {
      if (!(await s.batchMove(batch, id))) return
      done()
      return
    }
    if (item && !(await s.move(item, id))) return
    done()
    s.toast(item ? '已移动原件，可在待整理撤销' : '已创建相册')
  }
  const ro = item && (item.canFile === false || (showcase && !item.writable))
  const activeList = s.albums.filter((a) => a.writable && (!refItem || compatible(refItem, a)))
  const lockedList = s.albums.filter((a) => !a.writable && (!refItem || compatible(refItem, a)))
  return (
    <div className="filing">
      {item && (
        <>
          <p>
            {ro
              ? '来源只读，无法移动或删除原件。'
              : '更换相册会移动磁盘原件，保留收藏。已归档（只读）的相册需先取消归档才可移入。'}
          </p>
          {activeList.map((a) => (
            <button
              className="lineRow full"
              key={a.id}
              disabled={s.waiting || !s.allowed(item, a)}
              onClick={() => move(a.id)}
            >
              <Folder size={17} />
              {a.name}
              <small>{a.context ?? [a.source, a.relative].filter(Boolean).join(' / ')}</small>
              {(showcase ? s.groups[item.id] === a.id : item.collections?.includes(a.id)) ? '当前' : ''}
            </button>
          ))}
          {lockedList.length > 0 && (
            <details className="archivedGroup">
              <summary>
                <Lock size={13} />
                已归档 / 只读相册（{lockedList.length} 本）
              </summary>
              {lockedList.map((a) => (
                <div className="archivedRow" key={a.id}>
                  <span className="archivedName">
                    <Lock size={13} />
                    <span>{a.name}</span>
                  </span>
                  {a.canEnable ? (
                    <button
                      type="button"
                      className="soft"
                      disabled={s.waiting}
                      onClick={() => {
                        if (!confirm('取消归档「' + a.name + '」，设为可读写以便移入照片？')) return
                        void s.run({ action: 'mode', id: a.id, previous: a.mode, mode: 'rw', confirmWrite: true })
                      }}
                    >
                      <LockOpen size={13} />
                      取消归档
                    </button>
                  ) : (
                    <small>挂载只读</small>
                  )}
                </div>
              ))}
            </details>
          )}
          {!ro && !showcase && (
            <button
              className="soft"
              onClick={async () => {
                if (await s.run({ action: 'queue', ids: [item.id] })) done()
              }}
            >
              <Inbox size={16} />
              加入待整理
            </button>
          )}
        </>
      )}
      {!ro &&
        (base ? (
          <form
            className="fileRow"
            onSubmit={async (e) => {
              e.preventDefault()
              const result = await s.run({ action: 'album', name, base: base.id })
              if (result) {
                edit('')
                await move(result.id)
              }
            }}
          >
            {options.length > 1 && <Choice id={base.id} options={options} choose={set} />}
            <input
              aria-label="新相册名称"
              required
              autoFocus={!item}
              maxLength={100}
              placeholder="例如 202612-跨年旅行"
              value={name}
              onChange={(e) => edit(e.target.value)}
            />
            <button className="primary" disabled={s.waiting || !name.trim()}>
              {batch?.length ? `新建并移入 ${batch.length} 项` : item ? '新建并移动' : '创建平级相册'}
            </button>
          </form>
        ) : (
          <p>请先在「文件夹管理」添加读写目录，或由管理员分配个人图库。</p>
        ))}
    </div>
  )
}
export function AlbumMode({ s, id }: { s: Store; id: string }) {
  const p = s.albums.find((a) => a.id === id)
  return p ? <Mode s={s} p={p} /> : null
}
// Include samples to avoid resuming an unrelated same-size file with an
// identical name and date. Works on HTTP LAN deployments without SubtleCrypto.
async function transferKey(f: File) {
  const starts = [0, Math.max(0, Math.floor(f.size / 2) - 12), Math.max(0, f.size - 24)]
  const bytes = await Promise.all(
    starts.map(async (i) => new Uint8Array(await f.slice(i, i + 24).arrayBuffer())),
  )
  return String(f.lastModified) + '-' + btoa(bytes.map((b) => String.fromCharCode(...b)).join(''))
}
export type DuplicateBackfill = {
  eligible: number
  complete: number
  unindexed: number
  scopes: { key: string; label: string; scope: 'all' | { mount: string; relative: string; token: string } }[]
  start: (scope: 'all' | { mount: string; relative: string; token: string }) => Promise<number>
  open: () => void
}
type UploadBatch = { subfolder?: string; files: File[] }
type EntryLike = {
  isFile: boolean
  isDirectory: boolean
  name: string
  file?: (ok: (f: File) => void, fail?: (e: unknown) => void) => void
  createReader?: () => { readEntries: (ok: (entries: EntryLike[]) => void, fail?: (e: unknown) => void) => void }
}
async function readEntryFiles(entry: EntryLike, out: File[]): Promise<void> {
  if (entry.name.startsWith('.')) return
  if (entry.isFile && entry.file) {
    const f = await new Promise<File | null>((resolve) =>
      entry.file!(
        (file) => resolve(file),
        () => resolve(null),
      ),
    )
    if (f && !f.name.startsWith('.')) out.push(f)
    return
  }
  if (entry.isDirectory && entry.createReader) {
    const reader = entry.createReader()
    for (;;) {
      const chunk = await new Promise<EntryLike[]>((resolve) =>
        reader.readEntries(
          (list) => resolve(list),
          () => resolve([]),
        ),
      )
      if (!chunk.length) break
      for (const child of chunk) await readEntryFiles(child, out)
    }
  }
}
function extractDropSeed(dt: DataTransfer): { entries: EntryLike[]; fallback: File[] } {
  const entries: EntryLike[] = []
  for (const item of Array.from(dt.items ?? [])) {
    const fn = (item as DataTransferItem & { webkitGetAsEntry?: () => EntryLike | null }).webkitGetAsEntry
    if (typeof fn === 'function') {
      const entry = fn.call(item)
      if (entry) entries.push(entry)
    }
  }
  const fallback = Array.from(dt.files ?? []).filter((f) => !f.name.startsWith('.'))
  return { entries, fallback }
}
async function collectDropBatches(seed: { entries: EntryLike[]; fallback: File[] }): Promise<UploadBatch[]> {
  if (!seed.entries.length) {
    return seed.fallback.length ? [{ files: seed.fallback }] : []
  }
  const batches: UploadBatch[] = []
  const loose: File[] = []
  for (const entry of seed.entries) {
    if (entry.name.startsWith('.')) continue
    if (entry.isDirectory) {
      const files: File[] = []
      await readEntryFiles(entry, files)
      if (files.length) batches.push({ subfolder: entry.name, files })
    } else if (entry.isFile) {
      await readEntryFiles(entry, loose)
    }
  }
  if (loose.length) batches.push({ files: loose })
  return batches
}

function Intake({
  s,
  duplicateBackfill,
  uploadRef,
}: {
  s: Store
  duplicateBackfill?: DuplicateBackfill
  uploadRef?: { current: ((batches: UploadBatch[]) => Promise<void>) | null }
}) {
  const [backfillScope, setBackfillScope] = useState('all')
  const [backfilling, setBackfilling] = useState(false)
  const [backfillMsg, setBackfillMsg] = useState('')
  const [deviceFolder, setDeviceFolder] = useState(() => defaultDeviceFolder())
  const [target, choose] = useState(''),
    [rootChoice, chooseRoot] = useState(''),
    [range, pick] = useState('')
  const [progress, report] = useState(''),
    [busy, set] = useState(false)
  const [open, setOpen] = useState(!s.remaining && !showcase)
  const stop = useRef(false)
  const spaces = s.spaces.filter((p) => p.writable)
  const base = spaces.find((p) => p.id === target) ?? spaces[0]
  const writableFolders = s.folders.filter((p) => p.writable)
  const chosenRoot = writableFolders.find((p) => p.id === rootChoice) ?? writableFolders[0]
  const canUpload = !showcase && (spaces.length > 0 || writableFolders.length > 0)
  const options = [...s.spaces, ...s.folders].filter((p) => p.writable && !p.managed)
  const current = options.find((p) => p.id === range) ?? options[0]
  function updateDevice(next: string) {
    setDeviceFolder(next)
    if (!showcase && next.trim()) save('device-folder', next.trim())
  }
  async function uploadBatches(rawBatches: UploadBatch[]) {
    const batches = rawBatches
      .map((b) => ({
        subfolder: b.subfolder?.trim() || undefined,
        files: b.files.filter((f) => f.size > 0 && !f.name.startsWith('.')),
      }))
      .filter((b) => b.files.length > 0)
    if (busy || showcase || !batches.length || !canUpload) return
    setOpen(true)
    stop.current = false
    set(true)
    let saved = 0,
      duplicates = 0,
      failed = 0,
      detail = ''
    const totalFiles = batches.reduce((sum, b) => sum + b.files.length, 0)
    let fileIndex = 0
    try {
      let spaceId = base?.id
      if (!spaceId) {
        report('正在准备「_待整理」目录…')
        const ensured = await post(
          { action: 'ensureInbox', ...(chosenRoot ? { base: chosenRoot.id } : {}) },
          'organize',
        )
        spaceId = ensured.id
      }
      for (const batch of batches) {
        if (stop.current) break
        const subfolder = batch.subfolder || deviceFolder.trim() || undefined
        for (const file of batch.files) {
          if (stop.current) break
          fileIndex++
          try {
            const { id, offset } = await post(
              {
                action: 'start',
                space: spaceId,
                subfolder,
                name: file.name,
                bytes: file.size,
                client: await transferKey(file),
              },
              'upload',
            )
            let sent = offset
            while (sent < file.size && !stop.current) {
              report(
                '上传 ' +
                  fileIndex +
                  ' / ' +
                  totalFiles +
                  ' · ' +
                  file.name +
                  ' · ' +
                  Math.floor((100 * sent) / file.size) +
                  '%',
              )
              const p = await post(
                { 'x-onepic-upload': id, 'x-onepic-offset': String(sent) },
                'upload',
                file.slice(sent, sent + 2097152),
              )
              sent = p.offset
            }
            if (stop.current) break
            report('正在校验 ' + file.name)
            const r = await post({ action: 'finish', id }, 'upload')
            if (r.duplicate) duplicates++
            else saved++
          } catch (e) {
            failed++
            detail = file.name + ' · ' + error(e)
            if (e instanceof TypeError) break
          }
        }
      }
      if (saved || duplicates) {
        report('正在更新图库…')
        await post({ action: 'sync' }, 'upload')
        s.refresh()
        await s.load()
      }
      report(
        (stop.current ? '已暂停，重新选择原文件续传。' : '') +
          '已保存 ' +
          saved +
          ' · 跳过重复 ' +
          duplicates +
          ' · 失败 ' +
          failed +
          ' ' +
          detail,
      )
    } catch (e) {
      report(error(e) + '，请重新扫描图库')
    } finally {
      set(false)
    }
  }
  if (uploadRef) uploadRef.current = uploadBatches
  async function upload(input: HTMLInputElement, fromFolder = false) {
    const files = Array.from(input.files ?? []).filter((f) => !f.name.startsWith('.'))
    input.value = ''
    if (!files.length) return
    const pickedFolder = fromFolder
      ? ((files[0] as File & { webkitRelativePath?: string }).webkitRelativePath?.split('/')[0]?.trim() || '')
      : ''
    await uploadBatches([{ subfolder: pickedFolder || undefined, files }])
  }
  return (
    <details
      className="intake"
      open={open}
      onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}
    >
      <summary>
        <Upload size={16} />
        {showcase ? '上传' : '上传到待整理'}
        <ChevronDown size={15} />
      </summary>
      {showcase ? (
        <p>
          公开演示不读取你的文件。
          <a className="textBtn" href="#folder-tree">
            用示例文件夹预览相册归属
          </a>
        </p>
      ) : canUpload ? (
        <>
          <p>
            所有上传强制落入待整理目录（
            {base
              ? [base.source, base.name].filter(Boolean).join(' / ')
              : `首次上传自动在「${chosenRoot?.name ?? '图库'}」下创建 _待整理`}
            ）：零碎选图按设备名分目录，选文件夹或直接拖入文件夹保留原名，跨空间自动去重。
          </p>
          <fieldset className="fileRow" disabled={busy}>
            {spaces.length > 1 && <Choice options={spaces} id={base.id} choose={choose} />}
            {!spaces.length && writableFolders.length > 1 && (
              <Choice options={writableFolders} id={chosenRoot.id} choose={chooseRoot} />
            )}
            <input
              aria-label="本机设备文件夹名"
              className="deviceField"
              maxLength={48}
              placeholder="设备文件夹名"
              value={deviceFolder}
              onChange={(e) => updateDevice(e.target.value)}
              title="零碎上传会自动落盘到待整理里的这个设备子文件夹"
            />
            <label className="primary">
              选择照片和视频
              <input
                type="file"
                multiple
                hidden
                accept="image/*,video/*"
                onChange={(e) => upload(e.target, false)}
              />
            </label>
            <label className="soft">
              选择文件夹
              <input
                type="file"
                multiple
                hidden
                {...{ webkitdirectory: '' }}
                onChange={(e) => upload(e.target, true)}
              />
            </label>
          </fieldset>
          <div className="fileRow" role="status">
            {progress}
            {busy && (
              <button
                className="soft"
                onClick={() => {
                  stop.current = true
                }}
              >
                暂停
              </button>
            )}
          </div>
          {duplicateBackfill && duplicateBackfill.unindexed > 0 && (
            <div className="fileRow" role="status">
              <small>
                历史库查重覆盖：已检测 {duplicateBackfill.complete.toLocaleString()} /{' '}
                {duplicateBackfill.eligible.toLocaleString()} 张照片，另有{' '}
                {duplicateBackfill.unindexed.toLocaleString()} 张未建立摘要（上传暂无法识别未覆盖的历史照片）。
              </small>
              <select
                aria-label="选择补算目录"
                disabled={backfilling}
                value={backfillScope}
                onChange={(e) => setBackfillScope(e.target.value)}
              >
                {duplicateBackfill.scopes.map((opt) => (
                  <option key={opt.key} value={opt.key}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="soft"
                disabled={backfilling}
                onClick={async () => {
                  const chosen =
                    duplicateBackfill.scopes.find((o) => o.key === backfillScope)?.scope ?? 'all'
                  setBackfilling(true)
                  setBackfillMsg('')
                  try {
                    const added = await duplicateBackfill.start(chosen)
                    setBackfillMsg(added ? `已加入 ${added} 项查重任务` : '所选范围暂无待补算照片')
                  } catch {
                    setBackfillMsg('未能加入补算任务，请稍后重试')
                  } finally {
                    setBackfilling(false)
                  }
                }}
              >
                {backfilling ? '正在加入…' : '补算查重摘要'}
              </button>
              <button type="button" className="textBtn" onClick={duplicateBackfill.open}>
                前往查重插件
              </button>
              {backfillMsg && <small>{backfillMsg}</small>}
            </div>
          )}
        </>
      ) : (
        <p>当前没有可写目录。在文件夹管理启用可写目录（或联系管理员分配个人空间）即可直接上传至「_待整理」。</p>
      )}
      {current && !showcase && (
        <div className="fileRow">
          <Choice options={options} id={current.id} choose={pick} />
          <button
            className="soft"
            disabled={s.waiting || busy || !current.writable}
            onClick={() => void s.run({ action: 'queue', base: current.id })}
          >
            加入未归档的影像
          </button>
        </div>
      )}
    </details>
  )
}
export function InboxView({
  s,
  paused,
  liked,
  like,
  create,
  duplicateBackfill,
}: {
  s: Store
  paused: boolean
  liked: (m: Media) => boolean
  like: (m: Media) => void
  create: (batch?: Media[], suggestedDate?: string) => void
  duplicateBackfill?: DuplicateBackfill
}) {
  // Pause before the next source so a shortcut cannot affect another folder.
  const [item, next] = s.completed ? [] : s.items
  const [batchView, setBatchView] = useState(false)
  const [pickedIds, setPickedIds] = useState<Set<string>>(() => new Set())
  const [promoteOpen, setPromoteOpen] = useState(false)
  const [promoteName, setPromoteName] = useState('')
  const [promoteLock, setPromoteLock] = useState(false)
  const [dragging, setDragging] = useState(false)
  const dragDepth = useRef(0)
  const uploadRef = useRef<((batches: UploadBatch[]) => Promise<void>) | null>(null)
  const canDropUpload = !showcase && (s.spaces.some((p) => p.writable) || s.folders.some((p) => p.writable))

  useEffect(() => {
    s.setBatchLimit(batchView ? 200 : 24)
  }, [batchView])

  useEffect(() => {
    setPickedIds((prev) => {
      if (!prev.size) return prev
      const valid = new Set(s.items.map((m) => m.id))
      const nextSet = new Set([...prev].filter((id) => valid.has(id)))
      return nextSet.size === prev.size ? prev : nextSet
    })
  }, [s.items])

  const selected: Source | undefined =
    s.sources.find((opt) => opt.id === s.source) ??
    (s.source
      ? { id: s.source, name: showcase ? sourceName(s.source) : (s.completed?.name ?? '当前来源'), count: 0 }
      : undefined)
  const origin =
    item &&
    (showcase
      ? sourceName(sourceOf(item.id))
      : s.source
        ? selected?.name
        : (item.relativeName?.split(/[\\/]/).at(-2) ?? item.folder))
  const trashLabel = item?.live
    ? '实况照片受保护'
    : item && (!item.writable || item.canFile === false)
      ? '来源只读，无法删除'
      : '移入回收站 · Delete'
  const [filter, search] = useState('')
  const touch = useRef<number[]>([])
  const keepButton = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (s.completed && !s.waiting) keepButton.current?.focus({ preventScroll: true })
  }, [s.completed, s.waiting])
  useEffect(() => {
    setPromoteOpen(false)
    setPromoteName('')
    setPromoteLock(false)
  }, [s.source])
  function finish(choice: 'keep' | 'remove') {
    search('')
    void s.finishFolder(choice)
  }

  const pickedItems = useMemo(
    () => s.items.filter((m) => pickedIds.has(m.id)),
    [s.items, pickedIds],
  )
  const dateGroups = useMemo(() => {
    const map = new Map<string, Media[]>()
    for (const m of s.items) {
      const key = m.date || '未知日期'
      const arr = map.get(key)
      if (arr) arr.push(m)
      else map.set(key, [m])
    }
    return [...map.entries()].sort((a, b) => b[0].localeCompare(a[0]))
  }, [s.items])

  const activeTarget = batchView ? pickedItems[0] : item
  const lower = filter.trim().toLowerCase()
  const matchedAlbums = s.albums.filter(
    (a) =>
      !lower ||
      a.name.toLowerCase().includes(lower) ||
      (a.source?.toLowerCase().includes(lower) ?? false) ||
      (a.relative?.toLowerCase().includes(lower) ?? false),
  )
  const writableAlbums = matchedAlbums.filter(
    (a) => a.writable && !s.spaces.some((p) => p.id === a.base && !p.writable),
  )
  const archivedAlbums = matchedAlbums.filter(
    (a) => !a.writable || s.spaces.some((p) => p.id === a.base && !p.writable),
  )

  function togglePick(id: string) {
    setPickedIds((prev) => {
      const nextSet = new Set(prev)
      if (nextSet.has(id)) nextSet.delete(id)
      else nextSet.add(id)
      return nextSet
    })
  }
  function toggleDay(dayItems: Media[]) {
    setPickedIds((prev) => {
      const nextSet = new Set(prev)
      const allPicked = dayItems.every((m) => nextSet.has(m.id))
      for (const m of dayItems) {
        if (allPicked) nextSet.delete(m.id)
        else nextSet.add(m.id)
      }
      return nextSet
    })
  }

  async function moveToAlbum(albumId: string) {
    if (batchView) {
      if (!pickedItems.length) return
      const res = await s.batchMove(pickedItems, albumId)
      if (res?.moved?.length) setPickedIds(new Set())
      return
    }
    if (item) await s.move(item, albumId)
  }

  const skip = () => s.count > 1 && item && s.run({ action: 'skip', media: item.id })
  const trash = () => {
    if (!item) return
    if (!item.writable || item.canFile === false) {
      s.toast(item.live ? '实况照片受保护' : '来源只读，无法删除')
      return
    }
    if (confirm('将「' + item.title + '」的原件移入回收站？'))
      void s.run({
        action: 'trash',
        media: item.id,
        location: item.placement,
        version: item.version,
        confirm: 'trash',
      })
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (batchView) return
      if (e.target instanceof HTMLElement) {
        if (e.target.matches('input,textarea,video,summary,[contenteditable]')) return
        if (e.target instanceof HTMLSelectElement) {
          const undoKey = (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z'
          if (!e.target.closest('.sourcePicker') || !(undoKey || /^[1-9]$/.test(e.key))) return
        }
      }
      if (paused || s.waiting || e.defaultPrevented || e.repeat || e.altKey || e.isComposing) return
      if (e.metaKey || e.ctrlKey) {
        if (e.key.toLowerCase() === 'z' && s.undo) {
          e.preventDefault()
          s.undo()
        }
        return
      }
      if (!item) return
      const a = writableAlbums[Number(e.key) - 1]
      if (a && s.allowed(item, a)) void s.move(item, a.id)
      else if (
        e.key === 'ArrowRight' ||
        e.key === 'ArrowLeft' ||
        (e.key === ' ' && !(e.target instanceof HTMLButtonElement))
      )
        void skip()
      else if (e.key.toLowerCase() === 'f' || e.key === 'ArrowDown') like(item)
      else if (e.key === 'Delete' || e.key === 'ArrowUp') trash()
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  return (
    <section
      className={'filing inboxPage' + (dragging ? ' dragActive' : '')}
      onDragEnter={(e) => {
        if (!canDropUpload || !e.dataTransfer?.types?.includes('Files')) return
        e.preventDefault()
        dragDepth.current++
        setDragging(true)
      }}
      onDragOver={(e) => {
        if (!canDropUpload || !e.dataTransfer?.types?.includes('Files')) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
      }}
      onDragLeave={(e) => {
        if (!canDropUpload) return
        e.preventDefault()
        dragDepth.current = Math.max(0, dragDepth.current - 1)
        if (!dragDepth.current) setDragging(false)
      }}
      onDrop={(e) => {
        if (!canDropUpload) return
        e.preventDefault()
        dragDepth.current = 0
        setDragging(false)
        if (!e.dataTransfer) return
        const seed = extractDropSeed(e.dataTransfer)
        void collectDropBatches(seed).then((batches) => {
          if (batches.length) void uploadRef.current?.(batches)
        })
      }}
    >
      {dragging && (
        <div className="inboxDropOverlay" aria-live="polite">
          <Upload size={34} />
          <strong>松开即可上传到「_待整理」</strong>
          <small>支持拖拽零碎照片或整个文件夹（自动保留文件夹名并去重）</small>
        </div>
      )}
      <div className="heading inboxHeading">
        <h1>待整理</h1>
        <span role="status">剩余 {s.count} 项</span>
        {s.items.length > 0 && !s.completed && (
          <div className="inboxModeSwitch" role="group" aria-label="整理视图">
            <button
              type="button"
              aria-pressed={!batchView}
              onClick={() => setBatchView(false)}
            >
              <LayoutList size={14} />
              逐张快筛
            </button>
            <button
              type="button"
              aria-pressed={batchView}
              onClick={() => setBatchView(true)}
            >
              <Calendar size={14} />
              按日期批量
            </button>
          </div>
        )}
      </div>
      <div className="sortStage">
        {batchView && s.items.length > 0 && !s.completed ? (
          <div className="batchStage">
            <div className="batchBar">
              <span>
                已选 <b>{pickedItems.length}</b> / {s.items.length} 项
                {s.count > s.items.length ? `（本批加载前 ${s.items.length} 项）` : ''}
              </span>
              <div className="batchBarActions">
                <button
                  type="button"
                  className="soft"
                  onClick={() => setPickedIds(new Set(s.items.map((m) => m.id)))}
                >
                  全选当前
                </button>
                {pickedItems.length > 0 && (
                  <button
                    type="button"
                    className="soft"
                    onClick={() => setPickedIds(new Set())}
                  >
                    清空
                  </button>
                )}
              </div>
            </div>
            {dateGroups.map(([day, dayItems]) => {
              const allPicked = dayItems.every((m) => pickedIds.has(m.id))
              return (
                <div className="batchDay" key={day}>
                  <div className="batchDayHead">
                    <strong>{day}</strong>
                    <small>{dayItems.length} 项</small>
                    <button
                      type="button"
                      className="textBtn"
                      onClick={() => toggleDay(dayItems)}
                    >
                      {allPicked ? '取消全选当天' : '全选当天'}
                    </button>
                  </div>
                  <div className="batchGrid">
                    {dayItems.map((m) => {
                      const checked = pickedIds.has(m.id)
                      return (
                        <button
                          type="button"
                          key={m.id}
                          className={'batchThumb' + (checked ? ' selected' : '')}
                          aria-pressed={checked}
                          onClick={() => togglePick(m.id)}
                          title={m.title}
                        >
                          {m.poster ? <Poster url={m.poster} alt={m.title} /> : <Folder size={24} />}
                          <span className="batchCheck" aria-hidden="true">
                            {checked && <Check size={13} />}
                          </span>
                          {m.video && <em className="batchVideoTag">视频</em>}
                        </button>
                      )
                    })}
                  </div>
                </div>
              )
            })}
          </div>
        ) : item ? (
          <>
            <div
              className="sortPhoto"
              onTouchStart={(e) => {
                const t = e.touches[0]
                touch.current = e.touches.length === 1 ? [t.clientX, t.clientY] : []
              }}
              onTouchEnd={(e) => {
                if (!touch.current.length || e.touches.length || s.waiting || paused) return
                const t = e.changedTouches[0],
                  x = t.clientX - touch.current[0],
                  y = t.clientY - touch.current[1]
                touch.current = []
                if (Math.max(Math.abs(x), Math.abs(y)) < 64) return
                if (Math.abs(x) > Math.abs(y)) void skip()
                else if (y < 0) trash()
                else like(item)
              }}
            >
              {item.video ? (
                <video
                  key={item.id}
                  src={item.url}
                  controls
                  playsInline
                  poster={item.poster}
                  preload="metadata"
                />
              ) : (
                <img src={item.display ?? item.url} alt={item.title} draggable={false} />
              )}
              {next?.poster && <img hidden src={next.poster} alt="" />}
            </div>
            <div className="sortCaption" aria-live="polite">
              <span title={item.title}>{item.title}</span>
              <time>{item.date}</time>
              {origin && (
                <span className="sortOrigin" title={origin}>
                  {origin}
                </span>
              )}
            </div>
            {item.previousAlbums && <p>原相册 · {item.previousAlbums.join(' / ')}</p>}
          </>
        ) : s.completed ? (
          <div
            className="sortDone folderComplete"
            role="group"
            aria-labelledby="completed-name"
            aria-describedby="completed-path completed-note"
          >
            <BookmarkCheck size={38} strokeWidth={1.25} aria-hidden="true" />
            <h2 id="completed-name">{s.completed.name} 已整理完</h2>
            <small id="completed-path">{s.completed.absolute}</small>
            <p id="completed-note">
              默认保留，新影像仍会进入待整理。
              <br />
              移出只停止收录，不会删除任何文件。
            </p>
            <div className="folderDecision">
              <button
                className="primary"
                ref={keepButton}
                disabled={s.waiting}
                onClick={() => finish('keep')}
              >
                保留文件夹
              </button>
              <button className="soft" disabled={s.waiting} onClick={() => finish('remove')}>
                移出图库
              </button>
            </div>
          </div>
        ) : (
          <div className="sortDone">
            <BookmarkCheck size={38} strokeWidth={1.25} />
            <h2>{s.source ? selected?.name + ' 已整理完' : '没有待整理的内容'}</h2>
            {showcase && s.source && <p>文件夹仍保留。下次扫描发现新影像后，会再次出现在这里。</p>}
            <p>
              {s.remaining
                ? '其他来源还有 ' + s.remaining + ' 项待整理，可切换来源继续。'
                : showcase
                  ? '刷新页面可重新体验。'
                  : canDropUpload
                    ? '直接把照片或整个文件夹拖到本页，或在右侧点击上传（自动落盘至 _待整理）。'
                    : '可以挂载已有散图目录作为待整理，或启用可写目录后直接上传。'}
            </p>
          </div>
        )}
      </div>
      <section className="sortTools" aria-label="整理操作">
        {selected && (
          <div className="sourcePicker">
            {selected.id && !/iPhone|iPad|Android|安卓|Mac|Windows/.test(selected.name) ? (
              <Folder size={17} />
            ) : selected.id ? (
              <Smartphone size={17} />
            ) : (
              <Layers size={17} />
            )}
            <span>{selected.name}</span>
            <ChevronDown size={16} />
            <select
              aria-label="筛选待整理来源"
              value={s.source}
              onChange={(e) => {
                s.selectSource(e.target.value)
                setPickedIds(new Set())
                search('')
              }}
              disabled={s.waiting}
            >
              {s.source && !selected.count && (
                <option value={s.source} hidden disabled>
                  {selected.name} · 已整理完
                </option>
              )}
              {s.sources.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.name} · {opt.count} 项
                </option>
              ))}
            </select>
          </div>
        )}
        {selected?.canPromote && s.source && !showcase && !s.completed && s.items.length > 0 && (
          <div className="promoteCard">
            {promoteOpen ? (
              <form
                onSubmit={async (e) => {
                  e.preventDefault()
                  if (!promoteName.trim()) return
                  const ok = await s.promote(s.source, promoteName.trim(), promoteLock)
                  if (ok) setPromoteOpen(false)
                }}
              >
                <p>将该文件夹内全部 {selected.count} 项直接转为完整相册（在总挂载下自动提升为平级目录，0 复制）：</p>
                <input
                  aria-label="相册名称"
                  required
                  maxLength={100}
                  value={promoteName}
                  onChange={(e) => setPromoteName(e.target.value)}
                  placeholder="例如 202612-三亚旅行"
                />
                <label className="promoteCheck">
                  <input
                    type="checkbox"
                    checked={promoteLock}
                    onChange={(e) => setPromoteLock(e.target.checked)}
                  />
                  转换后立即归档锁定（设为只读）
                </label>
                <div className="fileRow">
                  <button type="submit" className="primary" disabled={s.waiting || !promoteName.trim()}>
                    确认转为相册
                  </button>
                  <button type="button" className="soft" onClick={() => setPromoteOpen(false)}>
                    取消
                  </button>
                </div>
              </form>
            ) : (
              <button
                type="button"
                className="soft promoteBtn"
                disabled={s.waiting}
                onClick={() => {
                  const prefix = monthPrefix(s.items[0]?.date)
                  const initial = /^\d{6}-/.test(selected.name) ? selected.name : prefix + selected.name
                  setPromoteName(initial)
                  setPromoteOpen(true)
                }}
              >
                <FolderUp size={15} />
                整夹转为平级相册（{selected.count} 项）
              </button>
            )}
          </div>
        )}
        {!batchView && (
          <div className="sortActions" role="group" aria-label="当前影像">
            <button
              disabled={s.waiting || s.count < 2 || !item}
              onClick={skip}
              title="跳过 · 空格"
              aria-keyshortcuts="Space"
            >
              <ArrowRight size={20} />
              跳过
            </button>
            <button
              title="收藏 · F"
              aria-pressed={!!item && liked(item)}
              aria-keyshortcuts="F"
              disabled={s.waiting || !item}
              onClick={() => like(item)}
            >
              <Heart size={20} fill={item && liked(item) ? 'currentColor' : 'none'} />
              收藏
            </button>
            <button
              className="sortTrash"
              title={trashLabel}
              aria-label="移入回收站"
              aria-keyshortcuts="Delete"
              disabled={s.waiting || !item?.writable || item.canFile === false}
              onClick={trash}
            >
              <Trash2 size={20} />
              删除
            </button>
            <button
              title="撤销移动 · Ctrl / ⌘ Z"
              aria-keyshortcuts="Control+z Meta+z"
              onClick={s.undo}
              disabled={!s.undo || s.waiting}
            >
              <Undo2 size={20} />
              撤销
            </button>
          </div>
        )}
        {!batchView && item && <p className="swipeHints">左右跳过　下滑收藏　上滑移入回收站</p>}
        {s.items.length > 0 && !s.completed && (
          <section className="destinations">
            <div className="fileRow">
              <h2>
                {batchView
                  ? pickedItems.length
                    ? `批量移入相册（已选 ${pickedItems.length} 项）`
                    : '先在左侧勾选要归档的照片'
                  : '移入相册'}
              </h2>
              <button
                className="createDestination"
                onClick={() =>
                  create(
                    batchView && pickedItems.length ? pickedItems : undefined,
                    (batchView ? pickedItems[0]?.date : item?.date) ?? s.items[0]?.date,
                  )
                }
                disabled={s.waiting}
              >
                <Plus size={16} />
                新建平级相册
              </button>
            </div>
            <p>
              {activeTarget && (activeTarget.canFile === false || (showcase && !activeTarget.writable))
                ? '来源只读，无法移动或删除原件。'
                : '仅显示整理中（可写）的相册。已归档（只读）的相册默认折叠防误触。'}
            </p>
            {s.albums.length > 4 && (
              <input
                type="search"
                placeholder="查找相册（含已归档相册）"
                aria-label="查找相册"
                value={filter}
                onChange={(e) => search(e.target.value)}
              />
            )}
            <div className="albumStrip">
              {writableAlbums.map((a, i) => {
                const contents = s.sample.filter((m) => s.groups[m.id] === a.id)
                const cover = contents[0]?.poster
                const canMoveNow = batchView
                  ? pickedItems.length > 0 && pickedItems.every((m) => s.allowed(m, a))
                  : !!item && s.allowed(item, a)
                return (
                  <div className="albumStripRow" key={a.id}>
                    <button
                      className="albumStripMain"
                      disabled={s.waiting || !canMoveNow}
                      onClick={() => void moveToAlbum(a.id)}
                    >
                      {cover ? (
                        <img src={cover} alt="" loading="lazy" />
                      ) : (
                        <span className="albumGlyph">
                          <Folder size={19} />
                        </span>
                      )}
                      <span>
                        {a.name}
                        {a.context && <small title={a.context}>{a.context}</small>}
                        <small>
                          {showcase
                            ? contents.length + ' 项'
                            : [a.source, a.relative].filter(Boolean).join(' / ')}
                        </small>
                      </span>
                      {!batchView && i < 9 ? <kbd>{i + 1}</kbd> : null}
                    </button>
                    {!showcase && a.mode === 'rw' && (
                      <button
                        type="button"
                        className="albumArchiveBtn"
                        title={'归档锁定「' + a.name + '」（设为只读）'}
                        aria-label={'归档锁定「' + a.name + '」'}
                        disabled={s.waiting}
                        onClick={() =>
                          void s.run({ action: 'mode', id: a.id, previous: a.mode, mode: 'ro', confirmWrite: true })
                        }
                      >
                        <Archive size={14} />
                      </button>
                    )}
                  </div>
                )
              })}
              {!writableAlbums.length && (
                <p>
                  {lower
                    ? '整理中的相册无匹配项，可在下方已归档区查找。'
                    : '暂无整理中的可写相册，点右上角「新建平级相册」或在下方取消归档。'}
                </p>
              )}
            </div>
            {archivedAlbums.length > 0 && (
              <details className="archivedGroup" open={!!lower || undefined}>
                <summary>
                  <Lock size={13} />
                  <span>已归档 / 只读相册（{archivedAlbums.length} 本）</span>
                  <ChevronDown size={14} />
                </summary>
                <div className="archivedList">
                  {archivedAlbums.map((a) => (
                    <div className="archivedRow" key={a.id}>
                      <span className="archivedName">
                        <Lock size={13} />
                        <span>
                          <b>{a.name}</b>
                          <small>{[a.source, a.relative].filter(Boolean).join(' / ')}</small>
                        </span>
                      </span>
                      {a.canEnable ? (
                        <button
                          type="button"
                          className="soft"
                          disabled={s.waiting}
                          onClick={() => {
                            if (!confirm('取消归档「' + a.name + '」，设为可读写以便移入照片？')) return
                            void s.run({
                              action: 'mode',
                              id: a.id,
                              previous: a.mode,
                              mode: 'rw',
                              confirmWrite: true,
                            })
                          }}
                        >
                          <LockOpen size={13} />
                          取消归档
                        </button>
                      ) : (
                        <small className="archivedRo">挂载只读</small>
                      )}
                    </div>
                  ))}
                </div>
              </details>
            )}
          </section>
        )}
        {!s.completed && <Intake s={s} duplicateBackfill={duplicateBackfill} uploadRef={uploadRef} />}
      </section>
    </section>
  )
}
