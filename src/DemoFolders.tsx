import { useId, useState, type ReactNode } from 'react'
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
import type { FolderInfo } from './Folders'
import './demoTree.css'

const choices = {
  album: { label: '完整相册', icon: Images, note: '每个文件夹各自成为一个相册，名称可以修改。' },
  inbox: { label: '待整理', icon: Inbox, note: '影像先进入待整理，之后再归档。需要读写权限。' },
}
export type DemoActions = { scanning: boolean; scan: () => void; organize: (source: string) => void }
type Props = { children: ReactNode; saved: () => void; actions: DemoActions }
type Edit = { root: FolderInfo; path: string; role: Role; remove?: boolean; associate?: boolean }
type Draft = {
  root: FolderInfo
  paths: string[]
  roles: Roles
  access: 'ro' | 'rw'
  labels: Map<string, string>
}
const titleFor = (root: FolderInfo, path: string) => leafName(path) || root.name
const display = (d: Draft, path: string) => d.labels.get(path) ?? titleFor(d.root, path)
function draftFor(root: FolderInfo, paths: string[], role: Role, editing = false): Draft {
  const tree = simulation!.trees[+root.id]
  const access = editing && root.mode === 'rw' && !blocked(tree, paths[0]) ? 'rw' : 'ro'
  return {
    root,
    paths,
    roles: Object.fromEntries(
      paths.map((path) => [path, simulation!.canWrite(root.id, path) ? role : 'album']),
    ),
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
          .map((id) => <img key={id} src={simulation!.poster(id)} alt="" />)
      ) : (
        <FolderOpen size={24} />
      )}
    </span>
  )
}

function FolderRow({
  folder: f,
  row,
  expanded,
  toggle,
  organize,
  edit,
}: {
  folder: FolderInfo
  row: Directory
  expanded: boolean
  toggle: () => void
  organize: () => void
  edit: (target: Edit) => void
}) {
  const info = useId()
  const demo = simulation!
  const tree = demo.trees[+f.id]
  const { path, role } = row
  const { label, icon: Icon } = choices[role]
  const title = titleFor(f, path)
  const name = tree.labels.get(path) || title
  const writable = f.mode === 'rw' && !blocked(tree, path)
  const absolute = demo.pathFor(f, path)
  const canWrite = demo.canWrite(f.id, path)
  const other = role === 'album' ? 'inbox' : 'album'
  const videos = expanded ? demo.items().filter((m) => m.video && row.direct.includes(m.id)).length : 0
  const stamp = new Date(demo.lastScan()).toLocaleString('zh-CN', {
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
          <small>{row.direct.length} 项</small>
        </span>
        <span className="mountAccess">
          {writable ? <PencilLine size={14} /> : <LockKeyhole size={14} />}
          {writable ? '读写' : '只读'}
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
                  {demo.platform(f)} · {f.containerPath ? '容器内路径' : '本机路径'}（示例）
                </dd>
              </div>
              <div>
                <dt>影像</dt>
                <dd>
                  {row.direct.length - videos} 张照片 · {videos} 个视频
                </dd>
              </div>
              <div>
                <dt>最近扫描</dt>
                <dd>{stamp}</dd>
              </div>
            </dl>

            {role === 'inbox' && !row.direct.length && (
              <p className="mountHint">已保留空文件夹。再次扫描发现新影像后会自动加入待整理。</p>
            )}
            <div className="mountActions">
              {role === 'inbox' && row.direct.length > 0 && (
                <button className="textBtn" onClick={organize}>
                  去整理
                </button>
              )}
              <button
                className="mountChange"
                disabled={other === 'inbox' && !canWrite}
                onClick={() => edit({ root: f, path, role: other })}
              >
                <ArrowLeftRight size={15} />
                切换为{choices[other].label}
              </button>
              <button className="mountEdit" onClick={() => edit({ root: f, path, role })}>
                编辑设置
              </button>
              <button className="mountDetach" onClick={() => edit({ root: f, path, role, remove: true })}>
                移出图库
              </button>
            </div>
            {!canWrite && <p className="mountHint">此来源仅可读取，无法切换为待整理。</p>}
          </>
        )}
      </section>
    </div>
  )
}

