import { useRef, useState, type ReactNode } from 'react'
import {
  ArrowLeft,
  ArrowLeftRight,
  Check,
  ChevronRight,
  FolderOpen,
  FolderTree,
  Images,
  Inbox,
  LockKeyhole,
  PencilLine,
  Plus,
  SlidersHorizontal,
  X,
} from 'lucide-react'
import { simulation } from './operations'
import {
  arrange,
  folderKind,
  inside,
  leafName,
  plan,
  requiresWrite,
  lockedPending,
  type FolderKind,
  type Roles,
} from './demoTree'
import { DemoFolderTree, FolderScope } from './DemoFolderTree'
import type { FolderInfo } from './Folders'
import './demoTree.css'

const choices = {
  inbox: {
    label: '待整理',
    title: '全部待整理',
    icon: Inbox,
    note: '先加入图库，之后在「待整理」里逐张归档。',
  },
  whole: {
    label: '完整相册',
    title: '整个文件夹作为相册',
    icon: Images,
    note: '包含所有子目录，可以自己取一个相册名。',
  },
  mixed: {
    label: '混合',
    title: '按子目录分别设置',
    icon: FolderTree,
    note: '把选中的子目录设为相册，其他影像留在待整理。',
  },
}
type Props = { children: ReactNode; saved: () => void }
type Draft = {
  root: FolderInfo
  scope: string[]
  access: 'ro' | 'rw'
  roles: Roles
  labels: Map<string, string>
}
type Step = 'kind' | 'source' | 'scope' | 'split' | 'review' | 'remove'

function startDraft(root: FolderInfo): Draft {
  const tree = simulation!.trees[Number(root.id)]
  return {
    root,
    scope: root.mode ? root.selection!.map((c) => c.relative) : [''],
    access: root.mode ?? 'ro',
    roles: { ...tree.roles },
    labels: new Map(tree.labels),
  }
}
const display = (d: Draft, path: string) => d.labels.get(path) ?? (leafName(path) || d.root.name)
const kinds = Object.keys(choices) as FolderKind[]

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

type Edit = { root: FolderInfo; kind: FolderKind; remove?: boolean }

function FolderRow({
  folder: f,
  expanded,
  toggle,
  edit,
}: {
  folder: FolderInfo
  expanded: boolean
  toggle: () => void
  edit: (target: Edit) => void
}) {
  const demo = simulation!
  const dialog = useRef<HTMLDialogElement>(null)
  const data = demo.folderPlan(f.id)
  const tree = demo.trees[+f.id]
  const kind = folderKind(data)
  const { icon: Icon, label } = choices[kind]
  const title = (path: string) => tree.labels.get(path) || leafName(path) || f.name
  const name = title(data.roots[0])
  const detail =
    kind === 'mixed'
      ? data.albums.size + ' 个相册' + (data.inbox.length ? ' · ' + data.inbox.length + ' 项待整理' : '')
      : (kind === 'whole' && name !== f.name ? '「' + name + '」 · ' : '') + data.total + ' 项'
  const paths = data.roots.map((relative) => demo.pathFor(f, relative))
  const videos = expanded ? demo.items().filter((m) => m.filingMount === f.id && m.video).length : 0
  const stamp = new Date(demo.lastScan()).toLocaleString('zh-CN', {
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
  return (
    <div className="mountEntry">
      <button className="mountRow" aria-expanded={expanded} aria-controls={'info-' + f.id} onClick={toggle}>
        <span className="mountSource">
          <Cover ids={data.roots.flatMap((p) => data.rows.get(p)!.ids)} />
          <span>
            <strong>{f.name}</strong>
            <small title={paths.join('\n')}>
              {paths[0]}
              {paths.length > 1 ? ' 等 ' + paths.length + ' 个目录' : ''}
            </small>
          </span>
        </span>
        <span className="mountKind">
          <span data-kind={kind}>
            <Icon size={14} />
            {label}
          </span>
          <small>{detail}</small>
        </span>
        <span className="mountAccess">
          {f.mode === 'rw' ? <PencilLine size={14} /> : <LockKeyhole size={14} />}
          {f.mode === 'rw' ? '读写' : '只读'}
        </span>
        <ChevronRight className="mountArrow" size={17} />
      </button>
      <section
        id={'info-' + f.id}
        hidden={!expanded}
        className="mountInfo"
        aria-label={f.name + '的文件夹信息'}
      >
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
                  {data.total - videos} 张照片 · {videos} 个视频
                </dd>
              </div>
              <div>
                <dt>最近扫描</dt>
                <dd>{stamp}</dd>
              </div>
            </dl>
            {paths.length > 1 && (
              <div className="mountPaths">
                <span>扫描范围</span>
                {paths.map((path) => (
                  <div key={path}>{path}</div>
                ))}
              </div>
            )}
            {kind === 'mixed' && (
              <div className="mountBreakdown">
                {[...data.albums].map(([path, ids]) => (
                  <div key={'a' + path}>
                    <Images size={15} />
                    <span>{title(path)}</span>
                    <small>{demo.pathFor(f, path)}</small>
                    <span>{ids.length} 项</span>
                  </div>
                ))}
                {data.inbox.length > 0 && (
                  <div>
                    <Inbox size={15} />
                    <span>待整理</span>
                    <small>尚未归入相册</small>
                    <span>{data.inbox.length} 项</span>
                  </div>
                )}
              </div>
            )}
            <div className="mountActions">
              <button className="mountChange" onClick={() => dialog.current?.showModal()}>
                <ArrowLeftRight size={15} />
                切换类别
              </button>
              <button className="mountEdit" onClick={() => edit({ root: f, kind })}>
                编辑设置
              </button>
              <button className="mountDetach" onClick={() => edit({ root: f, kind, remove: true })}>
                移出图库
              </button>
            </div>
            <dialog ref={dialog} className="mountDialog" aria-labelledby={'change-' + f.id}>
              <div className="mountDialogHead">
                <h2 id={'change-' + f.id}>切换类别</h2>
                <button aria-label="关闭" onClick={() => dialog.current?.close()}>
                  <X size={18} />
                </button>
              </div>
              <p>
                {f.name} · 当前为{label}
              </p>
              {kinds
                .filter((k) => k !== kind)
                .map((k) => {
                  const { icon: KindIcon, title, note } = choices[k]
                  const denied = k === 'inbox' && !f.allowWrite
                  return (
                    <button
                      key={k}
                      className="mountOption"
                      disabled={denied}
                      onClick={() => {
                        dialog.current?.close()
                        edit({ root: f, kind: k })
                      }}
                    >
                      <KindIcon size={20} />
                      <span>
                        <strong>{title}</strong>
                        <small>{denied ? '此来源只读，不能设为待整理。' : note}</small>
                      </span>
                      <ChevronRight size={16} />
                    </button>
                  )
                })}
            </dialog>
          </>
        )}
      </section>
    </div>
  )
}

