import { useEffect, useId, useState, type ReactNode } from 'react'
import {
  ArrowLeft,
  ArrowLeftRight,
  Check,
  ChevronRight,
  FolderOpen,
  Images,
  Inbox,
  LockKeyhole,
  PencilLine,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  Users,
  X,
} from 'lucide-react'
import { simulation } from './operations'
import {
  blocked,
  directoryLimit,
  leafName,
  plan,
  overflow,
  type Directory,
  type Role,
  type Roles,
} from './demoTree'
import { FlatFolders, DirectorySearch } from './DemoFolderTree'
import type { useFolders } from './Folders'
import { desktop, showcase } from './library'
import {
  type Folder as FolderInfo,
  treeFor,
  canWrite as writableAt,
  pathFor,
  legacyFor,
  detachLegacy,
  type LegacyLinks,
  reportFor,
  fromDisk,
  sourceFor,
  configure,
  request,
  type BatchImportJob,
  type Inventory,
} from './directoryModel'
import { DirectorySource } from './DirectorySource'
import { Poster } from './Previews'
import './demoTree.css'

const choices = {
  album: { label: '完整相册', icon: Images, note: '每个文件夹各自成为一个相册，名称可以修改。' },
  inbox: { label: '待整理', icon: Inbox, note: '影像先进入待整理，之后再归档。需要读写权限。' },
}
export type DemoActions = {
  access: () => void
  scanning: boolean
  scan: () => void
  organize: (source: string) => void
}
type Props = {
  store: ReturnType<typeof useFolders>
  children: ReactNode
  saved: (metadataOnly?: boolean) => void
  actions: DemoActions
  onManageSource?: (id: string) => void
}
type Edit = { root: FolderInfo; path: string; role: Role; remove?: boolean; associate?: boolean }
type Draft = {
  root: FolderInfo
  paths: string[]
  roles: Roles
  access: 'ro' | 'rw'
  labels: Map<string, string>
}
const titleFor = (root: FolderInfo, path: string) => leafName(path) || root.name
const albumNameFor = (root: FolderInfo, path: string) =>
  path ? [root.name, ...path.split('/').filter(Boolean)].join(' - ').slice(0, 100) : root.name
const display = (d: Draft, path: string) => d.labels.get(path) ?? albumNameFor(d.root, path)
function draftFor(root: FolderInfo, paths: string[], role: Role, editing = false): Draft {
  const tree = treeFor(root)
  const access = (
    editing
      ? root.mode === 'rw' && !blocked(tree, paths[0])
      : desktop && root.mode !== 'ro' && root.disk?.info.preferWrite !== false
  )
    ? 'rw'
    : 'ro'
  return {
    root,
    paths,
    roles: Object.fromEntries(paths.map((path) => [path, writableAt(root, path) ? role : 'album'])),
    access,
    labels: new Map(tree.labels),
  }
}
function Cover({ ids }: { ids: string[] }) {
  return (
    <span className="mountCover" aria-hidden="true">
      {ids.length ? (
        ids
          .slice(0, 2)
          .reverse()
          .map((id) => (
            <Poster
              key={id}
              url={(showcase ? simulation!.poster(id) : '/api/v1/previews/' + id) ?? ''}
              alt=""
            />
          ))
      ) : (
        <FolderOpen size={24} />
      )}
    </span>
  )
}

