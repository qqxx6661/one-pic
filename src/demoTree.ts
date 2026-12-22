// In-memory examples only. A directory's role belongs to its path, never to a file.
export type Role = 'inherit' | 'album' | 'inbox'
export type Preset = 'whole' | 'children' | 'auto' | 'inbox'
export type Roles = Record<string, Role>
export type Tree = {
  roles: Roles
  files: Record<string, string>
  labels: Map<string, string>
  locked: Set<string>
}
export const inside = (path: string, base: string) => !base || path === base || path.startsWith(base + '/')
export const parentPath = (path: string) => path.split('/').slice(0, -1).join('/')
export const leafName = (path: string) => path.split('/').at(-1)!
const make = (rows: [string, Role, string[]][]): Tree => ({
  roles: Object.fromEntries(rows.map(([path, role]) => [path, role])),
  files: Object.fromEntries(rows.flatMap(([path, , ids]) => ids.map((id) => [id, path]))),
  labels: new Map(),
  locked: new Set(),
})
export function exampleTrees(): Tree[] {
  const trees = [
    make([
      ['', 'inherit', []],
      ['海边日记', 'album', ['s7']],
      ['海边日记/江之岛', 'album', ['s8']],
      ['海边日记/街角散步', 'album', ['s1']],
      ['海边日记/街角散步/六月', 'inherit', []],
      ['海边日记/街角散步/六月/长谷寺', 'album', ['s6']],
      ['海边日记/街角散步/六月/长谷寺/绣球小径', 'album', ['s3']],
      ['手机备份', 'inbox', []],
      ['手机备份/小满的 iPhone', 'inherit', ['s0', 's5']],
      ['手机备份/小林的安卓手机', 'inherit', ['s2', 's4']],
    ]),
    make([
      ['', 'album', ['s16']],
      ['意大利', 'inherit', []],
      ['意大利/多洛米蒂', 'inherit', ['s9', 's14']],
      ['意大利/多洛米蒂/湖区', 'inherit', ['s10', 's11']],
      ['意大利/多洛米蒂/山谷', 'inherit', ['s12', 's13']],
      ['营地', 'inherit', ['s15', 's17']],
    ]),
    make([
      ['', 'inbox', []],
      ['小图', 'inherit', ['s0-small', 's1-small']],
      ['原片副本', 'inherit', ['s6-copy', 's10-copy']],
    ]),
    make([
      ['', 'inherit', []],
      ['旅行照片', 'album', ['s7-copy']],
    ]),
    make([
      ['', 'inherit', []],
      ['海边', 'inherit', ['s0-weekend', 's4-weekend']],
      ['海边/花园', 'inherit', ['s3-weekend']],
      ['山里', 'inherit', ['s9-weekend', 's14-weekend']],
      ['随手拍', 'inherit', ['s1-weekend', 's6-weekend']],
    ]),
  ]
  trees[0].roles = flatRoles(trees[0].roles)
  return trees
}

export const blocked = (tree: Tree, path: string) => [...tree.locked].some((p) => inside(path, p))
export type Branch = {
  path: string
  role: Role
  album: string | null
  direct: string[]
  ids: string[]
  children: string[]
  pending: number
}

