import { desktop } from './library'
import { showcase } from './library'
import { DemoFolderTree } from './DemoFolderTree'
import { useEffect, useState, type ReactNode } from 'react'
import {
  ArrowUp,
  ArrowLeft,
  FolderPlus,
  ChevronRight,
  Folder,
  FolderOpen,
  LockKeyhole,
  X,
} from 'lucide-react'
import type { FolderInfo, Choice, BrowsePage, useFolders } from './Folders'

type Store = ReturnType<typeof useFolders>
type Props = {
  store: Store
  children?: ReactNode
  onTreeSave?: () => void
  done: (message: string) => Promise<void>
}
const covers = (a: string, b: string) => a === '' || a === b || b.startsWith(a + '/')
const leaf = (relative: string) => relative.split('/').at(-1)
const label = (choice: Choice) => choice.relative || '整个目录'

type Step = { kind: 'sources' } | { kind: 'add' | 'edit' | 'tree'; id: string }
const full = (f: FolderInfo) => !!f.selection?.some((c) => c.relative === '')

export function FolderPicker({ store, done, onTreeSave, children }: Props) {
  const [step, setStep] = useState<Step | undefined>(() =>
    showcase && location.hash === '#folder-tree' && store.folders[0]?.mode
      ? { kind: 'tree', id: store.folders[0].id }
      : undefined,
  )
  const active = store.folders.filter((f) => f.mode)
  const count = active.reduce((n, f) => n + (f.selection?.length ?? 0), 0)
  const available = store.folders.filter((f) => !full(f))
  const current = step && step.kind !== 'sources' ? store.folders.find((f) => f.id === step.id) : undefined
  const docker = showcase || store.folders.some((f) => f.containerPath)
  function open(next?: Step) {
    if (showcase)
      history.replaceState(
        null,
        '',
        location.pathname +
          location.search +
          (next?.kind === 'tree' && next.id === '0' ? '#folder-tree' : '#folders'),
      )
    setStep(next)
    window.scrollTo(0, 0)
  }
  async function add() {
    if (!desktop) return open({ kind: 'sources' })
    if (await store.pick()) await done('已添加并扫描文件夹')
  }
  const edit = (f: FolderInfo) => open({ kind: showcase ? 'tree' : 'edit', id: f.id })
  const back = () => open(step?.kind === 'add' ? { kind: 'sources' } : undefined)
  if (showcase && step?.kind === 'tree' && current?.mode)
    return (
      <DemoFolderTree
        key={current.id}
        root={current}
        back={() => open()}
        range={() => open({ kind: 'edit', id: current.id })}
        saved={() => onTreeSave?.()}
      />
    )
  return (
    <>
      <section className="tool folderPage">
        <div className="heading">
          <h1>图库文件夹</h1>
          {!step ? (
            <button className="primary" onClick={add} disabled={store.saving}>
              <FolderPlus size={17} />
              添加文件夹
            </button>
          ) : (
            <button className="soft" disabled={store.saving} onClick={back}>
              <ArrowLeft size={16} />
              返回
            </button>
          )}
        </div>
        {!step ? (
          <>
            <p className="intro">
              {count ? '已加入 ' + count + ' 个文件夹，包含其中的子目录。' : '还没有加入文件夹。'}{' '}
              只扫描已加入的范围，原件留在原处。
            </p>
            {desktop && !!store.offline?.length && (
              <p role="alert">
                暂时无法访问 {store.offline.join('、')}。请接回磁盘后重新打开应用，或重新添加原文件夹。
              </p>
            )}
            {desktop && store.saving && <p role="status">正在读取所选文件夹…</p>}
            <div className="folderInventory">
              {active.map((f) => (
                <button key={f.id} className="folderSource" onClick={() => edit(f)}>
                  <FolderOpen size={21} />
                  <span>
                    <strong>{f.name}</strong>
                    {f.selection?.map((c) => (
                      <small key={c.relative} className={c.unavailable ? 'unavailable' : ''}>
                        {[f.containerPath, c.relative].filter(Boolean).join('/') || '整个目录'}
                        {c.unavailable ? ' · 不可访问' : ''}
                      </small>
                    ))}
                  </span>
                  <small>{f.mode === 'rw' ? '读写' : '只读'}</small>
                  <span className="sourceAction">
                    {showcase ? '相册归属' : '管理'}
                    <ChevronRight size={15} />
                  </span>
                </button>
              ))}
              {!active.length && (
                <button className="folderSource" onClick={add} disabled={store.saving}>
                  <Folder size={21} />
                  <span>
                    <strong>选择第一个文件夹</strong>
                    <small>
                      {desktop ? (
                        '从电脑或外接硬盘选择 · 可写时默认读写'
                      ) : (
                        <>可用来源 {store.folders.length} 个 · 默认只读</>
                      )}
                    </small>
                  </span>
                  <ChevronRight size={16} />
                </button>
              )}
            </div>
          </>
        ) : step.kind === 'sources' ? (
          <>
            <h2>添加文件夹</h2>
            <p className="intro">
              {showcase
                ? '这里仅展示合成示例。'
                : docker
                  ? '这里只显示 Docker 已映射并登记的目录。'
                  : '这里只显示服务端已授权的目录。'}
              选择一个来源，再勾选整个目录或其中的子文件夹。
            </p>
            <div className="folderInventory">
              {[...available, ...store.folders.filter(full)].map((f) => (
                <button
                  className="folderSource"
                  key={f.id}
                  onClick={() => (full(f) ? edit(f) : open({ kind: 'add', id: f.id }))}
                >
                  <Folder size={21} />
                  <span>
                    <strong>{f.name}</strong>
                    {f.containerPath && <small>{f.containerPath}</small>}
                    <small>{full(f) ? '已全部加入' : f.mode ? '已加入部分文件夹' : '尚未加入'}</small>
                  </span>
                  <span className="sourceAction">
                    {full(f) ? '管理' : '选择'}
                    <ChevronRight size={15} />
                  </span>
                </button>
              ))}
            </div>
            {!available.length && <p>当前没有可新增的文件夹。已加入整个目录时，下级文件夹会自动包含在内。</p>}
          </>
        ) : (
          current && (
            <section className="folderSelection">
              <h2>
                {step.kind === 'edit' ? '管理' : '添加到图库'} · {current.name}
              </h2>
              {current.containerPath && <code>{current.containerPath}</code>}
              <Picker
                key={step.kind + current.id + current.revision}
                root={current}
                store={store}
                done={async (message) => {
                  if (showcase) {
                    onTreeSave?.()
                    if (current.mode) return open({ kind: 'tree', id: current.id })
                  }
                  open()
                  await done(message)
                }}
                adding={step.kind === 'add'}
              />
            </section>
          )
        )}
        {desktop && !step && (
          <p className="intro">
            可在「管理」里切换只读和读写。移出图库会保留磁盘原件。读写时删除会将原件移入回收站。
          </p>
        )}
        {!desktop && !showcase && (!step || step.kind === 'sources') && (
          <details className="mappingHelp">
            <summary>找不到要添加的文件夹？</summary>
            {docker ? (
              <p>
                在 Docker 中将照片的父目录（如 /share/Photos）只读映射到 /photos，重建 One Pic
                后再打开这里。新增映射还需在 <code>ONEPIC_MOUNTS</code> 中登记容器路径。请勿映射整个 NAS。
              </p>
            ) : (
              <p>请在运行 One Pic 的设备上配置媒体目录。更改配置后重新启动服务。</p>
            )}
          </details>
        )}
      </section>
      {(!showcase || !step) && children}
    </>
  )
}