export function DemoFolders({ children, saved }: Props) {
  const demo = simulation!
  const active = demo.folders.filter((f) => f.mode)
  const first = active[0]
  const allMounted = active.length === demo.folders.length
  const [screen, setScreen] = useState<'list' | 'settings' | 'wizard'>(() =>
    location.hash === '#folder-tree' && first ? 'wizard' : 'list',
  )
  const [editing, edit] = useState<Edit | undefined>(() =>
    location.hash === '#folder-tree' && first ? { root: first, kind: 'mixed' } : undefined,
  )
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
      {status && (
        <div className="mountStatus" role="status">
          <Check size={16} />
          {status}
          <button aria-label="关闭提示" onClick={() => notify('')}>
            <X size={14} />
          </button>
        </div>
      )}
      <div className="mountColumns" aria-hidden="true">
        <span>已挂载 · {active.length}</span>
        <span>整理方式</span>
        <span>权限</span>
      </div>
      {active.map((f) => (
        <FolderRow
          key={f.id}
          folder={f}
          expanded={expanded === f.id}
          toggle={() => expand((old) => (old === f.id ? undefined : f.id))}
          edit={(target) => open('wizard', target)}
        />
      ))}
      {allMounted && (
        <p className="mountHint">所有示例来源均已挂载。点击已有文件夹可修改设置，刷新页面可重置演示。</p>
      )}
      {!active.length && <p>还没有挂载文件夹。点击「添加文件夹」选择来源。</p>}
    </section>
  )
}

