import { useEffect, useState } from 'react'
import { ArrowUp, ChevronRight, Folder, FolderOpen, LockKeyhole, X } from 'lucide-react'
import type { FolderInfo, Choice, BrowsePage, useFolders } from './Folders'

type Store = ReturnType<typeof useFolders>
type Props = { store: Store; done: (message: string) => Promise<void> }
const covers = (a: string, b: string) => a === '' || a === b || b.startsWith(a + '/')
const leaf = (relative: string) => relative.split('/').at(-1)
const label = (choice: Choice) => choice.relative || '整个目录'

export function FolderPicker({ store, done }: Props) {
  const [id, select] = useState('')
  const root = store.folders.find((f) => f.id === id) ?? store.folders[0]
  const count = store.folders.reduce((sum, f) => sum + (f.selection?.length ?? 0), 0)
  return (
    <section className="tool folderPage">
      <div className="heading">
        <h1>图库文件夹</h1>
      </div>
      <p className="intro">
        已配置 {store.folders.length} 个媒体映射，已选 {count} 个文件夹。One Pic
        只扫描勾选的范围，包含子文件夹。
      </p>
      <div className="sourceGrid">
        <section className="sourceList">
          <h2>可用的媒体映射</h2>
          <p>先在 Docker 映射目录，再在这里选择要浏览的内容。下方路径是容器内的位置。</p>
          {store.folders.map((f) => (
            <button key={f.id} aria-pressed={root === f} disabled={store.saving} onClick={() => select(f.id)}>
              <Folder size={19} />
              <span>
                <strong>{f.name}</strong>
                {f.containerPath && <code>{f.containerPath}</code>}
                <small>
                  {f.mode
                    ? (f.mode === 'rw' ? '读写' : '只读') + ' · 已选 ' + (f.selection?.length ?? 0) + ' 项'
                    : '尚未加入图库'}
                </small>
              </span>
              <ChevronRight size={15} />
            </button>
          ))}
          <MappingHelp />
        </section>
        {root && (
          <section className="folderSelection">
            <h2>选择文件夹</h2>
            <Picker key={root.id + root.revision} root={root} store={store} done={done} />
          </section>
        )}
      </div>
      <section className="mappingExample">
        <h3>从 NAS 到图库</h3>
        <p>
          例如，将 NAS 上的 <code>/share/Photos</code> 只读映射到容器的 <code>/photos</code>
          ，在上方选中「旅行」后，图库就会读取这个子文件夹中的照片和视频。
        </p>
        <p>
          每个入口对应一个已配置的媒体目录。添加其他映射时，还需要在 <code>ONEPIC_MOUNTS</code>{' '}
          中登记容器路径并重建服务。One Pic 无法从容器反查 NAS 上的原路径。
        </p>
      </section>
    </section>
  )
}

function MappingHelp() {
  return (
    <details className="mappingHelp">
      <summary>找不到 NAS 上的文件夹？</summary>
      <p>
        这里只能浏览 Docker 映射的目录。按默认配置，在 Container Station 将照片的父目录（如
        /share/Photos）只读映射到 /photos，重建 One Pic 后再打开这里。请勿映射整个 NAS。
      </p>
    </details>
  )
}

function Picker({ root, store, done }: Props & { root: FolderInfo }) {
  const original = root.selection ?? []
  const [selected, setSelected] = useState<Choice[]>(original)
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
        checked={selected.some((c) => c.token === choice.token)}
        ref={(input) => {
          if (input)
            input.indeterminate = selected.some(
              (c) => c.relative !== choice.relative && covers(choice.relative, c.relative),
            )
        }}
        aria-label={'选择' + label(choice)}
        disabled={busy || choice.unavailable}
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
      {selected.some((c) => covers(c.relative, location.relative)) && page?.entries.length ? (
        <p className="scopeHint">当前目录已包含下方所有内容。单独勾选子目录会替换已选的上级目录。</p>
      ) : null}
      <div className="row">
        <strong>已选 {selected.length} 项</strong>
        {!!selected.length && (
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
        {selected.map((c) => (
          <button key={c.token} disabled={busy} title={'取消选择 ' + label(c)} onClick={() => toggle(c)}>
            {label(c)}
            {c.unavailable ? '（不可访问）' : ''}
            <X size={14} />
          </button>
        ))}
      </div>
      {missing && <p role="alert">请移除不可访问的目录，或检查挂载后重试。</p>}
      {selected.length > 128 && <p role="alert">每个映射最多选择 128 个文件夹。</p>}
      {!!selected.length &&
        (root.allowWrite ? (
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
            只读 · 保留所有原件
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
          我了解读写适用于此映射下的所有已选文件夹，删除会移走原件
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
                : '保存并扫描'}
        </button>
      </div>
    </section>
  )
}
