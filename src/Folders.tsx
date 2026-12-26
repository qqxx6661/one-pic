import { desktop } from './library'
import { useState } from 'react'
import { ChevronRight, Trash2 } from 'lucide-react'
import { showcase, type Media } from './library'
import { simulation } from './operations'

type Mode = 'ro' | 'rw'
export type Choice = { relative: string; token?: string; unavailable?: boolean }
export type BrowsePage = { current: Choice; entries: Choice[]; after: string | null }
export type FolderInfo = {
  id: string
  name: string
  mode: Mode | null
  allowWrite: boolean
  shared?: boolean
  containerPath?: string
  revision?: string
  selection?: Choice[]
}
type Trashed = { id: string; mount: string; title: string; created: number }
type Storage = { notices?: number; folders: FolderInfo[]; trash: Trashed[]; offline?: string[] }
type Action = 'restore' | 'purge'

export function useFolders(lock: () => void, toast: (text: string) => void) {
  const [data, set] = useState<Storage>({ folders: simulation?.folders ?? [], trash: [] })
  const [saving, setSaving] = useState(false)
  async function refresh() {
    if (showcase) return
    const res = await fetch('/api/v1/folders')
    if (!res.ok) throw Error()
    const result: Storage = await res.json()
    set(result)
    return result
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
    async pick(selectOnly = false) {
      if (!desktop || saving) return false
      setSaving(true)
      try {
        const r = await fetch('/api/v1/desktop', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: selectOnly ? 'select' : 'add' }),
        })
        if (r.status === 401) {
          lock()
          return false
        }
        if (r.status === 204) return false
        if (!r.ok) throw Error()
        await refresh()
        if (selectOnly) return (await r.json()).id as string
        return true
      } catch {
        toast('未能添加，请检查目录授权、磁盘连接或是否与已选文件夹重叠。')
        return false
      } finally {
        setSaving(false)
      }
    },
    saving,
    refresh,
    async browse(
      id: string,
      location: { relative: string; after: string },
      signal: AbortSignal,
    ): Promise<BrowsePage | undefined> {
      if (showcase) return simulation!.browse(id, location.relative)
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
      shared?: boolean,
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
          ...(shared !== undefined && { shared }),
        },
        () => {
          simulation!.bind(folder.id, selection, mode)
          return { ...data, folders: [...simulation!.folders] }
        },
      )
      if (!ok) await refresh().catch(() => {})
      return ok
    },
    remove(item: Media) {
      return write('media/' + item.id + '/trash', { confirm: 'trash', version: item.version }, () => {
        simulation!.trash(item.id, true)
        return {
          ...data,
          trash: [
            { id: item.id, mount: simulation!.mountOf(item.id), title: item.title, created: Date.now() },
            ...data.trash,
          ],
        }
      })
    },
    handle(item: Trashed, action: Action) {
      return write('trash/' + item.id + '/' + action, { confirm: action }, () => {
        simulation!.trash(item.id, false)
        return { ...data, trash: data.trash.filter((t) => t.id !== item.id) }
      })
    },
  }
}
type Props = {
  store: ReturnType<typeof useFolders>
  changed: (text: string) => Promise<void>
}

export function Trash({ store, changed }: Props) {
  const [purge, setPurge] = useState<string>()
  const [bin, setBin] = useState(false)
  const busy = store.saving
  async function handle(item: Trashed, action: Action) {
    if (await store.handle(item, action)) {
      setPurge(undefined)
      await changed(action === 'restore' ? '已恢复到原位置' : '已永久删除')
    }
  }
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
    <button className="folderRow" onClick={() => setBin(true)}>
      <Trash2 size={18} />
      <strong>回收站</strong>
      <small>{store.trash.length} 项</small>
      <ChevronRight size={15} />
    </button>
  )
}
