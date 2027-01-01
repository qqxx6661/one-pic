// One short-lived library per public tab. No browser storage, real accounts, files or timers.
import {
  absolutePath,
  blocked,
  exampleTrees,
  inside,
  leafName,
  directories,
  discover,
  overflow,
  parentPath,
  plan,
  type Assignment,
} from './demoTree.ts'
import { measured } from './demo-results.ts'
import type { Insights } from './PluginDetails'
import type { Media } from './library'
import type { FolderInfo, Choice } from './Folders'
import type { Rule } from './Ocr'
import type { Plugin, QueuePolicy } from './queueSummary'
import type { PriorityBatch } from './Queue'
import type { Report } from './Resources'

export type CompletedFolder = { mount: string; path: string; name: string; absolute: string }

type State = 'complete' | 'queued' | 'paused' | 'failed'
type Job = { state: State; cause?: string; priority?: number; enhanced?: boolean }
type Queue = { installed: boolean; suspended: boolean; jobs: Map<string, Job> }
type Command = {
  timelineAt?: number
  lane?: 'all' | 'text' | 'vision' | 'scenes'
  hideText?: boolean
  kind?: Rule['kind'] | 'exact' | 'similar'
  scope?: Rule['scope']
  id?: string | number
  action?: string
  plugin?: Plugin | 'thumbnails'
  discard?: boolean
  enabled?: boolean
  suspended?: boolean
  order?: Plugin[]
  target?: string
  priority?: boolean
  upgrade?: boolean
  anchor?: { id: string; version?: string }
  page?: number
  minutes?: number
  mode?: Report['workload']['mode']
}
type Account = {
  id: string
  username: string
  role: string
  disabled: boolean
  grants: { mount: string; relative: string; token: string }[]
}
const sceneImage = (id: string, sec: number) => './thumbs/' + id + '-' + sec + '.webp'
const MiB = 1024 ** 2
const choice = (mount: string, relative = '') => ({ relative, token: mount + '-' + relative })
export function createDemo(samples: Media[], clock = Date.now) {
  const start = clock()
  let last = start,
    at = start - 45000,
    minutes = 60,
    revision = 0
  const folders: FolderInfo[] = ['镰仓的夏天', '山间徒步', '分享备份'].map((name, i) => ({
    id: String(i),
    name,
    mode: i === 1 ? 'ro' : 'rw',
    allowWrite: true,
    revision: '0',
    containerPath: i === 0 ? '/photos/coast' : undefined,
    selection: [choice(String(i))],
  }))
  // An unbound source lets visitors try adding a directory without local files.
  folders.push({
    id: '3',
    name: '相机存储卡',
    mode: null,
    allowWrite: false,
    revision: '0',
    containerPath: '/photos/camera',
    selection: [],
  })
  folders.push({
    id: '4',
    name: '周末旅行',
    containerPath: '/photos/weekend',
    mode: null,
    allowWrite: true,
    revision: '0',
    selection: [],
  })
  // Synthetic paths illustrate the three installation types. No browser file access.
  const localExamples = new Map([
    ['1', { platform: 'Windows', base: 'D:\\Pictures\\山间徒步' }],
    ['2', { platform: 'macOS', base: '/Users/demo/Pictures/分享备份' }],
  ])
  const pathFor = (folder: FolderInfo, relative = '') =>
    absolutePath(folder.containerPath ?? localExamples.get(folder.id)!.base, relative)
  const platform = (folder: FolderInfo) => localExamples.get(folder.id)?.platform ?? 'Docker'
  const trees = exampleTrees()
  trees[1].labels.set('', '多洛米蒂之夏')
  // A previously linked directory can recover its album when re-imported.
  trees[4].labels.set('海边', '周末看海')
  for (const root of folders) {
    if (!root.mode) continue
    const tree = trees[+root.id]
    root.selection = directories(tree).map((path) => choice(root.id, path))
    if (root.mode === 'ro') tree.locked = new Set(root.selection.map((c) => c.relative))
  }
  // The synthetic filesystem and the user's choices are separate. A manual
  // removal must outlive both a scan and a change to the on-disk listing.
  const watches = trees.map((tree) => ({
    known: new Set(directories(tree)),
    excluded: new Set<string>(),
    readOnly: new Set<string>(),
    prompts: new Set<string>(),
    arrivals: new Set<string>(),
    warning: '',
  }))
  function canWrite(id: string, path: string) {
    return folders[+id].allowWrite && ![...watches[+id].readOnly].some((base) => inside(path, base))
  }
  const mounts = new Map(
    trees.flatMap((tree, index) => Object.keys(tree.files).map((id) => [id, String(index)] as const)),
  )
  const mountOf = (id: string) => mounts.get(id)!
  const media = samples.map((m) => ({ ...m, date: mountOf(m.id) === '1' ? '2025-09-08' : m.date }))
  const pairs = [
    { kind: 'exact', ids: ['s7', 's7-copy'] },
    { kind: 'exact', ids: ['s6', 's6-copy'] },
    { kind: 'exact', ids: ['s10', 's10-copy'] },
    { kind: 'similar', ids: ['s0', 's0-small'] },
    { kind: 'similar', ids: ['s1', 's1-small'] },
  ]
  for (const {
    ids: [source, id],
    kind,
  } of pairs) {
    const item = media.find((m) => m.id === source)!
    const small = kind === 'similar'
    media.push({
      ...item,
      id,
      url: small ? item.poster! : item.url,
      title: item.title + (small ? '（小图）' : '（副本）'),
      date: '2025-03-10',
    })
  }
  // Only reuse pictures from the reviewed public set for the optional new mount.
  for (const id of Object.keys(trees[4].files)) {
    const source = media.find((m) => m.id === id.split('-')[0])!
    media.push({ ...source, id })
  }
  // Keep the showcase search in sync with the inspector. OCR and visual
  // labels sample at different times within the same four-second scene.
  const captureFor = (id: string) =>
    measured[id.endsWith('-weekend') || id.endsWith('-scan') || id === 's7-copy' ? id.split('-')[0] : id]
  for (const m of media) {
    const capture = captureFor(m.id)
    if (!m.video) {
      m.sampleText = capture.text[0]?.[1]
      m.tags = capture.labels[0][1].join(' ')
    } else {
      m.scenes = m.scenes?.map((scene, i, scenes) => {
        const end = scenes[i + 1]?.at ?? Infinity
        const frame = capture.labels.find(([at]) => at >= scene.at && at < end)
        return {
          ...scene,
          text: capture.text.find(([at]) => at === scene.at)?.[1] ?? '',
          tags: frame?.[1].join(' ') ?? '',
          labelAt: frame?.[0],
        }
      })
    }
  }
  const hidden = new Set<string>()
  const directory = (m: Media) => trees[Number(mountOf(m.id))].files[m.id]
  function folderFiles(mount: string) {
    return Object.fromEntries(Object.entries(trees[Number(mount)].files).filter(([id]) => !hidden.has(id)))
  }
  function folderPlan(mount: string) {
    const root = folders[Number(mount)]
    const tree = trees[Number(mount)]
    return plan(tree.roles, folderFiles(mount), root.selection?.map((c) => c.relative) ?? [])
  }
  function available(mount: string) {
    const active = new Set(folders[+mount].selection?.map((c) => c.relative))
    return directories(trees[+mount]).filter(
      (path) => !active.has(path) && !watches[+mount].prompts.has(path),
    )
  }
  function hasPending(mount: string, path: string) {
    return (
      trees[+mount].roles[path] === 'inbox' && !!folders[+mount].selection?.some((c) => c.relative === path)
    )
  }
  // One old logical membership alongside an unassigned photo in the same folder.
  const oldAlbum = { id: 'legacy-sample', name: '旧日旅行', context: '旧版相册' }
  const oldPhoto = 's10-copy'
  let linked = true
  function legacyFor(mount: string, path: string) {
    if (
      !linked ||
      mount !== '2' ||
      path !== '原片副本' ||
      folderFiles(mount)[oldPhoto] !== path ||
      !hasPending(mount, path)
    )
      return
    return { count: 1, albums: [{ name: oldAlbum.name, count: 1 }], stamp: 'sample-' + folders[2].revision }
  }
  function detachLegacy(mount: string, path: string, stamp: string) {
    if (legacyFor(mount, path)?.stamp !== stamp || folders[2].mode !== 'rw' || blocked(trees[2], path))
      throw Error('关联或权限已变化，请刷新后重试')
    linked = false
    return { detached: 1, added: 1 }
  }
  function layout() {
    const groups: Record<string, string> = {}
    const albums = []
    const pending: string[] = []
    for (const root of folders) {
      if (!root.mode) continue
      const data = folderPlan(root.id)
      const tree = trees[Number(root.id)]
      for (const id of data.inbox) {
        if (id === oldPhoto && legacyFor(root.id, tree.files[id])) groups[id] = oldAlbum.id
        else pending.push(id)
      }
      for (const [path, ids] of data.albums) {
        const id = root.id + '/' + path
        for (const file of ids) groups[file] = id
        const enabled = root.mode === 'rw' && !blocked(tree, path)
        albums.push({
          id,
          name: tree.labels.get(path) || leafName(path) || root.name,
          context: undefined as string | undefined,
          relative: path,
          source: root.name,
          mount: root.id,
          writable: enabled,
          mode: enabled ? ('rw' as const) : ('ro' as const),
          canEnable: canWrite(root.id, path),
        })
      }
    }
    const names = albums.map((a) => a.name)
    for (const a of albums)
      if (names.indexOf(a.name) !== names.lastIndexOf(a.name))
        a.context = pathFor(folders[+a.mount], a.relative)
    return { albums, groups, pending }
  }
  const inScope = (m: Media, mount: string, relative: string) =>
    mount === mountOf(m.id) && inside(directory(m), relative)
  function items() {
    return media.flatMap((m) => {
      const root = folders[Number(mountOf(m.id))]
      if (hidden.has(m.id) || !root.mode || !root.selection?.some((c) => directory(m) === c.relative))
        return []
      return [
        {
          ...m,
          folder: root.name,
          writable: root.mode === 'rw' && !blocked(trees[Number(root.id)], directory(m)),
          filingMount: root.id,
          relativeName: (directory(m) ? directory(m) + '/' : '') + m.title + (m.video ? '.mp4' : '.webp'),
        },
      ]
    })
  }
  function browse(mount: string, relative: string) {
    const names = Object.keys(trees[Number(mount)].roles).filter(
      (path) => path && parentPath(path) === relative,
    )
    return {
      current: choice(mount, relative),
      entries: names.map((s) => choice(mount, s)),
      after: null,
    }
  }
  const accounts: Account[] = [
    { id: 'owner', username: '图库主人', role: 'admin', disabled: false, grants: [] },
    {
      id: 'reader',
      username: '小满',
      role: 'reader',
      disabled: false,
      grants: [{ mount: '0', ...choice('0', '海边日记') }],
    },
  ]
  function users(command?: { id?: string; username?: string; action?: string; grants?: Account['grants'] }) {
    if (command) {
      const user = accounts.find((u) => u.id === command.id && u.role === 'reader')
      if (command.action === 'create' && command.username) {
        if (accounts.some((u) => u.username === command.username)) throw 409
        accounts.push({
          id: String(accounts.length),
          username: command.username,
          role: 'reader',
          disabled: false,
          grants: command.grants ?? [],
        })
      } else if (user) {
        if (command.action === 'access') user.grants = command.grants ?? []
        else user.disabled = command.action === 'disable'
      }
    }
    return structuredClone(accounts)
  }

  const policy: QueuePolicy = {
    automatic: true,
    order: [
      'onepic.ocr',
      'onepic.vision',
      'onepic.video',
      'onepic.duplicates',
      'onepic.scenes',
      'onepic.faces',
    ],
  }
  const queue = (installed = true): Queue => ({ installed, suspended: false, jobs: new Map() })
  const queues: Record<Plugin, Queue> = {
    'onepic.ocr': queue(),
    'onepic.vision': queue(),
    'onepic.video': queue(),
    'onepic.duplicates': queue(),
    'onepic.scenes': queue(),
    'onepic.faces': queue(),
  }
  const text = queues['onepic.ocr']
  const video = queues['onepic.video']
  const eligible = (plugin: Plugin, m: Media) =>
    plugin === 'onepic.ocr' || m.video === (plugin === 'onepic.video' || plugin === 'onepic.scenes')
  const utilities = { thumbnails: true }
  let mode: Report['workload']['mode'] = 'auto',
    enhanced = false,
    paused = false,
    warm = true,
    cached = items().length
  let batches: PriorityBatch[] = [],
    sequence = 0
  for (const p of policy.order) {
    for (const m of items().filter((m) => eligible(p, m))) queues[p].jobs.set(m.id, { state: 'complete' })
  }
  for (const id of ['s9', 's4', 's8', 's13', 's14', 's15']) text.jobs.set(id, { state: 'queued' })
  text.jobs.set('s3', { state: 'failed', cause: 'timeout' })
  text.jobs.set('s12', { state: 'failed', cause: 'permission' })
  text.jobs.delete('s1-small')
  video.suspended = true
  video.jobs.set('s16', { state: 'queued' })
  queues['onepic.vision'].jobs.delete('s6-copy')

  function refreshMedia() {
    const active = items()
    for (const p of policy.order) {
      const q = queues[p]
      for (const id of q.jobs.keys()) if (!active.some((m) => m.id === id)) q.jobs.delete(id)
      if (q.installed && policy.automatic)
        for (const m of active)
          if (eligible(p, m) && !previous.has(m.id)) q.jobs.set(m.id, { state: 'queued' })
    }
    const next = new Set(active.map((m) => m.id))
    stats = {
      added: [...next].filter((id) => !previous.has(id)).length,
      updated: 0,
      removed: [...previous].filter((id) => !next.has(id)).length,
    }
    previous = next
    at = clock()
    revision++
    return stats
  }
  let previous = new Set(items().map((m) => m.id))
  let stats = { added: 2, updated: 0, removed: 0 }
  function applyFolders(id: string, changes: Assignment[], remove: string[] = []) {
    const root = folders[+id]
    const tree = trees[+id]
    const watch = watches[+id]
    const paths = changes.map((c) => c.path)
    const error = overflow(paths)
    if (error) throw Error(error)
    if (new Set(paths).size !== paths.length) throw Error('文件夹重复')
    const active = new Set(root.selection?.map((c) => c.relative))
    for (const path of remove) active.delete(path)
    // Validate the complete batch before changing names, access, membership or indexes.
    for (const c of changes) {
      if (!Object.hasOwn(tree.roles, c.path)) throw Error('找不到该文件夹')
      if (c.access === 'rw' && (!canWrite(id, c.path) || watch.prompts.has(c.path)))
        throw Error('此来源仅可读取')
      if (c.role === 'inbox' && c.access !== 'rw') throw Error('待整理文件夹需要读写权限')
      if (c.role === 'album' && c.name !== undefined && (!c.name.trim() || c.name.trim().length > 100))
        throw Error('请填写相册名称')
    }
    for (const path of remove) {
      watch.excluded.add(path)
      watch.prompts.delete(path)
      watch.arrivals.delete(path)
    }
    for (const c of changes) {
      watch.known.add(c.path)
      watch.excluded.delete(c.path)
      watch.prompts.delete(c.path)
      watch.arrivals.delete(c.path)
      active.add(c.path)
      tree.roles[c.path] = c.role
      if (c.role === 'album' && c.name !== undefined) tree.labels.set(c.path, c.name.trim())
      if (c.access === 'ro') tree.locked.add(c.path)
      else tree.locked.delete(c.path)
    }
    root.selection = [...active].map((p) => choice(id, p))
    root.mode = !active.size ? null : root.selection.some((c) => !blocked(tree, c.relative)) ? 'rw' : 'ro'
    root.revision = String(Number(root.revision) + 1)
    if (!root.mode) watch.prompts.clear()
  }
  function configure(id: string, changes: Assignment[], remove: string[] = []) {
    applyFolders(id, changes, remove)
    refreshMedia()
  }

  // Check only the originals that belong to this directory. Child folders
  // have independent assignments, even while organizing all sources together.
  function completedFolder(mount: string, path: string): CompletedFolder | undefined {
    const row = folderPlan(mount).rows.get(path)
    if (row?.role !== 'inbox' || row.direct.length) return
    const root = folders[+mount]
    return { mount, path, name: leafName(path) || root.name, absolute: pathFor(root, path) }
  }
  function removeCompleted({ mount, path }: CompletedFolder) {
    // A scan or restore may have added items since the last move.
    if (!completedFolder(mount, path)) return false
    configure(mount, [], [path])
    return true
  }

  // Introduce two folders once, without mounting new sources or accessing
  // the browser's files. Only use stills and captions from the reviewed set.
  let examplesPending = true
  function stageExamples() {
    if (!examplesPending) return
    examplesPending = false
    for (const [id, path, source, readonly] of [
      ['0', '手机备份/周末随拍', 's7', false],
      ['1', '意大利/雪山旧照', 's10', true],
    ] as const) {
      const tree = trees[+id]
      if (!folders[+id].mode || Object.hasOwn(tree.roles, path)) continue
      const original = media.find((m) => m.id === source)!
      const copy = source + '-scan'
      tree.roles[path] = 'inbox'
      tree.files[copy] = path
      if (readonly) watches[+id].readOnly.add(path)
      mounts.set(copy, id)
      media.push({ ...original, id: copy, title: leafName(path) + ' · ' + original.title })
    }
  }
  function notices() {
    return folders.flatMap((root) => {
      const watch = watches[+root.id]
      if (!watch.arrivals.size && !watch.prompts.size) return []
      const data = folderPlan(root.id)
      const prompts = [...watch.prompts].map((path) => ({ root, path, readonly: true, count: 0 }))
      const added = [...watch.arrivals]
        .filter((path) => data.rows.get(path)?.role === 'inbox')
        .map((path) => ({ root, path, readonly: false, count: data.rows.get(path)!.direct.length }))
      return [...prompts, ...added]
    })
  }
  function scan() {
    let addedFolders = 0,
      readOnlyFolders = 0
    for (const root of folders) {
      if (!root.mode) continue
      const watch = watches[+root.id],
        tree = trees[+root.id]
      const observed = directories(tree)
      const active = new Set(root.selection?.map((c) => c.relative))
      const result = discover(observed, active, watch.known, watch.excluded, (path) => {
        if (root.mode !== 'rw' || blocked(tree, path) || !canWrite(root.id, path)) return false
        let parent = parentPath(path)
        while (parent && !active.has(parent)) parent = parentPath(parent)
        return !active.has(parent) || !blocked(tree, parent)
      })
      watch.warning = result.warning
      if (result.warning) continue
      if (result.added.length)
        applyFolders(
          root.id,
          result.added.map((path) => ({ path, role: 'inbox', access: 'rw' })),
        )
      watch.known = new Set(observed)
      for (const path of watch.prompts) if (!watch.known.has(path)) watch.prompts.delete(path)
      for (const path of result.prompt) watch.prompts.add(path)
      for (const path of result.added) watch.arrivals.add(path)
      addedFolders += result.added.length
      readOnlyFolders += result.prompt.length
    }
    return { ...refreshMedia(), addedFolders, readOnlyFolders }
  }
  function rescan() {
    stageExamples()
    return scan()
  }
  // The shared picker passes source scopes. Expand them just once on import.
  function bind(id: string, selection: Choice[], access: 'ro' | 'rw') {
    const tree = trees[+id]
    const paths = directories(tree).filter((path) => selection.some((c) => inside(path, c.relative)))
    configure(
      id,
      paths.map((path) => ({ path, role: tree.roles[path], access })),
      folders[+id].selection?.map((c) => c.relative),
    )
  }
  function trash(id: string, remove: boolean) {
    if (remove) hidden.add(id)
    else hidden.delete(id)
    refreshMedia()
  }

  const interval = () => ({ eco: 17000, auto: 10000, full: 3000 })[mode]
  const pending = (q: Queue) => [...q.jobs.entries()].filter(([, j]) => j.state === 'queued')
  function active() {
    return policy.order
      .filter((p) => queues[p].installed && !queues[p].suspended && pending(queues[p]).length)
      .slice(0, mode === 'eco' ? 1 : 2)
  }
  const first = (q: Queue) => {
    const jobs = pending(q)
    for (const batch of batches) {
      const found = jobs.find(([, j]) => j.priority === batch.id)
      if (found) return found
    }
    return jobs[0]
  }
  function tick() {
    const now = clock(),
      step = interval()
    while (last + step <= now) {
      const running = active()
      if (!running.length) {
        last = now
        break
      }
      for (const p of running) {
        const q = queues[p]
        const [id] = first(q)
        q.jobs.set(id, { state: 'complete', enhanced: p === 'onepic.ocr' && enhanced })
      }
      last += step
    }
    if (minutes && at + minutes * 60000 <= now) scan()
  }
  function status(p: Plugin) {
    const q = queues[p]
    const running = active().includes(p) ? first(q)?.[0] : undefined
    const jobs = [...q.jobs].map(([id, j]) => {
      const durationMs = (media.find((m) => m.id === id)?.seconds ?? 0) * 1000 || 1
      const state: State | 'running' = id === running ? 'running' : j.state
      return {
        id,
        state,
        durationMs,
        done:
          state === 'complete' ? Math.ceil(durationMs / 2000) : state === 'running' && durationMs > 1 ? 2 : 0,
      }
    })
    const counts = { running: 0, queued: 0, complete: 0, failed: 0, paused: 0 }
    for (const j of jobs) counts[j.state]++
    const pace =
      running && counts.complete >= 2
        ? {
            hourly: 3600000 / interval(),
            seconds: Math.ceil(((1 + counts.queued) * interval()) / 1000),
            samples: counts.complete,
          }
        : undefined
    return {
      jobs,
      counts,
      pace,
      installed: q.installed,
      suspended: q.suspended,
      current: jobs.find((j) => j.state === 'running'),
      stepMs: p === 'onepic.video' ? 5000 : 2000,
    }
  }
  function priority() {
    return batches
      .map((batch) => {
        const q = queues[batch.plugin],
          jobs = pending(q).filter(([, j]) => j.priority === batch.id)
        const running = active().includes(batch.plugin) && first(q)?.[1].priority === batch.id
        return { ...batch, remaining: jobs.length, active: Number(running) }
      })
      .filter((b) => b.remaining && queues[b.plugin].installed)
  }
  function ocr() {
    const sync = {
      serverTime: clock(),
      at,
      minutes,
      next: minutes ? at + minutes * 60000 : null,
      retryAt: at + 15000,
      failed: false,
      scanning: false,
      stats,
      previews: !utilities.thumbnails ? 'off' : paused ? 'paused' : warm ? 'idle' : 'demand',
    }
    return {
      ...status('onepic.ocr'),
      policy,
      slots: mode === 'eco' ? 1 : 2,
      priority: priority(),
      sync,
      backgroundRevision: revision,
      photos: true,
      bundled: 'sample',
      engine: text.installed ? 'sample' : null,
      enhanced,
    }
  }
  function inference() {
    return {
      ...status('onepic.vision'),
      configured: true,
      online: true,
      enhanced,
      video: status('onepic.video'),
      faces: status('onepic.faces'),
      duplicates: status('onepic.duplicates'),
      scenes: status('onepic.scenes'),
    }
  }
  function batch(p: Plugin, d: Command) {
    const q = queues[p],
      scope = d.scope ?? 'all',
      kind =
        p === 'onepic.ocr'
          ? d.kind === 'photo' || d.kind === 'video'
            ? d.kind
            : 'all'
          : p === 'onepic.video' || p === 'onepic.scenes'
            ? 'video'
            : 'photo'
    const selected = items().filter(
      (m) =>
        eligible(p, m) &&
        (kind === 'all' || m.video === (kind === 'video')) &&
        (scope === 'all' || inScope(m, scope.mount, scope.relative)),
    )
    const missing = selected.filter((m) => {
      const job = q.jobs.get(m.id)
      return d.upgrade ? job?.state === 'complete' && !job.enhanced : !job
    })
    const stored = selected.filter((m) => q.jobs.has(m.id))
    if (d.action === 'plan')
      return {
        total: selected.length,
        count: missing.length,
        stored: stored.length,
        pending: stored.filter((m) => q.jobs.get(m.id)?.state === 'queued').length,
        videos: missing.filter((m) => m.video).length,
        estimateBytes:
          missing.filter((m) => !m.video).length *
          (p === 'onepic.scenes' ? 32 : p === 'onepic.duplicates' ? 388 : p === 'onepic.ocr' ? 24576 : 3072),
      }
    if (d.action === 'clear' || d.action === 'rebuild') for (const m of selected) q.jobs.delete(m.id)
    const adding = d.action === 'clear' ? [] : d.action === 'rebuild' ? selected : missing
    for (const m of adding) q.jobs.set(m.id, { state: 'queued' })
    let prioritized = 0
    if (d.priority) {
      const id = ++sequence
      for (const m of selected) {
        const job = q.jobs.get(m.id)
        if (job?.state === 'queued') {
          job.priority = id
          prioritized++
        }
      }
      if (prioritized) batches.unshift({ id, scope, kind, plugin: p, remaining: prioritized, active: 0 })
    }
    return { added: adding.length, prioritized, removed: stored.length }
  }
  function failures(d: Command) {
    const q = queues[d.plugin as Plugin]
    const failed = items().filter((m) => q.jobs.get(m.id)?.state === 'failed')
    if (d.action === 'list')
      return {
        items: failed.map((m) => ({
          id: m.id,
          folder: m.folder,
          name: m.relativeName,
          cause: q.jobs.get(m.id)?.cause,
        })),
        more: false,
      }
    const retry = failed.filter((m) => d.action === 'retryAll' || m.id === d.id)
    for (const m of retry) q.jobs.set(m.id, { state: 'queued' })
    return { added: retry.length }
  }
  function groups(kind: string, page = 0, anchor?: Command['anchor']) {
    const photos = items().filter((m) => queues['onepic.duplicates'].jobs.get(m.id)?.state === 'complete')
    const matches = pairs
      .filter((g) => g.kind === kind)
      .map((g) => photos.filter((m) => g.ids.includes(m.id)))
      .filter((g) => g.length > 1 && (!anchor || g.some((m) => m.id === anchor.id)))
    page = Math.max(0, Math.min(page, matches.length - 1))
    const group = matches[page] ?? []
    if (anchor) group.sort((a, b) => Number(b.id === anchor.id) - Number(a.id === anchor.id))
    return {
      items: group, total: matches.length, page, offset: 0, count: group.length,
      ...(group.some((item) => item.id === 's0-small') && {
        pairingExample: ['A.HEIC', 'A.MOV', 'A-old.jpeg'],
      }),
    }
  }
  function preview() {
    return {
      installed: utilities.thumbnails,
      count: cached,
      bytes: cached * 39000,
      limit: 256 * MiB,
      paused,
      running: false,
      queued: 0,
      auto: { enabled: warm, state: 'done', generated: warm ? cached : 0, skipped: 0 },
    }
  }
  const startedAt = start - 5400000
  function sample(time: number, load: number) {
    const wave = Math.sin(time / 27000) * 0.04 + Math.cos(time / 5700) * 0.026
    const cpu = 0.08 + wave + load * 0.24
    return {
      time,
      cpu,
      memory: 0.23 + load * 0.08 + wave * 0.25,
      hostCpu: 0.17 + cpu * 0.5 + Math.sin(time / 12500) * 0.06,
      hostMemory: 0.55 + wave * 0.1,
      disk: 0.42,
    }
  }
  let history = Array.from({ length: 119 }, (_, i) => sample(start - (119 - i) * 5000, i % 44 < 14 ? 1 : 0))
  function report(): Report {
    const now = clock()
    const running = active(),
      load = running.length
    const snapshot = sample(now, load)
    const next = Math.max(now - 595000, (history.at(-1)?.time ?? now - 5000) + 5000)
    for (let time = next; time <= now; time += 5000) history.push(sample(time, load))
    history = history.slice(-120)
    function worker(p: Plugin | 'previews', n: number, ram: number) {
      const busy = p !== 'previews' && running.includes(p)
      return {
        startedAt: startedAt + 6000,
        rate: busy ? (snapshot.cpu * 2) / load : 0,
        peakRss: ram * MiB,
        rss: busy ? ram * MiB : null,
        loaded: busy,
        tempBytes: 0,
        tempFiles: 0,
        busyMs: n * 1400,
        cpuMs: n * 1000,
        running: busy,
        modelCalls: p === 'onepic.video' ? n * 4 : p === 'onepic.vision' ? n : undefined,
        modelFailures: 0,
      }
    }
    const { video: videoVision, faces, duplicates, scenes, ...vision } = inference(),
      recognized = status('onepic.ocr').counts.complete
    return {
      startedAt,
      uptime: (now - startedAt) / 1000,
      splitVideo: true,
      aiOnline: true,
      schedule: { reserve: 512 * MiB },
      workload: {
        mode,
        slots: mode === 'eco' ? 1 : 2,
        active: load,
        peak: 2,
        waiting:
          policy.order.filter((p) => queues[p].installed && !queues[p].suspended && pending(queues[p]).length)
            .length - load,
        state: mode === 'auto' ? 'fast' : mode,
        diskLow: false,
        scanMs: 5,
        previewMs: 12,
        ocrMs: mode === 'full' ? 25 : mode === 'eco' ? 350 : 35,
      },
      host: {
        cores: 4,
        cpu: snapshot.hostCpu,
        memory: { total: 8192 * MiB, used: 8192 * MiB * snapshot.hostMemory },
      },
      container: {
        cores: 2,
        cpu: snapshot.cpu,
        cpuCores: snapshot.cpu * 2,
        isolated: true,
        memory: { total: 768 * MiB, used: 768 * MiB * snapshot.memory },
      },
      disk: { total: 4000000 * MiB, used: 1680000 * MiB, available: 2320000 * MiB },
      dataPath: '/data',
      processRss: 150 * MiB,
      libraryBytes: 2 * MiB,
      databaseBytes: 1.75 * MiB,
      journalBytes: 0.25 * MiB,
      locations: folders.map((f) => ({
        ...f,
        containerPath: pathFor(f),
        selected: f.selection?.map((s) => s.relative) ?? [],
      })),
      history,
      previews: preview(),
      vision,
      videoVision,
      faces,
      duplicates,
      scenes,
      pluginBytes: {
        ocr: recognized * 19400,
        vision: vision.counts.complete * 3072,
        video: videoVision.counts.complete * 12288,
        faces: faces.counts.complete * 608,
        duplicates: duplicates.counts.complete * 388,
        scenes: scenes.counts.complete * 32,
      },
      workers: {
        ocr: worker('onepic.ocr', recognized, 83),
        vision: worker('onepic.vision', vision.counts.complete, 322),
        video: worker('onepic.video', videoVision.counts.complete, 351),
        faces: worker('onepic.faces', faces.counts.complete, 160),
        duplicates: worker('onepic.duplicates', duplicates.counts.complete, 28),
        scenes: worker('onepic.scenes', scenes.counts.complete, 48),
        previews: worker('previews', cached, 50),
      },
    }
  }
  function insights(id: string, d: Command): Insights {
    const visible = items()
    const item = visible.find((m) => m.id === id)
    if (!item) throw 404
    const state = (q: Queue) => {
      const s = q.jobs.get(id)?.state ?? 'pending'
      return s === 'queued' && q.suspended ? 'paused' : s
    }
    const result: Insights = {}
    const capture = captureFor(id)
    if (text.installed && !d.hideText) {
      result.text = {
        state: state(text),
        next: null,
        entries:
          state(text) === 'complete'
            ? capture.text.map(([at, text, end, confidence]) => ({
                atMs: at * 1000,
                lastMs: end * 1000,
                stepMs: 2000,
                text,
                confidence,
                preview: item.video && item.scenes?.some((s) => s.at === at) ? sceneImage(id, at) : undefined,
              }))
            : [],
      }
    }
    const index = item.video ? video : queues['onepic.vision']
    if (index.installed) {
      result.vision = {
        state: state(index),
        next: null,
        entries:
          state(index) === 'complete'
            ? capture.labels.map(([at, labels]) => ({
                atMs: at * 1000,
                labels,
              }))
            : [],
      }
    }
    const scenes = queues['onepic.scenes']
    if (item.video && scenes.installed) {
      const complete = state(scenes) === 'complete'
      result.scenes = {
        state: state(scenes),
        next: null,
        durationMs: 16000,
        coveredMs: complete ? 16000 : 0,
        entries: complete
          ? (item.scenes ?? []).map((s, i) => ({
              atMs: s.at * 1000,
              endMs: (item.scenes?.[i + 1]?.at ?? 16) * 1000,
              preview: utilities.thumbnails && !paused ? sceneImage(id, s.at) : undefined,
            }))
          : [],
      }
    }
    if (item.video && d.timelineAt !== undefined) {
      result.timeline = { previous: null, next: null }
      for (const key of ['text', 'scenes', 'vision'] as const) {
        const part = result[key]
        if (part && d.lane && d.lane !== 'all' && d.lane !== key) part.entries = []
      }
    }
    const compare = queues['onepic.duplicates']
    if (!item.video && compare.installed) {
      const pair = pairs.find((p) => p.ids.includes(id))
      const others = visible.filter(
        (m) => m.id !== id && pair?.ids.includes(m.id) && compare.jobs.get(m.id)?.state === 'complete',
      )
      result.related = {
        state: state(compare),
        next: null,
        entries:
          state(compare) === 'complete'
            ? others.map((item) => ({ item, exact: pair?.kind === 'exact' }))
            : [],
      }
    }
    return result
  }
  function run(path: string, d: Command = {}, method = 'GET') {
    tick()
    if (path === 'media/insights') return insights(String(d.id), d)
    if (path === 'resources') {
      if (d.mode) {
        mode = d.mode
        last = clock()
      }
      if (d.minutes !== undefined) minutes = d.minutes
      return report()
    }
    if (path === 'utilities') {
      if (d.plugin && d.plugin !== 'thumbnails') throw 400
      if (d.plugin === 'thumbnails') {
        utilities[d.plugin] = d.action === 'install'
        if (d.discard) {
          cached = 0
          warm = false
        }
      }
      return utilities
    }
    if (path === 'previews') {
      if (d.action === 'auto') {
        warm = true
        cached = items().length
      }
      if (d.action === 'demand' || d.action === 'clear') warm = false
      if (d.action === 'clear') cached = 0
      if (d.action === 'pause' || d.action === 'resume') paused = d.action === 'pause'
      return preview()
    }
    if (path === 'priority') {
      if (d.order) policy.order = d.order
      if (d.enabled !== undefined) policy.automatic = d.enabled
      const found = batches.find((b) => b.id === d.id)
      if (found) {
        batches = batches.filter((b) => b !== found)
        if (d.action === 'top') batches.unshift(found)
      }
      return policy
    }
    if (path === 'tasks/failures') return failures(d)
    if (path === 'duplicates/groups') return groups(String(d.kind), d.page, d.anchor)
    if (path === 'faces/people')
      return {
        installed: queues['onepic.faces'].installed,
        people: [],
        summary: { named: 0, unnamed: 0, hidden: 0, totalFaces: 0 },
      }
    if (path === 'faces/media') return { person: { id: 1, name: '', hidden: false }, entries: [], next: null }
    if (path === 'faces/manage') return { ok: true }
    const p =
      d.target === 'scenes'
        ? 'onepic.scenes'
        : d.target === 'duplicates'
          ? 'onepic.duplicates'
          : d.target === 'faces'
            ? 'onepic.faces'
            : d.target === 'video'
              ? 'onepic.video'
              : 'onepic.vision'
    if (path === 'ocr/batch') return batch('onepic.ocr', d)
    if (path === 'scenes/batch') return batch('onepic.scenes', d)
    if (path === 'duplicates/batch') return batch('onepic.duplicates', d)
    if (path === 'faces/batch') return batch('onepic.faces', d)
    if (path === 'vision/batch') return batch(p, d)
    if (path === 'ocr/status') return ocr()
    if (path.startsWith('ocr/')) {
      const [, id, task] = path.split('/')
      if (method === 'DELETE') text.jobs.delete(id)
      else text.jobs.set(id, { state: task === 'pause' ? 'paused' : 'queued' })
      return ocr()
    }
    if (path === 'inference' || path === 'plugins/ocr' || path === 'plugins/ocr/install') {
      const q = path === 'inference' ? queues[p] : text
      if (d.action === 'install' || d.action === 'uninstall') {
        q.installed = d.action === 'install'
        if (d.discard) q.jobs.clear()
      }
      if (d.action === 'enhanced') enhanced = !!d.enabled
      if (d.action === 'pause' || d.action === 'resume') q.suspended = d.action === 'pause'
      if (d.suspended !== undefined) q.suspended = d.suspended
      return q === text ? ocr() : inference()
    }
    throw Error('Unsupported demo operation')
  }
  return {
    run,
    items,
    folders,
    browse,
    bind,
    trash,
    scan,
    rescan,
    notices,
    scanWarnings: () => watches.flatMap((w, i) => (w.warning ? [folders[i].name + ' · ' + w.warning] : [])),
    dismiss: (id: string, path: string) => watches[+id].arrivals.delete(path),
    examplesPending: () => examplesPending,
    canWrite,
    users,
    mountOf,
    trees,
    folderPlan,
    oldAlbum,
    legacyFor,
    detachLegacy,
    available,
    configure,
    completedFolder,
    removeCompleted,
    pathFor,
    platform,
    hasPending,
    lastScan: () => at,
    folderFiles,
    poster: (id: string) => media.find((m) => m.id === id)?.poster,
    layout,
    indexed: (plugin: Plugin, id: string) =>
      queues[plugin].installed && queues[plugin].jobs.get(id)?.state === 'complete',
  }
}