export function DemoFolders({ children, saved, actions }: Props) {
  const demo = simulation!
  const [query, search] = useState('')
  const active = demo.folders.flatMap((root) =>
    [...demo.folderPlan(root.id).rows.values()].map((row) => ({ root, row })),
  )
  const term = query.trim().toLowerCase()
  const shown = active.filter(({ root, row }) =>
    [
      demo.pathFor(root, row.path),
      root.name,
      row.role === 'album' ? demo.trees[+root.id].labels.get(row.path) : '',
    ].some((v) => v?.toLowerCase().includes(term)),
  )
  const notices = demo.notices()
  const allMounted = demo.folders.every((f) => !demo.available(f.id).length)
  const [screen, setScreen] = useState<'list' | 'settings' | 'wizard'>(() =>
    location.hash === '#folder-tree' ? 'wizard' : 'list',
  )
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
        target={editing}
        close={(message) => {
          open('list')
          if (message) {
            expand(undefined)
            search('')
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
      {demo.examplesPending() && (
        <div className="scanIntro">
          <span>演示 · 重新扫描可发现读写和只读文件夹各一个。</span>
          <button disabled={actions.scanning} onClick={actions.scan}>
            <RefreshCw size={15} />
            {actions.scanning ? '扫描中…' : '重新扫描'}
          </button>
        </div>
      )}
      {demo.scanWarnings().map((warning) => (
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
                  <small>{demo.pathFor(root, path)}</small>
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
                        onClick={() => {
                          demo.configure(root.id, [], [path])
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
                            demo.dismiss(root.id, path)
                            actions.organize(id)
                          }}
                        >
                          去整理
                        </button>
                      )}
                      <button
                        aria-label="关闭新文件夹提示"
                        onClick={() => {
                          demo.dismiss(root.id, path)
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
      {active.length > 6 && (
        <div className="branchBar">
          <DirectorySearch query={query} search={search} />
          {query && <button onClick={() => search('')}>清除筛选</button>}
        </div>
      )}
      <div className="mountColumns" aria-hidden="true">
        <span>文件夹 · {shown.length}</span>
        <span>整理方式</span>
        <span>权限</span>
      </div>

      {shown.map(({ root, row }) => {
        const id = root.id + '/' + row.path
        return (
          <FolderRow
            key={id}
            folder={root}
            row={row}
            organize={() => {
              demo.dismiss(root.id, row.path)
              actions.organize(id)
            }}
            expanded={expanded === id}
            toggle={() => expand((old) => (old === id ? undefined : id))}
            edit={(target) => open('wizard', target)}
          />
        )
      })}
      {!shown.length && (
        <p>{active.length ? '没有匹配的文件夹。' : '还没有文件夹。点击「添加文件夹」选择来源。'}</p>
      )}
      {allMounted && <p className="mountHint">所有示例文件夹均已添加，刷新页面可重置演示。</p>}
    </section>
  )
}

type Step = 'kind' | 'source' | 'assign' | 'review' | 'remove'
function Wizard({ target, close }: { target?: Edit; close: (message?: string) => void }) {
  const demo = simulation!
  const [kind, choose] = useState<Role>(target?.role ?? 'album')
  const [step, stepTo] = useState<Step>(target?.remove ? 'remove' : target ? 'review' : 'kind')
  const [draft, set] = useState<Draft | undefined>(
    () => target && draftFor(target.root, [target.path], target.role, true),
  )
  const [error, fail] = useState('')
  const sources = demo.folders
    .map((root) => ({ root, paths: demo.available(root.id) }))
    .filter((s) => s.paths.length)
    .sort((a, b) => Number(b.root.allowWrite) - Number(a.root.allowWrite))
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
            <button className="mountCancel" onClick={() => close()}>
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
        <div className="mountOptions">
          {sources.map(({ root, paths }) => {
            const warning =
              overflow(paths) ||
              (kind === 'inbox' && paths.every((path) => !demo.canWrite(root.id, path))
                ? '仅可读取，无法加入待整理。'
                : '')
            const report = plan(demo.trees[+root.id].roles, demo.folderFiles(root.id), paths)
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
                    {demo.pathFor(root)} · {paths.length} 个文件夹 · {report.total} 项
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
  const tree = demo.trees[+root.id]
  const report = plan(roles, demo.folderFiles(root.id), paths)
  const albums = [...report.albums.keys()]
  const pending = paths.length - albums.length
  const single = paths[0]
  const summary = (
    <div className="mountLocation">
      <Cover ids={[...report.rows.values()].flatMap((row) => row.direct)} />
      <span>
        <strong>{multi ? root.name : titleFor(root, single)}</strong>
        <small>
          {demo.pathFor(root, multi ? '' : single)} · {report.total} 项
        </small>
      </span>
    </div>
  )
  if (step === 'remove')
    return (
      <section className="mountFlow">
        {heading(
          '移出这个文件夹？',
          '移出后，重新扫描不会自动加回。原件与已添加的子文件夹保持不变，可通过「添加文件夹」恢复。',
        )}
        {summary}
        <div className="mountNext">
          <button
            className="primary"
            onClick={() => {
              demo.configure(root.id, [], [single])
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
  const canEditAccess = !target?.associate && albums.some((path) => demo.canWrite(root.id, path))
  const access = albums.length ? (canEditAccess ? d.access : 'ro') : 'rw'
  const changed = target && !target.associate && tree.roles[single] !== target.role
  const valid = albums.every((path) => display(d, path).trim()) && !(pending && !root.allowWrite)
  function nameField(path: string) {
    return (
      <input
        type="text"
        maxLength={60}
        placeholder="输入相册名称"
        aria-label={multi ? (path || root.name) + ' 的相册名称' : '相册名称'}
        value={display(d, path)}
        aria-invalid={!display(d, path).trim()}
        onChange={(e) => set({ ...d, labels: new Map(labels).set(path, e.target.value) })}
      />
    )
  }
  function apply() {
    if (!valid) return
    try {
      demo.configure(
        root.id,
        paths.map((path) => ({
          path,
          role: roles[path],
          name: display(d, path),
          access: !demo.canWrite(root.id, path) ? 'ro' : roles[path] === 'inbox' ? 'rw' : access,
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
                {demo.pathFor(root, path)}
                {!demo.canWrite(root.id, path) && ' · 只读'}
              </span>
              {roles[path] === 'album' ? nameField(path) : <small>待整理 · 读写</small>}
              <span>{report.rows.get(path)!.direct.length} 项</span>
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
          {access === 'rw'
            ? '允许在这些相册中移动和删除原件。'
            : '只读相册可浏览和收藏，无法移动或删除原件。'}
        </p>
      )}
      {changed && (
        <p className="mountWarning">
          将改变本层 {report.total} 项影像的归属。原件保持原位，子文件夹不受影响。
        </p>
      )}
      {(!valid || error) && (
        <p className="mountWarning" role="alert">
          {error || '请填写相册名称。'}
        </p>
      )}
      <div className="mountNext">
        <button className="primary" disabled={!valid} onClick={apply}>
          {target?.associate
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
