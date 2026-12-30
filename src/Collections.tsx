import { useEffect, useRef, useState } from 'react'
import { Archive, Trash2 } from 'lucide-react'
import { read, save, showcase, type Album, type Media } from './library'

type Snapshot = {
  revision: number
  albums: { id: string; name: string; group?: string; mount?: string; relative?: string }[]
}
type ResponseData = Snapshot & {
  changed?: boolean
  item?: { id: string; collections: string[] }
  stats?: { added: number; skipped: number; created: number }
}
const initial: Snapshot = { revision: -1, albums: [] }

// The gallery already includes the memberships of each visible item.
// Keep only changes made since the last server refresh in this tab.
export function useCollections(
  enabled: boolean,
  lock: () => void,
  toast: (s: string) => void,
  refresh: () => void,
) {
  const [snapshot, setSnapshot] = useState(initial)
  const [edits, setEdits] = useState(new Map<string, string[]>())
  const [saving, setSaving] = useState(false)
  const revision = useRef(-1)
  const writing = useRef(false)
  const session = useRef(0)

  async function request(command?: object) {
    if (showcase || !enabled || writing.current) return
    const ticket = session.current
    if (command) {
      writing.current = true
      setSaving(true)
    }
    try {
      const response = await fetch(
        '/api/v1/collections',
        command
          ? {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(command),
            }
          : undefined,
      )
      if (ticket !== session.current) return
      if (response.status === 401) {
        lock()
        return
      }
      if (!response.ok) {
        toast(
          response.status === 409
            ? '名称重复或内容已变化，请核对后重试'
            : response.status === 413
              ? '相册或导入记录过多，请减少后再试'
              : response.status === 404
                ? '找不到这项内容，请刷新图库'
                : '无法保存，请检查相册名称和内容',
        )
        return
      }
      const data: ResponseData = await response.json()
      if (ticket !== session.current || data.revision < revision.current) return
      const external = revision.current >= 0 && data.revision > revision.current + (data.changed ? 1 : 0)
      revision.current = data.revision
      setSnapshot({ revision: data.revision, albums: data.albums })
      if (external || data.stats) {
        setEdits(new Map())
        refresh()
      }
      const item = data.item
      if (item) setEdits((old) => new Map(old).set(item.id, item.collections))
      return data
    } catch {
      if (ticket === session.current) toast('暂时无法同步收藏和相册，请检查连接')
    } finally {
      if (command && ticket === session.current) {
        writing.current = false
        setSaving(false)
      }
    }
  }
  useEffect(() => {
    if (!enabled || showcase) {
      revision.current = -1
      writing.current = false
      setSaving(false)
      setSnapshot(initial)
      setEdits(new Map())
      return
    }
    const sync = () => {
      if (!document.hidden) void request()
    }
    sync()
    window.addEventListener('focus', sync)
    document.addEventListener('visibilitychange', sync)
    return () => {
      session.current++
      window.removeEventListener('focus', sync)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [enabled])
  function contains(item: Media, album = 'favorites') {
    return (edits.get(item.id) ?? item.collections ?? []).includes(album)
  }
  async function write(command: object) {
    if (writing.current) {
      toast('正在保存，请稍后再试')
      return
    }
    const result = await request(command)
    if (!result) void request()
    return result
  }
  return {
    revision: snapshot.revision,
    albums: snapshot.albums.map((a) => ({ ...a, ids: [] })),
    saving,
    contains,
    write,
    sync: () => void request(),
    rescan: () => {
      setEdits(new Map())
      void request()
    },
    select: (item: Media, album = 'favorites') =>
      write({
        action: 'set',
        album,
        media: item.id,
        version: item.version,
        selected: !contains(item, album),
      }),
  }
}

type Store = ReturnType<typeof useCollections>
export function AlbumSettings({
  album,
  store,
  done,
}: {
  album: Album
  store: Store
  done: (message: string, removed: boolean) => void
}) {
  const [name, setName] = useState(album.name)
  const [confirm, setConfirm] = useState(false)
  const [revision] = useState(store.revision)
  async function submit() {
    const ok = await store.write(
      confirm
        ? { action: 'delete', album: album.id, revision, confirm: 'delete' }
        : { action: 'rename', album: album.id, revision, name },
    )
    if (ok) done(confirm ? '相册已删除，原件已保留' : '已更新相册名称', confirm)
  }
  if (revision !== store.revision) return <p>相册已在其他窗口更新，请关闭后重新打开。</p>
  return confirm ? (
    <>
      <p>删除「{album.name}」后，所有设备都将看不到这本相册。原件、收藏和其他相册不会受到影响。</p>
      <div className="dialogButtons">
        <button className="soft" onClick={() => setConfirm(false)}>
          取消
        </button>
        <button className="removeBook" disabled={store.saving} onClick={submit}>
          确认删除相册
        </button>
      </div>
    </>
  ) : (
    <>
      <p>更改会保存在私人图库，其他登录设备刷新后可见。</p>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <input
          className="field"
          aria-label="相册名称"
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={100}
          required
        />
        <button className="primary" disabled={store.saving || !name.trim() || name.trim() === album.name}>
          保存
        </button>
      </form>
      <button className="danger textBtn" onClick={() => setConfirm(true)}>
        <Trash2 size={16} />
        删除相册
      </button>
    </>
  )
}

export function LegacyCollections({ store, compact = false }: { store: Store; compact?: boolean }) {
  const [confirm, setConfirm] = useState(false)
  const [message, setMessage] = useState('')
  const [legacy] = useState(() =>
    showcase
      ? null
      : {
          favorites: read<string[]>('disk-likes', []),
          albums: read<Album[]>('disk-albums', []),
          merged: read('disk-merged', false),
        },
  )
  if (
    !legacy ||
    !Array.isArray(legacy.favorites) ||
    !Array.isArray(legacy.albums) ||
    (!legacy.favorites.length && !legacy.albums.length) ||
    (legacy.merged && compact)
  )
    return null
  const { favorites, albums } = legacy
  async function merge() {
    const { stats } = (await store.write({ action: 'merge', confirm: 'merge', favorites, albums })) ?? {}
    if (!stats) return
    if (!stats.skipped) save('disk-merged', true)
    setConfirm(false)
    setMessage(`新增 ${stats.created} 本相册、${stats.added} 条记录，跳过 ${stats.skipped} 条未找到的记录。`)
  }
  return (
    <div className="mergeNote">
      <h3>
        <Archive size={17} />
        旧版浏览器数据
      </h3>
      <p>
        此浏览器保存了 {favorites.length} 项收藏和 {albums.length} 本旧相册。
      </p>
      {message ? (
        <p role="status">{message}</p>
      ) : confirm ? (
        <>
          <p>
            将相册名称和媒体编号发送至当前私人图库。同名相册合并，重复记录跳过，浏览器原记录保留。所有登录设备都能查看。
          </p>
          <div className="dialogButtons">
            <button className="soft" onClick={() => setConfirm(false)}>
              取消
            </button>
            <button className="primary" onClick={merge} disabled={store.saving}>
              确认合并
            </button>
          </div>
        </>
      ) : (
        <button className="textBtn" onClick={() => setConfirm(true)}>
          合并到私人图库
        </button>
      )}
    </div>
  )
}
