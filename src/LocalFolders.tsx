import { useEffect, useRef, useState } from 'react'
import { FolderPlus, FolderOpen } from 'lucide-react'
import type { Media } from './library'
import { overlaps, pickDirectory, references, release, scanFolder, type Reference } from './localSources'

type Source = Reference & { items?: Media[]; temporary?: boolean }
export function useLocalFolders() {
  const [sources, setSources] = useState<Source[]>([])
  const [ready, setReady] = useState(false)
  const [message, note] = useState('')
  const [busy, setBusy] = useState(false)
  const [progress, count] = useState(0)
  const controller = useRef<AbortController | null>(null)
  const current = useRef<Source[]>([])
  const picker = pickDirectory()
  function update(next: Source[]) {
    current.current = next
    setSources(next)
  }
  useEffect(() => {
    let stopped = false
    references()
      .then((saved) => {
        if (!stopped) update(saved)
      })
      .catch(() => {
        if (!stopped) note('浏览器存储不可用，文件夹只能在本次打开期间使用。')
      })
      .finally(() => {
        if (!stopped) setReady(true)
      })
    return () => {
      stopped = true
      controller.current?.abort()
      for (const source of current.current) release(source.items ?? [])
    }
  }, [])
  async function connect(existing?: Source) {
    if (!ready || controller.current || (!existing && !picker)) return
    const ctl = new AbortController()
    controller.current = ctl
    count(0)
    setBusy(true)
    note('')
    try {
      // Directory pickers and permission requests need the original click gesture.
      const source: Source = existing ?? { handle: await picker!(), id: crypto.randomUUID() }
      if (
        existing &&
        source.handle.requestPermission &&
        (await source.handle.requestPermission({ mode: 'read' })) !== 'granted'
      ) {
        note('未获得读取权限，可再次连接或移除此文件夹。')
        return
      }
      if (!existing && (await overlaps(source.handle, sources))) {
        note('这个文件夹与已添加的范围重叠，请选择其他文件夹。')
        return
      }
      const items = await scanFolder(source, ctl.signal, count)
      let temporary = source.temporary
      if (!existing) {
        try {
          await references(source)
        } catch {
          temporary = true
        }
      }
      if (ctl.signal.aborted) {
        release(items)
        if (!existing && !temporary) await references(source.id)
        return
      }
      if (existing) release(existing.items ?? [])
      const linked = { ...source, items, temporary }
      update(existing ? sources.map((s) => (s.id === source.id ? linked : s)) : [...sources, linked])
      note(
        items.length
          ? '已读取 ' + items.length + ' 项，可返回图库浏览。'
          : '已连接，未找到浏览器支持的照片或视频。',
      )
    } catch (e) {
      if (ctl.signal.aborted) note('已停止扫描。')
      else if (!(e instanceof DOMException && e.name === 'AbortError'))
        note('读取失败，请检查文件夹是否仍然存在并允许访问。')
    } finally {
      controller.current = null
      setBusy(false)
    }
  }
  async function remove(source: Source) {
    if (
      busy ||
      !window.confirm('从本机图库移除「' + source.handle.name + '」？仅移除关联，磁盘上的文件保留。')
    )
      return
    setBusy(true)
    try {
      if (!source.temporary) await references(source.id)
      release(source.items ?? [])
      update(sources.filter((s) => s.id !== source.id))
      note('已移除关联，原件保留。')
    } catch {
      note('未能移除关联，请检查浏览器存储。')
    } finally {
      setBusy(false)
    }
  }
  return {
    sources,
    busy,
    scanning: busy && !!controller.current,
    ready,
    message,
    progress,
    supported: !!picker,
    connect,
    remove,
    stop: () => controller.current?.abort(),
  }
}

export function LocalFolders({
  local,
  gallery,
  importFiles,
}: {
  local: ReturnType<typeof useLocalFolders>
  gallery: () => void
  importFiles: () => void
}) {
  const { sources, busy, ready, supported } = local
  return (
    <section className="tool folderPage">
      <div className="heading">
        <h1>图库文件夹</h1>
        {supported && (
          <button className="primary" disabled={!ready || busy} onClick={() => void local.connect()}>
            <FolderPlus size={17} />
            添加文件夹
          </button>
        )}
      </div>
      <p className="intro">
        本机模式 · 只读浏览所选文件夹及子目录。不会上传、复制或修改原件。重新打开网页后，点「连接」恢复浏览。
      </p>
      {!supported && (
        <p role="status">
          此浏览器不支持选择文件夹。请在电脑上使用 Chrome 或 Edge，通过 localhost 或 HTTPS
          打开本机版。也可单独导入文件副本。
        </p>
      )}
      {busy ? (
        <div className="row">
          <p role="status">{local.scanning ? '正在读取 · ' + local.progress + ' 项' : '正在移除关联…'}</p>
          {local.scanning && (
            <button className="textBtn" onClick={local.stop}>
              停止
            </button>
          )}
        </div>
      ) : (
        local.message && <p role="status">{local.message}</p>
      )}
      <div className="folderInventory">
        {sources.map((s) => (
          <div key={s.id} className="folderSource">
            <FolderOpen size={21} />
            <span>
              <strong>{s.handle.name}</strong>
              <small>
                {s.items ? '已连接 · ' + s.items.length + ' 项' : '等待连接'} · 只读
                {s.temporary ? ' · 仅本次打开' : ''}
              </small>
            </span>
            <button className="textBtn" disabled={busy} onClick={() => void local.connect(s)}>
              {s.items ? '重新扫描' : '连接'}
            </button>
            <button className="textBtn" disabled={busy} onClick={() => void local.remove(s)}>
              移除
            </button>
          </div>
        ))}
      </div>
      <div className="folderButtons">
        <button className="soft" onClick={gallery}>
          返回图库
        </button>
        <button className="textBtn" onClick={importFiles}>
          导入文件副本
        </button>
      </div>
    </section>
  )
}
