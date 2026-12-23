import { useState } from 'react'
import { ArrowUp, ChevronRight, FolderOpen, FolderPlus } from 'lucide-react'
import { desktop } from './library'
import type { Choice, BrowsePage, useFolders } from './Folders'
import type { Role } from './demoTree'
import { fromDisk, pathFor, request, type Folder, type Preview } from './directoryModel'

export function DirectorySource({
  roots,
  kind,
  pick,
  store,
  resumed,
}: {
  resumed: () => void
  roots: Folder[]
  kind: Role
  pick: (root: Folder, paths: string[]) => void
  store: ReturnType<typeof useFolders>
}) {
  const [restore, setRestore] = useState<Preview>()
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const [browser, setBrowser] = useState<{ root: Folder; page: BrowsePage }>()
  async function run(fn: () => Promise<void>) {
    if (busy) return
    fail('')
    wait(true)
    try {
      await fn()
    } catch (e) {
      fail(e instanceof Error ? e.message : '读取失败，请重试')
    } finally {
      wait(false)
    }
  }
  async function preview(mount: string, base?: Choice) {
    const result = await request<Preview>('previewFolders', { mount, base })
    if (result.resume) {
      setRestore(result)
      return
    }
    if (!result.rows.length)
      throw Error(
        result.protectedRows.length
          ? '此范围已有相册或个人图库，已保留原有归属。'
          : '该范围没有尚未添加的文件夹。',
      )
    if (kind === 'inbox' && result.rows.every((r) => !r.canWrite))
      throw Error('此范围只读，只能关联完整相册。请返回上一步或在更多设置中检查授权。')
    pick(
      fromDisk(result.root, result),
      result.rows.map((r) => r.path),
    )
  }
  function browse(root: Folder, relative = '', after = '') {
    void run(async () => {
      const page = await store.browse(root.id, { relative, after }, new AbortController().signal)
      if (!page) throw Error('无法访问，请检查授权。')
      setBrowser({ root, page })
    })
  }
  const button = (root: Folder, base?: Choice) => {
    const locked = kind === 'inbox' && (!root.allowWrite || root.mode === 'ro')
    return (
      <button
        className="mountOption"
        key={root.id + '/' + base?.relative}
        disabled={busy || locked}
        onClick={() => void run(() => preview(root.id, base))}
      >
        <FolderOpen size={21} />
        <span>
          <strong>{base?.relative || root.name}</strong>
          <small>{pathFor(root, base?.relative)}</small>
          {locked && <small>仅可读取，只能关联完整相册</small>}
        </span>
        <ChevronRight size={16} />
      </button>
    )
  }
  return (
    <div className="mountOptions">
      {busy && <p role="status">正在读取文件夹…</p>}
      {error && (
        <p role="alert" className="mountWarning">
          {error}
        </p>
      )}
      {restore ? (
        <div className="sourceChoices">
          <button className="mountBack" disabled={busy} onClick={() => setRestore(undefined)}>
            <ArrowUp size={16} />
            返回
          </button>
          <strong>{pathFor(fromDisk(restore.root, restore), restore.base.relative)}</strong>
          <p>这里有已停用的扫描范围。恢复将沿用原有相册、待整理和移出记录。</p>
          <button
            className="primary"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await request('saveFolders', {
                  mount: restore.root.id,
                  revision: restore.root.version,
                  base: restore.base,
                  resume: true,
                  changes: [],
                })
                resumed()
              })
            }
          >
            {restore.root.mode === 'rw' ? '按现有读写授权恢复' : '只读恢复，可在更多设置中开启读写'}
          </button>
        </div>
      ) : browser ? (
        <>
          <button
            className="mountBack"
            onClick={() =>
              browser.page.current.relative
                ? browse(browser.root, browser.page.current.relative.split('/').slice(0, -1).join('/'))
                : setBrowser(undefined)
            }
          >
            <ArrowUp size={16} />
            返回上级
          </button>
          <p className="mountHint">{pathFor(browser.root, browser.page.current.relative)}</p>
          <button
            className="primary"
            disabled={busy}
            onClick={() => void run(() => preview(browser.root.id, browser.page.current))}
          >
            选择此目录并预览
          </button>
          {browser.page.entries.map((c) => (
            <button
              key={c.relative}
              className="mountOption"
              disabled={busy || c.unavailable}
              onClick={() => browse(browser.root, c.relative)}
            >
              <FolderOpen size={18} />
              <span>{c.relative.split('/').at(-1)}</span>
              <ChevronRight size={14} />
            </button>
          ))}
          {browser.page.after && (
            <button
              className="soft"
              onClick={() => browse(browser.root, browser.page.current.relative, browser.page.after!)}
            >
              下一页
            </button>
          )}
        </>
      ) : (
        <>
          {desktop && (
            <button
              className="mountOption"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const id = await store.pick(true)
                  if (typeof id === 'string') await preview(id)
                })
              }
            >
              <FolderPlus size={21} />
              <span>
                <strong>选择本机文件夹</strong>
                <small>系统授权后预览，确认才开始收录。</small>
              </span>
              <ChevronRight size={16} />
            </button>
          )}
          {roots.map((root) => (
            <div className="sourceChoices" key={root.id}>
              {root.disk!.info.selection.length
                ? root.disk!.info.selection.map((c) => button(root, c))
                : button(root)}
              {!root.selection?.some((c) => !c.relative) && (
                <button className="textBtn" disabled={busy} onClick={() => browse(root)}>
                  选择「{root.name}」中的子目录
                </button>
              )}
            </div>
          ))}
          {!roots.length && !desktop && <p>请先在服务器配置图库目录。</p>}
        </>
      )}
    </div>
  )
}
