import { useState } from 'react'
import { ArrowUp, CheckSquare, ChevronRight, FolderOpen, FolderPlus, LockKeyhole, PencilLine } from 'lucide-react'
import { desktop } from './library'
import type { Choice, BrowsePage, useFolders } from './Folders'
import { leafName, type Role } from './demoTree'
import { configure, fromDisk, pathFor, request, type Folder, type Preview } from './directoryModel'
import { DirectorySearch } from './DemoFolderTree'

export function DirectorySource({
  roots,
  kind,
  pick,
  store,
  resumed,
}: {
  resumed: (message?: string) => void
  roots: Folder[]
  kind: Role
  pick: (root: Folder, paths: string[]) => void
  store: ReturnType<typeof useFolders>
}) {
  const [restore, setRestore] = useState<Preview>()
  const [busy, wait] = useState(false)
  const [progress, setProgress] = useState('')
  const [error, fail] = useState('')
  const [query, setQuery] = useState('')
  const [batchRoots, setBatchRoots] = useState(false)
  const [pickedRoots, setPickedRoots] = useState<string[]>([])
  const [browser, setBrowser] = useState<{ root: Folder; page: BrowsePage }>()
  const [checkedSubs, setCheckedSubs] = useState<Map<string, Choice>>(new Map())

  async function run(fn: () => Promise<void>) {
    if (busy) return
    fail('')
    setProgress('')
    wait(true)
    try {
      await fn()
    } catch (e) {
      fail(e instanceof Error ? e.message : '读取失败，请重试')
    } finally {
      wait(false)
      setProgress('')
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

  async function openFolder(root: Folder, relative = '', after = '', choice?: Choice) {
    const page = await store.browse(root.id, { relative, after }, new AbortController().signal)
    if (!page) throw Error('无法访问，请检查授权。')
    if (after && browser && browser.root.id === root.id && browser.page.current.relative === relative) {
      setBrowser({
        root,
        page: { ...page, entries: [...browser.page.entries, ...page.entries] },
      })
      return
    }
    // No subdirectories: skip the directory picker and go directly to preview/confirm.
    if (!page.entries.length) {
      await preview(root.id, choice ?? (relative ? page.current : undefined))
      return
    }
    setCheckedSubs(new Map())
    setBrowser({ root, page })
  }

  async function batchAddTargets(targets: Array<{ root: Folder; base?: Choice; label: string }>) {
    if (!targets.length) return
    let addedTargets = 0
    let addedFolders = 0
    const skipped: string[] = []
    for (let i = 0; i < targets.length; i++) {
      const item = targets[i]
      setProgress(`正在添加 (${i + 1} / ${targets.length})：${item.label}…`)
      try {
        const result = await request<Preview>('previewFolders', {
          mount: item.root.id,
          base: item.base,
        })
        if (result.resume) {
          await request('saveFolders', {
            mount: result.root.id,
            revision: result.root.version,
            base: result.base,
            resume: true,
            changes: [],
          })
          addedTargets++
          continue
        }
        if (!result.rows.length) {
          skipped.push(item.label)
          continue
        }
        if (kind === 'inbox' && result.rows.every((r) => !r.canWrite)) {
          skipped.push(item.label)
          continue
        }
        const diskRoot = fromDisk(result.root, result)
        await configure(
          diskRoot,
          result.rows.map((r) => {
            const role: Role = r.canWrite ? kind : 'album'
            return {
              path: r.path,
              role,
              name: leafName(r.path) || diskRoot.name,
              access: !r.canWrite ? 'ro' : role === 'inbox' ? 'rw' : 'ro',
            }
          }),
        )
        addedTargets++
        addedFolders += result.rows.length
      } catch {
        skipped.push(item.label)
      }
    }
    if (!addedTargets) throw Error('所选目录没有可新添加的文件夹，或权限不满足要求。')
    resumed(
      `已批量添加 ${addedTargets} 处来源${addedFolders ? `（共 ${addedFolders} 个文件夹）` : ''}` +
        (skipped.length ? `，跳过 ${skipped.length} 处` : ''),
    )
  }

  const isRootAdded = (root: Folder) => !!root.disk?.info.selection.some((c) => !c.relative)
  const isLocked = (root: Folder) => kind === 'inbox' && (!root.allowWrite || root.mode === 'ro')

  const term = query.trim().toLowerCase()
  const sortedRoots = [...roots]
    .sort((a, b) => Number(isRootAdded(a)) - Number(isRootAdded(b)))
    .filter((root) => !term || root.name.toLowerCase().includes(term) || pathFor(root).toLowerCase().includes(term))

  const eligibleUnadded = sortedRoots.filter((r) => !isRootAdded(r) && !isLocked(r))

  function toggleSub(c: Choice) {
    setCheckedSubs((old) => {
      const next = new Map(old)
      if (next.has(c.relative)) next.delete(c.relative)
      else next.set(c.relative, c)
      return next
    })
  }

  function toggleRoot(id: string) {
    setPickedRoots((old) => (old.includes(id) ? old.filter((x) => x !== id) : [...old, id]))
  }

  return (
    <div className="mountOptions">
      {busy && <p role="status">{progress || '正在读取文件夹…'}</p>}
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
                resumed('已恢复原有扫描范围')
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
            disabled={busy}
            onClick={() => {
              setCheckedSubs(new Map())
              if (browser.page.current.relative) {
                const parent = browser.page.current.relative.split('/').slice(0, -1).join('/')
                void run(() => openFolder(browser.root, parent))
              } else {
                setBrowser(undefined)
              }
            }}
          >
            <ArrowUp size={16} />
            {browser.page.current.relative ? '返回上级' : '返回来源列表'}
          </button>
          <div className="subBrowserHead">
            <div>
              <strong>{leafName(browser.page.current.relative) || browser.root.name}</strong>
              <small>{pathFor(browser.root, browser.page.current.relative)}</small>
            </div>
            <button
              className="primary"
              disabled={busy}
              onClick={() => void run(() => preview(browser.root.id, browser.page.current))}
            >
              添加整个目录
            </button>
          </div>
          <div className="subBatchBar">
            <label className="batchAuto">
              <input
                type="checkbox"
                disabled={busy}
                checked={
                  browser.page.entries.length > 0 &&
                  browser.page.entries.every((e) => e.unavailable || checkedSubs.has(e.relative))
                }
                onChange={(e) => {
                  if (e.target.checked) {
                    const next = new Map<string, Choice>()
                    for (const item of browser.page.entries) if (!item.unavailable) next.set(item.relative, item)
                    setCheckedSubs(next)
                  } else {
                    setCheckedSubs(new Map())
                  }
                }}
              />
              全选当前页子目录（{browser.page.entries.length}）
            </label>
            {checkedSubs.size > 0 && (
              <button
                className="primary"
                disabled={busy}
                onClick={() => {
                  const chosen = [...checkedSubs.values()]
                  if (chosen.length === 1) {
                    void run(() => preview(browser.root.id, chosen[0]))
                  } else {
                    void run(() =>
                      batchAddTargets(
                        chosen.map((c) => ({
                          root: browser.root,
                          base: c,
                          label: leafName(c.relative) || browser.root.name,
                        })),
                      ),
                    )
                  }
                }}
              >
                {checkedSubs.size === 1 ? '预览已选子目录' : `批量添加已选 ${checkedSubs.size} 个子目录`}
              </button>
            )}
          </div>
          {browser.page.entries.map((c) => (
            <div key={c.relative} className="subDirRow">
              <input
                type="checkbox"
                aria-label={'选择子目录 ' + (leafName(c.relative) || c.relative)}
                disabled={busy || c.unavailable}
                checked={checkedSubs.has(c.relative)}
                onChange={() => toggleSub(c)}
              />
              <button
                className="mountOption"
                disabled={busy || c.unavailable}
                onClick={() => void run(() => openFolder(browser.root, c.relative, '', c))}
              >
                <FolderOpen size={18} />
                <span>{leafName(c.relative) || c.relative}</span>
                <ChevronRight size={14} />
              </button>
            </div>
          ))}
          {browser.page.after && (
            <button
              className="soft"
              disabled={busy}
              onClick={() => void run(() => openFolder(browser.root, browser.page.current.relative, browser.page.after!))}
            >
              加载更多子目录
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
          {(roots.length > 6 || eligibleUnadded.length > 1) && (
            <div className="sourceToolbar">
              {roots.length > 6 && <DirectorySearch query={query} search={setQuery} />}
              {eligibleUnadded.length > 1 && (
                <button
                  className={batchRoots ? 'primary' : 'soft'}
                  disabled={busy}
                  onClick={() => {
                    setBatchRoots((on) => !on)
                    setPickedRoots([])
                  }}
                >
                  <CheckSquare size={15} />
                  {batchRoots ? '退出批量选择' : '批量选择来源'}
                </button>
              )}
            </div>
          )}
          {batchRoots && (
            <div className="subBatchBar">
              <label className="batchAuto">
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={
                    eligibleUnadded.length > 0 && eligibleUnadded.every((r) => pickedRoots.includes(r.id))
                  }
                  onChange={(e) =>
                    setPickedRoots(e.target.checked ? eligibleUnadded.map((r) => r.id) : [])
                  }
                />
                全选未添加来源（{eligibleUnadded.length}）
              </label>
              {pickedRoots.length > 0 && (
                <button
                  className="primary"
                  disabled={busy}
                  onClick={() => {
                    const chosen = roots.filter((r) => pickedRoots.includes(r.id))
                    void run(() =>
                      batchAddTargets(chosen.map((root) => ({ root, label: root.name }))),
                    )
                  }}
                >
                  批量添加已选 {pickedRoots.length} 个来源
                </button>
              )}
            </div>
          )}
          {sortedRoots.map((root) => {
            const locked = isLocked(root)
            const added = isRootAdded(root)
            const accessLabel = root.allowWrite ? '读写' : '只读'
            const canBatch = batchRoots && !locked && !added
            return (
              <div className={batchRoots ? 'subDirRow' : 'sourceChoices'} key={root.id}>
                {batchRoots && (
                  <input
                    type="checkbox"
                    aria-label={'选择来源 ' + root.name}
                    disabled={busy || !canBatch}
                    checked={pickedRoots.includes(root.id)}
                    onChange={() => toggleRoot(root.id)}
                  />
                )}
                <button
                  className="mountOption"
                  disabled={busy || locked}
                  onClick={() => {
                    if (canBatch) {
                      toggleRoot(root.id)
                    } else {
                      void run(() => openFolder(root))
                    }
                  }}
                >
                  <FolderOpen size={21} />
                  <span>
                    <strong>
                      {root.name}
                      {added && <small className="sourceTag">已添加</small>}
                    </strong>
                    <small>
                      {pathFor(root)} ·{' '}
                      {root.allowWrite ? <PencilLine size={12} /> : <LockKeyhole size={12} />} {accessLabel}
                    </small>
                    {locked && <small>仅可读取，只能关联完整相册</small>}
                  </span>
                  <ChevronRight size={16} />
                </button>
              </div>
            )
          })}
          {!sortedRoots.length && !desktop && (
            <p>{roots.length ? '没有匹配的来源文件夹。' : '请先在服务器配置图库目录。'}</p>
          )}
        </>
      )}
    </div>
  )
}