function dockerHint(root: FolderInfo) {
  return root.containerPath || showcase
    ? '映射或系统权限只允许读取。需同时开通 Docker 卷写入和来源的 allowWrite。'
    : '当前来源只允许读取。'
}
function Picker({ root, store, done, adding }: Props & { root: FolderInfo; adding: boolean }) {
  const original = root.selection ?? []
  // Additions cannot drop an earlier selection, even when a parent is toggled twice.
  const [pending, setSelected] = useState<Choice[]>(adding ? [] : original)
  const selected = adding
    ? [...original.filter((c) => !pending.some((p) => covers(p.relative, c.relative))), ...pending]
    : pending
  const included = (choice: Choice) => adding && original.some((c) => covers(c.relative, choice.relative))
  const [mode, setMode] = useState(root.mode ?? 'ro')
  const [confirmed, confirm] = useState(false)
  const [page, setPage] = useState<BrowsePage>()
  const [location, go] = useState({ relative: '', after: '' })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const busy = store.saving
  const missing = selected.some((c) => c.unavailable)
  const changed =
    selected.length !== original.length || selected.some((c) => !original.some((o) => o.token === c.token))
  const removing = original.some((c) => !selected.some((next) => covers(next.relative, c.relative)))
  const canSave =
    (changed || mode !== root.mode) &&
    (selected.length > 0 || !!root.mode) &&
    (!selected.length || mode === 'ro' || confirmed) &&
    !missing &&
    selected.length <= 128
  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError('')
    if (!location.after) setPage(undefined)
    store
      .browse(root.id, location, controller.signal)
      .then((next) => {
        if (controller.signal.aborted || !next) return
        setPage((old) =>
          location.after && old ? { ...next, entries: [...old.entries, ...next.entries] } : next,
        )
      })
      .catch(() => {
        if (!controller.signal.aborted) setError('无法读取此目录，请检查映射和读取权限。')
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [root.id, location])
  function toggle(choice: Choice) {
    confirm(false)
    setSelected((old) =>
      old.some((c) => c.token === choice.token)
        ? old.filter((c) => c.token !== choice.token)
        : [
            ...old.filter(
              (c) => !covers(c.relative, choice.relative) && !covers(choice.relative, c.relative),
            ),
            choice,
          ],
    )
  }
  function checkbox(choice: Choice) {
    return (
      <input
        type="checkbox"
        checked={included(choice) || selected.some((c) => c.token === choice.token)}
        ref={(input) => {
          if (input)
            input.indeterminate = selected.some(
              (c) => c.relative !== choice.relative && covers(choice.relative, c.relative),
            )
        }}
        aria-label={'选择' + label(choice)}
        disabled={busy || choice.unavailable || included(choice)}
        onChange={() => toggle(choice)}
      />
    )
  }
  async function apply() {
    if (!canSave || busy) return
    const ok = await store.bind(root, selected, mode, confirmed, removing)
    if (ok) await done(selected.length ? '已更新文件夹并扫描图库' : '已移出图库，原件已保留')
  }
  const parent = location.relative.split('/').slice(0, -1).join('/')
  return (
    <section className="picker">
      {adding && !!original.length && (
        <p>已加入的范围和权限会保留。如需缩小范围或更改权限，请返回「管理」。</p>
      )}
      <p>点击名称进入下一层。勾选文件夹会包含所有子目录。</p>
      <div className="pickBox">
        <div className="pickPath">
          <button
            title="上一级"
            disabled={!location.relative || busy}
            onClick={() => go({ relative: parent, after: '' })}
          >
            <ArrowUp size={17} />
          </button>
          <strong>
            {root.name}
            {location.relative ? ' / ' + location.relative.split('/').join(' / ') : ''}
          </strong>
        </div>
        {page && (
          <label className="pickEntry pickAll">
            {checkbox(page.current)}
            <FolderOpen size={18} />
            {location.relative ? '选择当前文件夹' : '选择整个目录'}
          </label>
        )}
        <div className="pickList" key={location.relative}>
          {page?.entries.map((choice) => (
            <div className="pickEntry" key={choice.relative}>
              {checkbox(choice)}
              <button
                disabled={busy || choice.unavailable}
                onClick={() => go({ relative: choice.relative, after: '' })}
              >
                <Folder size={18} />
                <span>{leaf(choice.relative)}</span>
                {choice.unavailable ? <small>不可访问</small> : <ChevronRight size={16} />}
              </button>
            </div>
          ))}
          {page && !page.entries.length && !loading && (
            <p>没有下级文件夹。可勾选上方目录来加入其中的照片和视频。</p>
          )}
          {loading && <p role="status">正在读取文件夹…</p>}
          {error ? (
            <p role="alert">
              {error}{' '}
              <button className="textBtn" onClick={() => go({ ...location })}>
                重试
              </button>
            </p>
          ) : (
            !loading &&
            page?.after && (
              <button className="textBtn" onClick={() => go({ ...location, after: page.after! })}>
                显示更多文件夹
              </button>
            )
          )}
        </div>
      </div>
      {!adding && selected.some((c) => covers(c.relative, location.relative)) && page?.entries.length ? (
        <p className="scopeHint">当前目录已包含下方所有内容。单独勾选子目录会替换已选的上级目录。</p>
      ) : null}
      <div className="row">
        <strong>
          {adding ? '本次选择' : '已选'} {pending.length} 项
        </strong>
        {!!pending.length && (
          <button
            disabled={busy}
            onClick={() => {
              setSelected([])
              confirm(false)
            }}
          >
            清空选择
          </button>
        )}
      </div>
      <div className="picked">
        {pending.map((c) => (
          <button key={c.token} disabled={busy} title={'取消选择 ' + label(c)} onClick={() => toggle(c)}>
            {label(c)}
            {c.unavailable ? '（不可访问）' : ''}
            <X size={14} />
          </button>
        ))}
      </div>
      {missing && <p role="alert">请在管理中移除不可访问的目录，或检查授权后重试。</p>}
      {selected.length > 128 && <p role="alert">每个映射最多选择 128 个文件夹。</p>}
      {!!selected.length &&
        (root.allowWrite && !(adding && root.mode) ? (
          <div className="choices">
            <span>所选目录权限</span>
            {(['ro', 'rw'] as const).map((m) => (
              <button
                disabled={busy}
                key={m}
                aria-pressed={mode === m}
                onClick={() => {
                  setMode(m)
                  confirm(false)
                }}
              >
                {m === 'ro' ? '只读' : '读写'}
              </button>
            ))}
          </div>
        ) : (
          <p className="pickLock">
            <LockKeyhole size={14} />
            {mode === 'rw'
              ? '沿用读写权限'
              : !root.allowWrite
                ? desktop
                  ? '当前仅有读取权限。请检查磁盘权限后，从「添加文件夹」重新授权原目录。'
                  : dockerHint(root)
                : '只读 · 保留所有原件'}
          </p>
        ))}
      {mode === 'rw' && !!selected.length && (
        <label className="confirmWrite">
          <input
            type="checkbox"
            disabled={busy}
            checked={confirmed}
            onChange={(e) => confirm(e.target.checked)}
          />
          我了解读写适用于此来源下的所有已选文件夹，删除会移走原件
        </label>
      )}
      {removing && (
        <p className="scopeWarning">未选中的内容将移出图库，其预览和识别索引会清理，磁盘原件保留。</p>
      )}
      <div className="folderButtons">
        <button className="primary" disabled={!canSave || busy} onClick={apply}>
          {busy
            ? '正在更新图库…'
            : !selected.length && root.mode
              ? '确认移出图库'
              : removing
                ? '确认更改范围'
                : adding
                  ? showcase
                    ? '添加并设置相册'
                    : '添加并扫描'
                  : '保存并扫描'}
        </button>
      </div>
    </section>
  )
}
