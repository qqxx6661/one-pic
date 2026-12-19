import { useState } from 'react'
import { ChevronRight, Folder, LockKeyhole, Pencil, Trash2 } from 'lucide-react'
import { showcase, type Media } from './library'

type Mode = 'ro' | 'rw'
export type Choice = { relative: string; token?: string; unavailable?: boolean }
export type BrowsePage = { current: Choice; entries: Choice[]; after: string | null }
export type FolderInfo = {
  id: string
  name: string
  mode: Mode | null
  allowWrite: boolean
  containerPath?: string
  revision?: string
  selection?: Choice[]
}
type Trashed = { id: string; mount: string; title: string; created: number }
type Storage = { folders: FolderInfo[]; trash: Trashed[] }
type Action = 'restore' | 'purge'

const sampleFolders: FolderInfo[] = ['镰仓的夏天', '山间徒步'].map((name, i) => ({
  name,
  id: String(i),
  allowWrite: true,
  mode: 'ro',
}))
const sampleFolder = (id: string) => (Number(id.slice(1)) < 9 ? '0' : '1')

export function useFolders(lock: () => void, toast: (text: string) => void) {
  const [data, set] = useState<Storage>({ folders: showcase ? sampleFolders : [], trash: [] })
  const [saving, setSaving] = useState(false)
  async function refresh() {
    if (showcase) return
    const res = await fetch('/api/v1/folders')
    if (!res.ok) throw Error()
    set(await res.json())
  }
  async function write(path: string, body: object, simulate: () => Storage) {
    if (saving) return false
    setSaving(true)
    try {
      if (showcase) set(simulate())
      else {
        const res = await fetch('/api/v1/' + path, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        })
        if (res.status === 401) {
          lock()
          return false
        }
        if (!res.ok) {
          toast(
            res.status === 403
              ? '访问被拒绝，请检查目录的挂载和账户权限'
              : res.status === 409 && path.startsWith('folders/')
                ? '目录或设置已变化，请核对选择后重试'
                : '操作未完成，请检查同名文件、权限或重新扫描',
          )
          return false
        }
      }
      return true
    } catch {
      toast('无法确认操作结果，请重新扫描')
      return false
    } finally {
      setSaving(false)
    }
  }
  return {
    ...data,
    saving,
    refresh,
    samples(items: Media[]) {
      if (!showcase) return items
      return items
        .filter((item) => !data.trash.some((t) => t.id === item.id))
        .map((item) => {
          const root = data.folders.find((f) => f.id === sampleFolder(item.id))!
          return { ...item, writable: root.mode === 'rw', folder: root.name }
        })
    },
    async browse(
      id: string,
      location: { relative: string; after: string },
      signal: AbortSignal,
    ): Promise<BrowsePage | undefined> {
      if (showcase) return
      const res = await fetch('/api/v1/folders/' + id + '/browse', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(location),
        signal,
      })
      if (res.status === 401) {
        lock()
        return
      }
      if (!res.ok) throw Error()
      return res.json()
    },
    async bind(
      folder: FolderInfo,
      selection: Choice[],
      mode: Mode,
      confirmWrite: boolean,
      confirmRemove: boolean,
    ) {
      const ok = await write(
        'folders/' + folder.id,
        {
          previous: folder.mode,
          mode: selection.length ? mode : null,
          revision: folder.revision,
          selection: selection.map(({ relative, token }) => ({ relative, token })),
          confirmWrite,
          confirmRemove,
        },
        () => data,
      )
      if (!ok) await refresh().catch(() => {})
      return ok
    },
    mode(folder: FolderInfo, mode: Mode) {
      return write(
        'folders/' + folder.id,
        { mode, previous: folder.mode, revision: folder.revision, confirmWrite: mode === 'rw' },
        () => ({
          ...data,
          folders: data.folders.map((f) => (f.id === folder.id ? { ...f, mode } : f)),
        }),
      )
    },
    remove(item: Media) {
      return write('media/' + item.id + '/trash', { confirm: 'trash', version: item.version }, () => ({
        ...data,
        trash: [
          { id: item.id, mount: sampleFolder(item.id), title: item.title, created: Date.now() },
          ...data.trash,
        ],
      }))
    },
    handle(item: Trashed, action: Action) {
      return write('trash/' + item.id + '/' + action, { confirm: action }, () => ({
        ...data,
        trash: data.trash.filter((t) => t.id !== item.id),
      }))
    },
  }
}
type Props = {
  openPicker: () => void
  store: ReturnType<typeof useFolders>
  changed: (text: string) => Promise<void>
}