// Each selected scope is independent. Never inherit from an unselected ancestor.
// The empty string is a legitimate album (the mount itself), null means unfiled.
export function plan(roles: Roles, files: Record<string, string>, scope = ['']) {
  const rows = new Map<string, Branch>()
  const roots: string[] = []
  const paths = Object.keys(roles)
    .filter((p) => scope.some((s) => inside(p, s)))
    .sort((a, b) => a.length - b.length)
  for (const path of paths) {
    const parent = path ? rows.get(parentPath(path)) : undefined
    const role = roles[path]
    const album = role === 'album' ? path : role === 'inbox' ? null : (parent?.album ?? null)
    rows.set(path, { path, role, album, children: [], direct: [], ids: [], pending: 0 })
    ;(parent?.children ?? roots).push(path)
  }
  const albums = new Map<string, string[]>()
  const inbox: string[] = []
  for (const row of rows.values()) if (row.role === 'album') albums.set(row.path, [])
  for (const [id, path] of Object.entries(files)) {
    const row = rows.get(path)
    if (!row) continue
    row.direct.push(id)
    if (row.album === null) inbox.push(id)
    else albums.get(row.album)!.push(id)
    row.ids.push(id)
    if (row.album === null) row.pending++
  }
  for (const path of paths.reverse()) {
    const parent = path ? rows.get(parentPath(path)) : undefined
    if (!parent) continue
    const row = rows.get(path)!
    parent.ids.push(...row.ids)
    parent.pending += row.pending
  }
  return { rows, roots, albums, inbox, total: roots.reduce((n, path) => n + rows.get(path)!.ids.length, 0) }
}

// A bulk choice replaces rules only within the selected subtree, in the draft.
export function arrange(roles: Roles, report: ReturnType<typeof plan>, bases: string[], preset: Preset) {
  const next = { ...roles }
  for (const row of report.rows.values()) {
    const base = bases.find((p) => inside(row.path, p))
    if (base === undefined) continue
    const top = row.path === base
    const album =
      preset === 'whole'
        ? top
        : preset === 'children'
          ? !top && parentPath(row.path) === base
          : preset === 'auto' && row.direct.length > 0
    next[row.path] = album
      ? 'album'
      : top && (preset === 'inbox' || preset === 'children')
        ? 'inbox'
        : 'inherit'
  }
  return next
}

export type FolderKind = 'inbox' | 'whole' | 'mixed'

// Describe the mapping itself, even if a directory happens to be empty today.
export function folderKind(view: ReturnType<typeof plan>): FolderKind {
  if (!view.albums.size) return 'inbox'
  if (
    view.roots.length === 1 &&
    view.albums.size === 1 &&
    view.albums.has(view.roots[0]) &&
    [...view.rows.values()].every((row) => row.album === view.roots[0])
  )
    return 'whole'
  return 'mixed'
}

export function absolutePath(base: string, relative = '') {
  if (!relative) return base
  const separator = /^(?:[a-z]:\\|\\\\)/i.test(base) ? '\\' : '/'
  return base.replace(/[\\/]+$/, '') + separator + relative.split('/').join(separator)
}

export function requiresWrite(view: ReturnType<typeof plan>) {
  return view.total > 0 ? view.inbox.length > 0 : view.roots.length > 0 && !view.albums.size
}

export function lockedPending(tree: Tree, view: ReturnType<typeof plan>) {
  return view.inbox.some((id) => blocked(tree, tree.files[id]))
}

// A mixed import counts every subdirectory, even if it contains no media.
// The source itself is not a subdirectory. Narrowing the scope can reduce the count.
export const mixedLimit = 1000
export function mixedOverflow(view: ReturnType<typeof plan>) {
  const n = view.rows.size - Number(view.rows.has(''))
  return n > mixedLimit
    ? '已选 ' + n + ' 个子文件夹，混合导入最多支持 ' + mixedLimit + ' 个。请缩小范围或拆分文件夹后再导入。'
    : ''
}

// Only the whole-folder option inherits. In the flat editor a choice always
// applies to the originals directly in a single directory, including loose files.
export function flatRoles(roles: Roles) {
  const next = { ...roles }
  for (const path of Object.keys(next)) if (next[path] === 'inherit') next[path] = 'inbox'
  return next
}

const byPath = new Intl.Collator('zh-CN', { numeric: true })

export function flatDirectories(view: ReturnType<typeof plan>, showRoot = false) {
  return [...view.rows.values()]
    .filter(
      (row) => row.path || showRoot || row.direct.length || row.role === 'album' || !row.children.length,
    )
    .sort((a, b) => byPath.compare(a.path, b.path))
}
