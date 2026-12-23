// In-memory examples only. A directory's role belongs to its path, never to a file.
export type Role = 'album' | 'inbox'
export type Assignment = { path: string; role: Role; access: 'ro' | 'rw'; name?: string }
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
  return [
    make([
      ['', 'inbox', []],
      ['海边日记', 'album', ['s7']],
      ['海边日记/江之岛', 'album', ['s8']],
      ['海边日记/街角散步', 'album', ['s1']],
      ['海边日记/街角散步/六月', 'inbox', []],
      ['海边日记/街角散步/六月/长谷寺', 'album', ['s6']],
      ['海边日记/街角散步/六月/长谷寺/绣球小径', 'album', ['s3']],
      ['手机备份', 'inbox', []],
      ['手机备份/小满的 iPhone', 'inbox', ['s0', 's5']],
      ['手机备份/小林的安卓手机', 'inbox', ['s2', 's4']],
    ]),
    make([
      ['', 'album', ['s16']],
      ['意大利', 'album', []],
      ['意大利/多洛米蒂', 'album', ['s9', 's14']],
      ['意大利/多洛米蒂/湖区', 'album', ['s10', 's11']],
      ['意大利/多洛米蒂/山谷', 'album', ['s12', 's13']],
      ['营地', 'album', ['s15', 's17']],
    ]),
    make([
      ['', 'inbox', []],
      ['小图', 'inbox', ['s0-small', 's1-small']],
      ['原片副本', 'inbox', ['s6-copy', 's10-copy']],
    ]),
    make([
      ['', 'inbox', []],
      ['旅行照片', 'album', ['s7-copy']],
    ]),
    make([
      ['', 'inbox', []],
      ['海边', 'inbox', ['s0-weekend', 's4-weekend']],
      ['海边/花园', 'inbox', ['s3-weekend']],
      ['山里', 'inbox', ['s9-weekend', 's14-weekend']],
      ['随手拍', 'inbox', ['s1-weekend', 's6-weekend']],
    ]),
  ]
}

export function absolutePath(base: string, relative = '') {
  if (!relative) return base
  const separator = /^(?:[a-z]:\\|\\\\)/i.test(base) ? '\\' : '/'
  return base.replace(/[\\/]+$/, '') + separator + relative.split('/').join(separator)
}

// The mount grants a ceiling on access. Inside it each row only owns its direct files.
export const blocked = (tree: Pick<Tree, 'locked'>, path: string) => tree.locked.has(path)
export const directoryLimit = 1000
const byPath = new Intl.Collator('zh-CN', { numeric: true })

export function directories(tree: Tree) {
  const paths = Object.keys(tree.roles)
  const loose = Object.values(tree.files).includes('')
  return paths.filter((path) => path || loose || paths.length === 1).sort(byPath.compare)
}
export function overflow(paths: string[]) {
  const n = paths.length - Number(paths.includes(''))
  return n > directoryLimit
    ? '发现 ' + n + ' 个子文件夹，一次最多可导入 ' + directoryLimit + ' 个。请先拆分文件夹后再添加。'
    : ''
}

export type Directory = { path: string; role: Role; direct: string[]; count?: number }
export function plan(roles: Roles, files: Record<string, string>, paths: string[]) {
  const rows = new Map<string, Directory>()
  const albums = new Map<string, string[]>()
  const inbox: string[] = []
  for (const path of paths) {
    if (!Object.hasOwn(roles, path)) continue
    const direct: string[] = []
    const role = roles[path]
    rows.set(path, { path, role, direct })
    if (role === 'album') albums.set(path, direct)
  }
  let total = 0
  for (const [id, path] of Object.entries(files)) {
    const row = rows.get(path)
    if (!row) continue
    row.direct.push(id)
    if (row.role === 'inbox') inbox.push(id)
    total++
  }
  return { rows, albums, inbox, total }
}

// A scan compares the observed paths with the previous directory snapshot,
// never with the number of photos. An excluded path stays excluded even if
// the directory is recreated. An explicitly managed child has its own scope.
export function discover(
  observed: string[],
  active: Set<string>,
  known: Set<string>,
  excluded: Set<string>,
  writable: (path: string) => boolean,
) {
  const added: string[] = [],
    prompt: string[] = []
  for (const path of observed) {
    if (active.has(path) || known.has(path)) continue
    let current = path
    while (current && !active.has(current) && !excluded.has(current)) current = parentPath(current)
    if (excluded.has(current)) continue
    if (writable(path)) added.push(path)
    else prompt.push(path)
  }
  const warning = overflow([...added, ...prompt])
  return warning ? { added: [], prompt: [], warning } : { added, prompt, warning }
}