export function Folders({ store, changed, openPicker }: Props) {
  const [edit, select] = useState<FolderInfo>()
  const [mode, choose] = useState<Mode>('ro')
  const [confirmed, confirm] = useState(false)
  const [purge, setPurge] = useState<string>()
  const [bin, setBin] = useState(false)
  const busy = store.saving
  async function apply() {
    if (edit && (await store.mode(edit, mode))) {
      select(undefined)
      await changed(mode === 'ro' ? '目录已设为只读' : '目录已设为读写')
    }
  }
  async function handle(item: Trashed, action: Action) {
    if (await store.handle(item, action)) {
      setPurge(undefined)
      await changed(action === 'restore' ? '已恢复到原位置' : '已永久删除')
    }
  }
  if (edit)
    return (
      <section className="folderPanel">
        <h3>{edit.mode ? '目录权限' : '添加目录'}</h3>
        <div className="folderName">
          <Folder size={18} />
          {edit.name}
        </div>
        <div role="radiogroup" aria-label="目录权限">
          {(['ro', 'rw'] as const).map((m) => (
            <label className={'modeOption' + (mode === m ? ' chosen' : '')} key={m}>
              <input
                type="radio"
                name="permission"
                checked={mode === m}
                disabled={m === 'rw' && !edit.allowWrite}
                onChange={() => {
                  choose(m)
                  confirm(false)
                }}
              />
              <span>
                <strong>{m === 'ro' ? '只读' : '读写'}</strong>
                <small>
                  {m === 'ro'
                    ? '可以浏览、收藏和搜索，原件保持不变。'
                    : edit.allowWrite
                      ? '在图库删除时，原件会从原目录移入回收站。'
                      : '此目录仅开放读取权限。'}
                </small>
              </span>
            </label>
          ))}
        </div>
        {mode === 'rw' && edit.mode !== mode && (
          <label className="confirmWrite">
            <input type="checkbox" checked={confirmed} onChange={(e) => confirm(e.target.checked)} />
            我了解删除会影响原文件和使用它的其他应用
          </label>
        )}
        <div className="folderButtons">
          <button className="soft" disabled={busy} onClick={() => select(undefined)}>
            取消
          </button>
          <button
            className="primary"
            disabled={busy || mode === edit.mode || (mode === 'rw' && !confirmed)}
            onClick={apply}
          >
            {edit.mode ? '保存权限' : '确认添加'}
          </button>
        </div>
      </section>
    )
  if (bin)
    return (
      <section className="folderPanel">
        <div className="row">
          <h3>回收站</h3>
          <button
            className="soft"
            onClick={() => {
              setBin(false)
              setPurge(undefined)
            }}
          >
            返回目录
          </button>
        </div>
        <p>{store.trash.length ? '不会自动清空。恢复时不会覆盖同名文件。' : '回收站为空。'}</p>
        {store.trash.map((item) => {
          const root = store.folders.find((f) => f.id === item.mount)
          return (
            <div key={item.id} className="trashed">
              <small>
                {root?.name} · {new Date(item.created).toLocaleDateString('zh-CN')}
              </small>
              <strong>{item.title}</strong>
              {root?.mode !== 'rw' ? (
                <p>恢复或永久删除需要目录读写权限。</p>
              ) : purge === item.id ? (
                <>
                  <p>永久删除后无法恢复，确定删除这份原件吗？</p>
                  <div className="folderButtons">
                    <button className="soft" disabled={busy} onClick={() => setPurge(undefined)}>
                      取消
                    </button>
                    <button className="soft danger" disabled={busy} onClick={() => handle(item, 'purge')}>
                      确认永久删除
                    </button>
                  </div>
                </>
              ) : (
                <div className="folderButtons">
                  <button
                    className="soft danger"
                    disabled={busy || showcase}
                    onClick={() => setPurge(item.id)}
                  >
                    永久删除
                  </button>
                  <button className="soft" disabled={busy} onClick={() => handle(item, 'restore')}>
                    恢复原件
                  </button>
                </div>
              )}
            </div>
          )
        })}
      </section>
    )
  return (
    <section className="folderPanel">
      <div className="row">
        <h3>图库目录</h3>
        {!showcase && (
          <button className="soft" onClick={openPicker}>
            选择文件夹
          </button>
        )}
      </div>
      {store.folders.map((f) => (
        <button
          key={f.id}
          className="folderRow"
          onClick={() => {
            if (!showcase && !f.mode) return openPicker()
            select(f)
            choose(f.mode ?? 'ro')
            confirm(false)
          }}
        >
          <Folder size={19} />
          <strong>
            {f.name}
            {!!f.selection?.length && (
              <span className="sourceSummary">
                {f.selection
                  .map((c) => (c.relative || '整个目录') + (c.unavailable ? '（不可访问）' : ''))
                  .join('、')}
              </span>
            )}
          </strong>
          <small>
            {f.mode === 'rw' ? (
              <>
                <Pencil size={13} />
                读写
              </>
            ) : f.mode === 'ro' ? (
              <>
                <LockKeyhole size={13} />
                只读
              </>
            ) : (
              '添加目录'
            )}
          </small>
          <ChevronRight size={15} />
        </button>
      ))}
      <button className="folderRow" onClick={() => setBin(true)}>
        <Trash2 size={18} />
        <strong>回收站</strong>
        <small>{store.trash.length} 项</small>
        <ChevronRight size={15} />
      </button>
    </section>
  )
}