function OldAlbumLinks({
  folder,
  path,
  links,
  writable,
  done,
}: {
  folder: FolderInfo
  path: string
  links: LegacyLinks
  writable: boolean
  done: (message: string) => void
}) {
  const [confirm, setConfirm] = useState(false)
  const [saving, busy] = useState(false)
  const [error, fail] = useState('')
  async function apply() {
    if (saving || !confirm) return
    busy(true)
    try {
      const { detached } = await detachLegacy(folder, path, links)
      done('已解除「' + titleFor(folder, path) + '」本层 ' + detached + ' 项旧版相册关联，原件留在原处。')
    } catch (e) {
      fail(e instanceof Error ? e.message : '关联未变更，请刷新后重试')
      busy(false)
    }
  }
  return (
    <div className="oldAlbumLinks">
      <strong>旧版相册关联 · {links.count} 项</strong>
      <ul>
        {links.albums.map((a) => (
          <li key={a.name}>
            {a.name} · {a.count} 项
          </li>
        ))}
      </ul>
      {!writable ? (
        <p>转为待整理需要读写权限。请先核对「更多设置 → 扫描范围与系统授权」。</p>
      ) : confirm ? (
        <>
          <p>
            仅解除「{titleFor(folder, path)}」本层 {links.count}{' '}
            项影像与上述相册的关联，加入待整理。旧相册、子文件夹和其他目录不变。保留原件、收藏和识别索引。
          </p>
          <div className="mountActions">
            <button className="soft" disabled={saving} onClick={() => setConfirm(false)}>
              取消
            </button>
            <button className="primary" disabled={saving} onClick={apply}>
              {saving ? '正在解除…' : '确认解除并转为待整理'}
            </button>
          </div>
        </>
      ) : (
        <>
          <p>未关联的影像可直接整理。要把整层设为完整相册，请先解除旧版关联。</p>
          <div className="mountActions">
            <button className="mountChange" onClick={() => setConfirm(true)}>
              解除旧版相册关联
            </button>
          </div>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  )
}
function FolderRow({
  folder: f,
  row,
  scannedAt,
  expanded,
  toggle,
  organize,
  links,
  done,
  edit,
}: {
  folder: FolderInfo
  row: Directory
  scannedAt: number
  expanded: boolean
  toggle: () => void
  organize: () => void
  links?: LegacyLinks
  done: (message: string) => void
  edit: (target: Edit) => void
}) {
  const info = useId()
  const demo = simulation!
  const tree = treeFor(f)
  const { path, role } = row
  const { label, icon: Icon } = choices[role]
  const title = titleFor(f, path)
  const name = tree.labels.get(path) || title
  const writable = f.mode === 'rw' && !blocked(tree, path)
  const absolute = pathFor(f, path)
  const canWrite = writableAt(f, path)
  const other = role === 'album' ? 'inbox' : 'album'
  const count = row.count ?? row.direct.length
  const offline = f.disk?.rows.get(path)?.offline
  const videos = f.disk
    ? (f.disk.rows.get(path)?.videos ?? 0)
    : expanded
      ? demo.items().filter((m) => m.video && row.direct.includes(m.id)).length
      : 0
  const stamp = new Date(scannedAt).toLocaleString('zh-CN', {
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
  return (
    <div className="mountEntry">
      <button className="mountRow" aria-expanded={expanded} aria-controls={info} onClick={toggle}>
        <span className="mountSource">
          <Cover ids={row.direct} />
          <span>
            <strong>{title}</strong>
            <small>{absolute}</small>
            {links && <small className="oldAlbumNote">旧版相册关联 · {links.count} 项</small>}
            {row.role === 'album' && (
              <span className="mappedAlbum">
                <Images size={14} />
                <span>对应相册</span>
                <b>{name}</b>
              </span>
            )}
          </span>
        </span>
        <span className="mountKind">
          <span data-kind={row.role}>
            <Icon size={14} />
            {label}
          </span>
          <small>{count} 项</small>
        </span>
        <span className="mountAccess">
          {writable ? <PencilLine size={14} /> : <LockKeyhole size={14} />}
          {offline ? '暂时离线' : writable ? '读写' : '只读'}
        </span>
        <ChevronRight className="mountArrow" size={17} />
      </button>
      <section id={info} hidden={!expanded} className="mountInfo" aria-label={title + '的文件夹信息'}>
        {expanded && (
          <>
            <dl>
              <div>
                <dt>来源</dt>
                <dd>
                  {f.disk
                    ? f.disk.info.platform
                    : demo.platform(f) + ' · ' + (f.containerPath ? '容器内路径' : '本机路径') + '（示例）'}
                </dd>
              </div>
              <div>
                <dt>影像</dt>
                <dd>
                  {count - videos} 张照片 · {videos} 个视频
                </dd>
              </div>
              <div>
                <dt>最近扫描</dt>
                <dd>{stamp}</dd>
              </div>
            </dl>

            {links && !offline && (
              <OldAlbumLinks
                key={links.stamp}
                folder={f}
                path={path}
                links={links}
                writable={writable}
                done={done}
              />
            )}
            {offline ? (
              <p>目录暂时不可用，请检查磁盘连接或授权后重新扫描。</p>
            ) : (
              <>
                {role === 'inbox' && writable && !count && (
                  <p className="mountHint">已保留空文件夹。再次扫描发现新影像后会自动加入待整理。</p>
                )}
                <div className="mountActions">
                  {role === 'inbox' && writable && count > (links?.count ?? 0) && (
                    <button className="textBtn" onClick={organize}>
                      去整理
                    </button>
                  )}
                  {!links && (
                    <>
                      {' '}
                      <button
                        className="mountChange"
                        disabled={other === 'inbox' && !canWrite}
                        onClick={() =>
                          edit({ root: f, path, role: other, associate: role === 'inbox' && !writable })
                        }
                      >
                        <ArrowLeftRight size={15} />
                        {role === 'inbox' && !writable ? '关联完整相册' : '切换为' + choices[other].label}
                      </button>
                      {(role === 'album' || canWrite) && (
                        <button className="mountEdit" onClick={() => edit({ root: f, path, role })}>
                          {role === 'inbox' && !writable ? '启用待整理' : '编辑设置'}
                        </button>
                      )}
                      <button
                        className="mountDetach"
                        onClick={() => edit({ root: f, path, role, remove: true })}
                      >
                        移出图库
                      </button>
                    </>
                  )}
                </div>
                {!links && !canWrite && (
                  <p className="mountHint">
                    {role === 'inbox'
                      ? '影像仍在图库中。此目录只读，可直接关联完整相册，不会移动原件或加入逐张整理。'
                      : '此来源仅可读取，无法切换为待整理。可在「更多设置」核对扫描范围与系统授权。'}
                  </p>
                )}
              </>
            )}
          </>
        )}
      </section>
    </div>
  )
}

export function FolderManager({ children, saved, actions, store, onManageSource }: Props) {
  const demo = simulation!
  const [query, search] = useState('')
  const [data, update] = useState<Inventory>()
  const [failure, setFailure] = useState('')
  const [revision, reload] = useState(0)
  const [batchJob, setBatchJob] = useState<BatchImportJob | null>(null)
  const [stoppingBatch, setStoppingBatch] = useState(false)
  const [screen, setScreen] = useState<'list' | 'settings' | 'wizard'>(() =>
    location.hash === '#folder-tree' ? 'wizard' : 'list',
  )
  useEffect(() => {
    if (showcase || screen === 'settings') return
    let cancelled = false
    let timer: number | undefined
    let prevDone = -1
    let wasRunning = false
    async function pollBatch() {
      try {
        const res = await request<{ job: BatchImportJob | null }>('batchImportStatus')
        if (cancelled) return
        const job = res.job
        setBatchJob(job)
        if (job) {
          if ((prevDone >= 0 && job.done > prevDone) || (wasRunning && !job.running)) {
            reload((n) => n + 1)
            saved(true)
          }
          prevDone = job.done
          wasRunning = job.running
          if (job.running) timer = window.setTimeout(() => void pollBatch(), 1500)
        }
      } catch {
        if (!cancelled && wasRunning) timer = window.setTimeout(() => void pollBatch(), 3000)
      }
    }
    void pollBatch()
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [screen])
  useEffect(() => {
    if (showcase || actions.scanning) return
    let cancelled = false
    request<Inventory>('directories')
      .then((d) => {
        if (!cancelled) {
          update(d)
          setFailure('')
        }
      })
      .catch((e) => {
        if (!cancelled) setFailure(e.message)
      })
    return () => {
      cancelled = true
    }
  }, [store.folders, actions.scanning, revision])
  const roots = (simulation?.folders as FolderInfo[]) ?? data?.roots.map((r) => fromDisk(r)) ?? []
  const active = roots.flatMap((root) => {
    const paths = root.disk
      ? [...root.disk.rows.values()].filter((r) => r.kind !== 'prompt').map((r) => r.path)
      : []
    const report = root.disk ? reportFor(root, treeFor(root).roles, paths) : demo.folderPlan(root.id)
    return [...report.rows.values()].map((row) => ({ root, row, links: legacyFor(root, row.path) }))
  })
  const unavailable = roots.flatMap(
    (root) => root.disk?.info.selection.filter((c) => !c.managed).map((c) => pathFor(root, c.relative)) ?? [],
  )
  const preserved = roots.flatMap(
    (root) => root.disk?.info.preserved.map((r) => ({ ...r, path: pathFor(root, r.path) })) ?? [],
  )
  function dismiss(root: FolderInfo, path: string) {
    if (simulation) {
      simulation.dismiss(root.id, path)
      return
    }
    void request('dismissFolder', { mount: root.id, path })
      .then(() => {
        reload((n) => n + 1)
        return store.refresh()
      })
      .catch((e) => setFailure(e.message))
  }
  const term = query.trim().toLowerCase()
  const linked = active.filter((r) => r.links).length
  const shown = active.filter(({ root, row, links }) =>
    [
      pathFor(root, row.path),
      root.name,
      ...(links ? ['旧版相册关联', ...links.albums.map((a) => a.name)] : []),
      row.role === 'album' ? treeFor(root).labels.get(row.path) : '',
    ].some((v) => v?.toLowerCase().includes(term)),
  )
  const notices =
    simulation?.notices() ??
    roots.flatMap((root) =>
      [...root.disk!.rows.values()]
        .filter((r) => r.notice && !r.offline)
        .map((r) => ({ root, path: r.path, readonly: r.kind === 'prompt', count: r.count })),
    )
  const allMounted = showcase && demo.folders.every((f) => !demo.available(f.id).length)
  const [editing, edit] = useState<Edit>()
  const [expanded, expand] = useState<string>()
  const [status, notify] = useState('')
  function open(next: typeof screen, target?: Edit) {
    history.replaceState(null, '', location.pathname + location.search + '#folders')
    setScreen(next)
    edit(target)
    notify('')
    window.scrollTo(0, 0)
  }
  if (screen === 'settings')
    return (
      <section className="mountPage">
        <button className="mountBack" onClick={() => open('list')}>
          <ArrowLeft size={16} />
          文件夹管理
        </button>
        <h1>更多设置</h1>
        {children}
      </section>
    )
  if (screen === 'wizard')
    return (
      <Wizard
        roots={roots}
        store={store}
        target={editing}
        batchJob={batchJob}
        manageSource={
          onManageSource
            ? (id) => {
                onManageSource(id)
                open('settings')
              }
            : undefined
        }
        close={(message) => {
          open('list')
          if (message) {
            expand(undefined)
            search('')
            reload((n) => n + 1)
            saved()
            notify(message)
          }
        }}
      />
    )
  return (
    <section className="mountPage">
      <div className="mountTop">
        <h1>文件夹管理</h1>
        <div>
          <button
            className="soft folderAccessButton"
            aria-label="访问权限"
            title="访问权限"
            onClick={actions.access}
          >
            <Users size={17} />
            <span>访问权限</span>
          </button>
          <button className="primary" disabled={allMounted} onClick={() => open('wizard')}>
            <Plus size={17} />
            添加文件夹
          </button>
          <button
            className="mountMore"
            aria-label="更多设置"
            title="自建图库、定时扫描与回收站"
            onClick={() => open('settings')}
          >
            <SlidersHorizontal size={18} />
          </button>
        </div>
      </div>
      {batchJob && (
        <section
          className={'batchImportBanner' + (batchJob.running ? ' running' : '')}
          aria-label="批量导入进度"
          role="status"
        >
          <div className="batchImportHead">
            <strong>
              {batchJob.running
                ? `正在后台批量导入 · ${batchJob.done} / ${batchJob.total}（${Math.round(
                    (batchJob.done * 100) / Math.max(1, batchJob.total),
                  )}%）`
                : batchJob.cancelled
                  ? `已停止批量导入 · 已处理 ${batchJob.done} / ${batchJob.total}`
                  : `批量导入已完成 · 共处理 ${batchJob.done} / ${batchJob.total}`}
            </strong>
            {batchJob.running ? (
              <button
                className="soft"
                disabled={stoppingBatch || batchJob.cancelled}
                onClick={() => {
                  setStoppingBatch(true)
                  void request<{ job: BatchImportJob | null }>('batchImportCancel')
                    .then((res) => setBatchJob(res.job))
                    .finally(() => setStoppingBatch(false))
                }}
              >
                {batchJob.cancelled ? '正在等待当前目录结束…' : '停止后续导入'}
              </button>
            ) : (
              <button
                className="soft"
                onClick={() =>
                  void request('batchImportDismiss').then(() => {
                    setBatchJob(null)
                    reload((n) => n + 1)
                  })
                }
              >
                关闭提示
              </button>
            )}
          </div>
          <progress value={batchJob.done} max={Math.max(1, batchJob.total)} aria-label="批量导入进度" />
          <p className="batchImportStats">
            {batchJob.running && batchJob.current ? `当前扫描：${batchJob.current} · ` : ''}
            已新增 {batchJob.addedFolders} 个文件夹、{batchJob.addedMedia.toLocaleString()} 项影像
            {batchJob.skipped > 0 ? ` · 跳过 ${batchJob.skipped} 处` : ''}
            {batchJob.failed > 0 ? ` · 失败 ${batchJob.failed} 处` : ''}
          </p>
          {batchJob.running && (
            <small>后台持续执行，刷新页面或切换到图库/人物页面均不会中断，且绝不修改磁盘原件。</small>
          )}
          {batchJob.errors.length > 0 && (
            <details>
              <summary>查看未成功项（{batchJob.errors.length}）</summary>
              <ul>
                {batchJob.errors.map((e, i) => (
                  <li key={i}>
                    {e.label}：{e.error}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </section>
      )}
      {failure && (
        <p role="alert" className="mountWarning">
          {failure} <button onClick={() => reload((v) => v + 1)}>重试</button>
        </p>
      )}
      {!!unavailable.length && (
        <p className="mountWarning" role="status">
          以下范围尚未完成扫描，请核对磁盘和授权后重新扫描。{unavailable.join('、')}
        </p>
      )}
      {preserved.length > 0 && (
        <details className="legacyFolders">
          <summary>独立管理的相册和自建图库 · {preserved.length} 处</summary>
          <p>这些位置已有归属，请在相册或自建图库中管理。</p>
          {preserved.map((r) => (
            <small key={r.path}>
              {r.name ?? '旧版相册'} · {r.path}
            </small>
          ))}
        </details>
      )}
      {store.offline?.length ? <p role="status">暂时离线 · {store.offline.join('、')}</p> : null}
      {simulation?.examplesPending() && (
        <div className="scanIntro">
          <span>演示 · 重新扫描可发现读写和只读文件夹各一个。</span>
          <button disabled={actions.scanning} onClick={actions.scan}>
            <RefreshCw size={15} />
            {actions.scanning ? '扫描中…' : '重新扫描'}
          </button>
        </div>
      )}
      {simulation?.scanWarnings().map((warning) => (
        <p key={warning} role="alert">
          {warning}
        </p>
      ))}
      {notices.length > 0 && (
        <section className="folderNotices" aria-label="新发现的文件夹">
          {notices.map(({ root, path, readonly, count }) => {
            const id = root.id + '/' + path
            const Icon = readonly ? LockKeyhole : Inbox
            return (
              <div className="folderNotice" key={id} data-locked={readonly}>
                <Icon size={17} />
                <div>
                  <strong>{leafName(path) || root.name}</strong>
                  <span>
                    {readonly ? '只读 · 关联完整相册后才会加入图库' : '已加入待整理 · ' + count + ' 项'}
                  </span>
                  <small>{pathFor(root, path)}</small>
                </div>
                <div className="noticeActions">
                  {readonly ? (
                    <>
                      <button
                        className="textBtn"
                        onClick={() => open('wizard', { root, path, role: 'album', associate: true })}
                      >
                        关联完整相册
                      </button>
                      <button
                        onClick={async () => {
                          try {
                            await configure(root, [], [path])
                          } catch (e) {
                            setFailure(e instanceof Error ? e.message : '操作失败')
                            return
                          }
                          reload((n) => n + 1)
                          saved()
                          notify('已忽略「' + titleFor(root, path) + '」，可通过「添加文件夹」重新加入')
                        }}
                      >
                        忽略
                      </button>
                    </>
                  ) : (
                    <>
                      {count > 0 && (
                        <button
                          className="textBtn"
                          onClick={() => {
                            dismiss(root, path)
                            actions.organize(sourceFor(root, path))
                          }}
                        >
                          去整理
                        </button>
                      )}
                      <button
                        aria-label="关闭新文件夹提示"
                        onClick={() => {
                          dismiss(root, path)
                          notify('已保留「' + titleFor(root, path) + '」')
                        }}
                      >
                        <X size={15} />
                      </button>
                    </>
                  )}
                </div>
              </div>
            )
          })}
        </section>
      )}
      {status && (
        <div className="mountStatus" role="status">
          <Check size={16} />
          {status}
          <button aria-label="关闭提示" onClick={() => notify('')}>
            <X size={14} />
          </button>
        </div>
      )}
      {(active.length > 6 || linked > 0 || query) && (
        <div className="branchBar">
          <DirectorySearch query={query} search={search} />
          {query ? (
            <button onClick={() => search('')}>清除筛选</button>
          ) : (
            linked > 0 && (
              <button onClick={() => search('旧版相册关联')}>旧版相册关联 · {linked} 个文件夹</button>
            )
          )}
        </div>
      )}
      <div className="mountColumns" aria-hidden="true">
        <span>文件夹 · {shown.length}</span>
        <span>整理方式</span>
        <span>权限</span>
      </div>

      {shown.map(({ root, row, links }) => {
        const id = root.id + '/' + row.path
        return (
          <FolderRow
            key={id}
            folder={root}
            links={links}
            done={(message) => {
              search('')
              saved(true)
              reload((n) => n + 1)
              notify(message)
            }}
            scannedAt={simulation?.lastScan() ?? data?.scannedAt ?? Date.now()}
            row={row}
            organize={() => {
              dismiss(root, row.path)
              actions.organize(sourceFor(root, row.path))
            }}
            expanded={expanded === id}
            toggle={() => expand((old) => (old === id ? undefined : id))}
            edit={(target) => open('wizard', target)}
          />
        )
      })}
      {!shown.length && (
        <p>
          {active.length
            ? '没有匹配的文件夹。'
            : !data && !showcase
              ? '正在加载文件夹…'
              : '还没有文件夹。点击「添加文件夹」选择来源。'}
        </p>
      )}
      {allMounted && <p className="mountHint">所有示例文件夹均已添加，刷新页面可重置演示。</p>}
    </section>
  )
}

type Step = 'kind' | 'source' | 'assign' | 'review' | 'remove'
function Wizard({
  target,
  close,
  roots,
  store,
  batchJob,
  manageSource,
}: {
  roots: FolderInfo[]
  store: Props['store']
  target?: Edit
  batchJob?: BatchImportJob | null
  manageSource?: (id: string) => void
  close: (message?: string) => void
}) {
  const demo = simulation!
  const [kind, choose] = useState<Role>(target?.role ?? 'album')
  const [step, stepTo] = useState<Step>(target?.remove ? 'remove' : target ? 'review' : 'kind')
  const [draft, set] = useState<Draft | undefined>(
    () => target && draftFor(target.root, [target.path], target.role, true),
  )
  const [error, fail] = useState('')
  const [saving, save] = useState(false)
  const sources = showcase
    ? demo.folders
        .map((root) => ({ root, paths: demo.available(root.id) }))
        .filter((s) => s.paths.length)
        .sort((a, b) => Number(b.root.allowWrite) - Number(a.root.allowWrite))
    : []
  const multi = (draft?.paths.length ?? 0) > 1
  function go(step: Step) {
    stepTo(step)
    fail('')
    window.scrollTo(0, 0)
  }
  function heading(title: string, subtitle?: string) {
    const exit = !!target || step === 'kind'
    return (
      <>
        <div className="mountNav">
          <button
            className="mountBack"
            disabled={saving}
            onClick={() =>
              exit
                ? close()
                : go(step === 'source' ? 'kind' : step === 'review' && multi ? 'assign' : 'source')
            }
          >
            <ArrowLeft size={16} />
            {exit ? '文件夹管理' : '上一步'}
          </button>
          {!exit && (
            <button className="mountCancel" disabled={saving} onClick={() => close()}>
              取消
            </button>
          )}
        </div>
        <div className="mountIntro">
          <small>
            {target ? titleFor(target.root, target.path) : '添加文件夹'}
            {step === 'source' ? ' / ' + choices[kind].label : ''}
          </small>
          <h1>{title}</h1>
          {subtitle && <p>{subtitle}</p>}
        </div>
      </>
    )
  }
  if (step === 'kind')
    return (
      <section className="mountFlow">
        {heading('如何整理文件夹？', '如果有子文件夹，会自动逐个列出。先选默认方式，稍后可以逐行调整。')}
        <div className="mountOptions">
          {(['album', 'inbox'] as const).map((role) => {
            const { label, icon: Icon, note } = choices[role]
            return (
              <button
                key={role}
                className="mountOption"
                onClick={() => {
                  choose(role)
                  set(undefined)
                  go('source')
                }}
              >
                <Icon size={23} />
                <span>
                  <strong>{label}</strong>
                  <small>{note}</small>
                </span>
                <ChevronRight size={18} />
              </button>
            )
          })}
        </div>
      </section>
    )
  if (step === 'source')
    return (
      <section className="mountFlow">
        {heading('选择文件夹', '只列出尚未添加的目录。一次最多导入 ' + directoryLimit + ' 个子文件夹。')}
        {!showcase && (
          <DirectorySource
            resumed={(message) => close(message ?? '已恢复原有扫描范围')}
            kind={kind}
            roots={roots}
            store={store}
            batchJob={batchJob}
            pick={(root, paths) => {
              set(draftFor(root, paths, kind))
              go(paths.length > 1 ? 'assign' : 'review')
            }}
          />
        )}
        <div className="mountOptions">
          {sources.map(({ root, paths }) => {
            const warning =
              overflow(paths) ||
              (kind === 'inbox' && paths.every((path) => !writableAt(root, path))
                ? '仅可读取，无法加入待整理。'
                : '')
            const report = plan(treeFor(root).roles, demo.folderFiles(root.id), paths)
            return (
              <button
                key={root.id}
                className="mountOption"
                disabled={!!warning}
                onClick={() => {
                  set(draft?.root === root ? draft : draftFor(root, paths, kind))
                  go(paths.length > 1 ? 'assign' : 'review')
                }}
              >
                <Cover ids={[...report.rows.values()].flatMap((row) => row.direct)} />
                <span>
                  <strong>{root.name}</strong>
                  <small>
                    {pathFor(root)} · {paths.length} 个文件夹 · {report.total} 项
                  </small>
                  {warning && <small className="mountWarning">{warning}</small>}
                </span>
                <ChevronRight size={16} />
              </button>
            )
          })}
        </div>
      </section>
    )
  const d = draft!
  const { root, roles, paths, labels } = d
  const tree = treeFor(root)
  const report = reportFor(root, roles, paths)
  const albums = [...report.albums.keys()]
  const pending = paths.length - albums.length
  const single = paths[0]
  const summary = (
    <>
      {root.disk?.base && [...root.disk.rows.values()].some((r) => r.removed) && (
        <p className="mountWarning">包含已移出的文件夹，确认后将重新收录。请核对下方路径。</p>
      )}
      {!!root.disk?.protectedRows?.length && (
        <p className="mountHint">
          已保留 {root.disk.protectedRows.length} 处旧相册或个人图库，不会改变已有归属。
        </p>
      )}
      {root.disk?.base && root.mode && (
        <p className="mountHint">新发现的读写目录自动进入待整理，只读目录需确认关联。</p>
      )}
      <div className="mountLocation">
        <Cover ids={[...report.rows.values()].flatMap((row) => row.direct)} />
        <span>
          <strong>{multi ? root.name : titleFor(root, single)}</strong>
          <small>
            {pathFor(root, multi ? root.disk?.base?.relative : single)} · {report.total} 项
          </small>
        </span>
      </div>
    </>
  )
  if (step === 'remove')
    return (
      <section className="mountFlow">
        {heading(
          '移出这个文件夹？',
          '移出后，重新扫描不会自动加回。原件与已添加的子文件夹保持不变，可通过「添加文件夹」恢复。',
        )}
        {summary}
        {error && (
          <p role="alert" className="mountWarning">
            {error}
          </p>
        )}
        <div className="mountNext">
          <button
            className="primary"
            disabled={saving}
            onClick={async () => {
              save(true)
              try {
                await configure(root, [], [single])
              } catch (e) {
                fail(e instanceof Error ? e.message : '移出失败')
                save(false)
                return
              }
              close('已移出「' + titleFor(root, single) + '」，原件已保留')
            }}
          >
            确认移出
          </button>
        </div>
      </section>
    )
  if (step === 'assign')
    return (
      <section className="mountFlow">
        {heading('为文件夹选择归属')}
        {summary}
        <FlatFolders
          root={root}
          roles={roles}
          labels={labels}
          report={report}
          onChange={(roles) => set({ ...d, roles })}
        />
        {!root.allowWrite && <p className="mountHint">只读来源仅支持完整相册。</p>}
        <div className="mountNext">
          <small aria-live="polite">
            完整相册 {albums.length} · 待整理 {pending}
          </small>
          <button className="primary" onClick={() => go('review')}>
            下一步
          </button>
        </div>
      </section>
    )
  const canEditAccess = !target?.associate && albums.some((path) => writableAt(root, path))
  const access = albums.length ? (canEditAccess ? d.access : 'ro') : 'rw'
  const changed = target && !target.associate && tree.roles[single] !== target.role
  const valid =
    albums.every((path) => display(d, path).trim() && display(d, path).length <= 100) &&
    !(pending && !root.allowWrite)
  function nameField(path: string) {
    return (
      <input
        type="text"
        maxLength={100}
        placeholder="输入相册名称"
        aria-label={multi ? (path || root.name) + ' 的相册名称' : '相册名称'}
        value={display(d, path)}
        aria-invalid={!display(d, path).trim()}
        onChange={(e) => set({ ...d, labels: new Map(labels).set(path, e.target.value) })}
      />
    )
  }
  async function apply() {
    if (!valid || saving) return
    save(true)
    try {
      await configure(
        root,
        paths.map((path) => ({
          path,
          role: roles[path],
          name: display(d, path),
          access: !writableAt(root, path) ? 'ro' : roles[path] === 'inbox' ? 'rw' : access,
        })),
      )
      close(
        target?.associate
          ? '已关联完整相册「' + display(d, single).trim() + '」'
          : target
            ? '已更新「' + titleFor(root, single) + '」'
            : '已添加 ' + paths.length + ' 个文件夹 · 完整相册 ' + albums.length + ' · 待整理 ' + pending,
      )
    } catch (e) {
      save(false)
      fail(e instanceof Error ? e.message : '请检查文件夹设置')
    }
  }
  return (
    <section className="mountFlow">
      {heading(
        target?.associate
          ? '关联完整相册'
          : changed
            ? '切换为' + choices[target.role].label
            : target
              ? '编辑设置'
              : '确认添加',
      )}
      {summary}
      {multi ? (
        <div className="mountReview">
          <p className="mountHint">
            完整相册 {albums.length} · 待整理 {pending}。名称只在图库内显示，磁盘目录名保持不变。
          </p>
          {paths.map((path) => (
            <div key={path} className="reviewMapping">
              <span>
                {roles[path] === 'album' ? <Images size={15} /> : <Inbox size={15} />}
                {pathFor(root, path)}
                {!writableAt(root, path) && ' · 只读'}
              </span>
              {roles[path] === 'album' ? nameField(path) : <small>待整理 · 读写</small>}
              <span>{report.rows.get(path)!.count ?? report.rows.get(path)!.direct.length} 项</span>
            </div>
          ))}
        </div>
      ) : albums.length ? (
        <label className="mountName">
          相册名称{nameField(single)}
          <small>修改相册名不会更改磁盘上的文件夹名。</small>
        </label>
      ) : (
        <p className="mountHint">本层现有和新增的影像都将进入待整理。</p>
      )}
      {pending > 0 && <p className="mountHint">待整理文件夹保持读写，归档时需要移动原件。</p>}
      <div className="mountMode">
        <strong>{multi && albums.length ? '完整相册权限' : '文件夹权限'}</strong>
        <div role="group" aria-label="文件夹权限">
          <button
            disabled={!albums.length}
            aria-pressed={access === 'ro'}
            onClick={() => set({ ...d, access: 'ro' })}
          >
            <LockKeyhole size={15} />
            只读
          </button>
          <button
            disabled={!canEditAccess}
            aria-pressed={access === 'rw'}
            onClick={() => set({ ...d, access: 'rw' })}
          >
            <PencilLine size={15} />
            读写
          </button>
        </div>
      </div>
      {albums.length > 0 && (
        <p className="mountHint">
          {Boolean(root.shared || store.folders.find((f) => f.id === root.id)?.shared)
            ? `来源「${root.name}」已开启共享目录保护（仅标记）：当前禁止移动原件和移入回收站，仅保留浏览、收藏与查重标记。`
            : access === 'rw'
              ? '允许在这些相册中移动和删除原件。'
              : '只读相册可浏览和收藏，无法移动或删除原件。'}
        </p>
      )}
      {!showcase && manageSource && (root.allowWrite || root.shared || store.folders.find((f) => f.id === root.id)?.shared) && (
        <div className="mountHint">
          {Boolean(root.shared || store.folders.find((f) => f.id === root.id)?.shared)
            ? '共享目录保护已开启。'
            : `来源「${root.name}」未开启共享目录保护；如与 Immich 等外部图库共用此目录，建议开启。`}{' '}
          <button className="textBtn" type="button" onClick={() => manageSource(root.id)}>
            {Boolean(root.shared || store.folders.find((f) => f.id === root.id)?.shared)
              ? '调整来源共享保护'
              : '前往开启共享保护'}
          </button>
        </div>
      )}
      {changed && (
        <p className="mountWarning">
          将改变本层 {report.total} 项影像的归属。原件保持原位，子文件夹不受影响。
        </p>
      )}
      {(!valid || error) && (
        <p className="mountWarning" role="alert">
          {error || '请填写 1 至 100 个字符的相册名称。'}
        </p>
      )}
      <div className="mountNext">
        <button className="primary" disabled={!valid || saving} onClick={apply}>
          {saving
            ? '正在保存并扫描…'
            : target?.associate
              ? '确认关联'
              : target
                ? access === 'rw' && blocked(tree, single)
                  ? '启用读写并保存'
                  : '保存更改'
                : pending > 0 && albums.length === 0
                  ? '以读写方式添加'
                  : '确认添加'}
        </button>
      </div>
    </section>
  )
}