function Wizard({ target, close }: { target?: Edit; close: (message?: string) => void }) {
  const demo = simulation!
  const editing = target?.root
  const [kind, choose] = useState<FolderKind>(target?.kind ?? 'inbox')
  const [draft, set] = useState<Draft | undefined>(() => editing && startDraft(editing))
  const [step, setStep] = useState<Step>(() => {
    if (!target) return 'kind'
    if (target.remove) return 'remove'
    if (kind === 'whole' && draft!.scope.length > 1) return 'scope'
    return kind === 'mixed' ? 'split' : 'review'
  })
  const [range, selectRange] = useState<string[]>([])
  const free = demo.folders.filter((f) => !f.mode).sort((a, b) => Number(b.allowWrite) - Number(a.allowWrite))
  const original = editing && folderKind(demo.folderPlan(editing.id))
  function go(next: Step) {
    setStep(next)
    window.scrollTo(0, 0)
  }
  function adjust(d: Draft) {
    selectRange(kind === 'whole' && d.scope.length > 1 ? [] : d.scope)
    go('scope')
  }
  function configure(d: Draft, k: FolderKind) {
    if (k === 'whole' && d.scope.length > 1) {
      selectRange([])
      go('scope')
    } else go(k === 'mixed' ? 'split' : 'review')
  }
  function previous() {
    if (step === 'kind') close()
    else if (step === 'scope' && kind === 'whole' && draft!.scope.length > 1) {
      if (editing) close()
      else go('source')
    } else if (step === 'scope' || (step === 'review' && kind === 'mixed'))
      go(kind === 'mixed' ? 'split' : 'review')
    else if (editing) close()
    else if (step === 'source') go('kind')
    else go('source')
  }
  function heading(title: string, intro?: string) {
    const exits =
      step === 'kind' || (!!editing && step !== 'scope' && !(step === 'review' && kind === 'mixed'))
    return (
      <>
        <div className="mountNav">
          <button className="mountBack" onClick={previous}>
            <ArrowLeft size={16} />
            {exits ? '文件夹管理' : '上一步'}
          </button>
          {!exits && (
            <button className="mountCancel" onClick={() => close()}>
              取消
            </button>
          )}
        </div>
        <div className="mountIntro">
          <small>
            {editing ? '管理 · ' + editing.name : '添加文件夹'}
            {step !== 'kind' && step !== 'remove' ? ' / ' + choices[kind].label : ''}
          </small>
          <h1>{title}</h1>
          {intro && <p>{intro}</p>}
        </div>
      </>
    )
  }
  if (step === 'kind')
    return (
      <section className="mountFlow">
        {heading('如何整理这个文件夹？')}
        <div className="mountOptions">
          {kinds.map((k) => {
            const { icon: Icon, title, note } = choices[k]
            return (
              <button
                key={k}
                className="mountOption"
                onClick={() => {
                  choose(k)
                  go('source')
                }}
              >
                <Icon size={23} />
                <span>
                  <strong>{title}</strong>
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
        {heading('选择文件夹', '这里仅展示示例来源，确认前不会加入图库。')}
        <div className="mountOptions">
          {free.map((root) => (
            <button
              key={root.id}
              disabled={kind === 'inbox' && !root.allowWrite}
              className="mountOption"
              onClick={() => {
                const d = draft?.root === root ? draft : startDraft(root)
                set(d)
                configure(d, kind)
              }}
            >
              <Cover ids={Object.keys(demo.folderFiles(root.id))} />
              <span>
                <strong>{root.name}</strong>
                <small>
                  {demo.pathFor(root)} · {Object.keys(demo.folderFiles(root.id)).length} 项 ·{' '}
                  {root.allowWrite ? '可读写' : kind === 'inbox' ? '只读，不能加入待整理' : '只读'}
                </small>
              </span>
              <ChevronRight size={18} />
            </button>
          ))}
        </div>
      </section>
    )
  const d = draft!
  const { root, scope, labels } = d
  const source = demo.trees[+root.id]
  const files = demo.folderFiles(root.id)
  const report = plan(d.roles, files, scope)
  const roles = kind === 'mixed' ? d.roles : arrange(source.roles, report, scope, kind)
  const result = kind === 'mixed' ? report : plan(roles, files, scope)
  // Account for originals in the trash too, since they can return to the same directory.
  const permissions = plan(roles, source.files, scope)
  const needsWrite = requiresWrite(permissions)
  const access = needsWrite && root.allowWrite ? 'rw' : d.access
  const conflict =
    needsWrite && !root.allowWrite
      ? '此来源只读。请将所有影像归入相册，或选择可写的文件夹。'
      : lockedPending(source, permissions)
        ? '待整理影像位于只读子目录。请先解除该目录的只读保护，或保留它的相册归属。'
        : ''
  const rootPath = scope[0]
  const summary = (
    <div className="mountLocation">
      <Cover ids={result.roots.flatMap((p) => result.rows.get(p)!.ids)} />
      <span>
        <strong>{root.name}</strong>
        <small>
          {demo.pathFor(root, rootPath)}
          {scope.length > 1 ? ' 等 ' + scope.length + ' 个目录' : ''} · {result.total} 项
        </small>
      </span>
      <button onClick={() => adjust(d)}>修改范围</button>
    </div>
  )
  if (step === 'remove')
    return (
      <section className="mountFlow">
        {heading(
          '移出「' + root.name + '」？',
          '该目录下的影像将不再出现在图库、相册和待整理中。原件保留在磁盘上。',
        )}
        <div className="mountNext">
          <button
            className="primary"
            onClick={() => {
              demo.bind(root.id, [], 'ro')
              close('已移出「' + root.name + '」，原件已保留')
            }}
          >
            确认移出
          </button>
        </div>
      </section>
    )
  if (step === 'scope')
    return (
      <section className="mountFlow">
        {heading(
          '选择扫描范围',
          kind === 'whole'
            ? '一个完整相册对应一个目录，包含它的所有子目录。'
            : '可选多个目录。选中上级时会包含所有下级。',
        )}
        <FolderScope root={root} range={range} single={kind === 'whole'} select={selectRange} />
        <div className="mountNext">
          <small>已选 {range.length} 个目录</small>
          <button
            className="primary"
            disabled={!range.length}
            onClick={() => {
              set({ ...d, scope: range })
              go(kind === 'mixed' ? 'split' : 'review')
            }}
          >
            使用所选范围
          </button>
        </div>
      </section>
    )
  if (step === 'split')
    return (
      <section className="mountFlow">
        {heading('哪些子目录要成为相册？')}
        {summary}
        <DemoFolderTree
          key={JSON.stringify(scope)}
          root={root}
          roles={d.roles}
          report={report}
          onChange={(roles) => set({ ...d, roles })}
        />
        <div className="mountNext">
          <small aria-live="polite">
            {report.albums.size} 个相册 · {report.inbox.length} 项待整理
          </small>
          <button
            className="primary"
            disabled={!!conflict || folderKind(report) !== 'mixed'}
            onClick={() => go('review')}
          >
            下一步
          </button>
        </div>
        {conflict && (
          <p role="alert" className="mountWarning">
            {conflict}
          </p>
        )}
        {!conflict && folderKind(report) !== 'mixed' && (
          <p className="mountHint">请单独设置至少一个子目录，或返回选择整册或全部待整理。</p>
        )}
      </section>
    )
  const valid = !conflict && (kind !== 'whole' || !!display(d, rootPath).trim())
  function apply() {
    if (!valid || !scope.length || (access === 'rw' && !root.allowWrite)) return
    const names = new Map(source.labels)
    if (kind === 'whole') names.set(rootPath, display(d, rootPath).trim())
    demo.bind(
      root.id,
      scope.map((relative) => demo.browse(root.id, relative).current),
      access,
      roles,
    )
    source.labels = names
    close((editing ? '已更新' : '已添加') + '「' + root.name + '」')
  }
  return (
    <section className="mountFlow">
      {heading(editing ? '确认更改' : '确认添加')}
      {summary}
      {kind === 'whole' ? (
        <label className="mountName">
          相册名称
          <input
            type="text"
            maxLength={60}
            placeholder="输入相册名称"
            value={display(d, rootPath)}
            onChange={(e) => set({ ...d, labels: new Map(labels).set(rootPath, e.target.value) })}
          />
          <small>仅修改图库中的显示名称，磁盘目录名保持不变。</small>
        </label>
      ) : kind === 'mixed' ? (
        <div className="mountReview">
          {[...result.albums].map(([path, ids]) => (
            <div key={path}>
              <Images size={16} />
              <span>
                {source.labels.get(path) || leafName(path) || root.name}
                <small>{demo.pathFor(root, path)}</small>
              </span>
              {ids.length} 项
            </div>
          ))}
          <div>
            <Inbox size={16} />
            <span>待整理</span>
            {result.inbox.length} 项
          </div>
        </div>
      ) : (
        <p className="mountHint">所选范围内的 {result.total} 项影像将全部进入「待整理」。</p>
      )}
      <div className="mountMode">
        <strong>文件夹权限</strong>
        <div role="group" aria-label="文件夹权限">
          <button
            disabled={needsWrite}
            aria-pressed={access === 'ro'}
            onClick={() => set({ ...d, access: 'ro' })}
          >
            <LockKeyhole size={15} />
            只读
          </button>
          <button
            aria-pressed={access === 'rw'}
            disabled={!root.allowWrite}
            onClick={() => set({ ...d, access: 'rw' })}
          >
            <PencilLine size={15} />
            读写
          </button>
        </div>
      </div>
      <p className="mountHint">
        {needsWrite
          ? '待整理影像需要读写权限，归档时会移动原件。'
          : access === 'rw'
            ? '允许移动和删除原件，当前设置不会移动文件。'
            : (root.allowWrite ? '' : '此来源仅允许读取。') +
              '可按目录设为相册、浏览和收藏，不能移动或删除原件。'}
      </p>
      {conflict && (
        <p className="mountWarning" role="alert">
          {conflict}
        </p>
      )}
      {editing && original !== kind && (
        <p className="mountWarning">保存后将替换所选范围内原有的相册归属。原件保持原位。</p>
      )}
      {editing?.selection?.some((c) => !scope.some((p) => inside(c.relative, p))) && (
        <p className="mountWarning">未选中的目录将从图库中移出，原件保留在磁盘上。</p>
      )}
      <div className="mountNext">
        <button className="primary" disabled={!valid} onClick={apply}>
          {access === 'rw' && root.mode !== 'rw'
            ? editing
              ? '启用读写并保存'
              : '以读写方式添加'
            : editing
              ? '保存更改'
              : '确认添加'}
        </button>
      </div>
    </section>
  )
}
