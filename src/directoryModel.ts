import { showcase } from './library'
import type { Choice, FolderInfo } from './Folders'
import { absolutePath, plan, type Assignment, type Role, type Roles } from './demoTree'
import { simulation } from './operations'

export type LegacyLinks = { count: number; albums: { name: string; count: number }[]; stamp: string }
type Row = {
  legacy?: LegacyLinks
  path: string
  token: string
  canWrite: boolean
  name?: string
  kind?: Role | 'prompt'
  mode?: string
  count: number
  videos?: number
  cover?: string
  source?: string
  notice?: boolean
  offline?: boolean
  removed?: boolean
}
export type Remote = Omit<FolderInfo, 'selection'> & {
  selection: (Choice & { managed: boolean })[]
  preferWrite?: boolean
  preserved: { path: string; name?: string }[]
  basePath: string
  platform: string
  version: string
  rows: Row[]
}
export type Folder = FolderInfo & {
  disk?: {
    info: Remote
    rows: Map<string, Row>
    base?: Choice
    protectedRows?: string[]
    tree: { roles: Roles; locked: Set<string>; labels: Map<string, string> }
  }
}
export type Inventory = { roots: Remote[]; scannedAt: number }
export type Preview = { resume?: boolean; root: Remote; rows: Row[]; base: Choice; protectedRows: string[] }
export type BatchImportJob = {
  id: number
  running: boolean
  cancelled: boolean
  total: number
  done: number
  addedTargets: number
  addedFolders: number
  addedMedia: number
  skipped: number
  failed: number
  current: string | null
  startedAt: number
  finishedAt: number | null
  errors: { label: string; error: string }[]
  pendingTargets?: { mount: string; relative: string; label: string }[]
  pendingMounts?: string[]
}
export function fromDisk(info: Remote, preview?: Preview): Folder {
  const rows = preview?.rows ?? info.rows
  const tree = {
    roles: Object.fromEntries(rows.map((r) => [r.path, r.kind === 'album' ? 'album' : 'inbox'])) as Roles,
    locked: new Set(rows.filter((r) => r.mode !== 'rw').map((r) => r.path)),
    labels: new Map(rows.flatMap((r) => (r.name ? [[r.path, r.name] as const] : []))),
  }
  return {
    ...info,
    disk: {
      info,
      rows: new Map(rows.map((r) => [r.path, r])),
      tree,
      base: preview?.base,
      protectedRows: preview?.protectedRows,
    },
  }
}
export const treeFor = (root: Folder) => root.disk?.tree ?? simulation!.trees[+root.id]
export const pathFor = (root: Folder, path = '') =>
  root.disk ? absolutePath(root.disk.info.basePath, path) : simulation!.pathFor(root, path)
export const canWrite = (root: Folder, path: string) =>
  root.disk ? !!root.disk.rows.get(path)?.canWrite : simulation!.canWrite(root.id, path)
export const sourceFor = (root: Folder, path: string) =>
  root.disk?.rows.get(path)?.source ?? root.id + '/' + path
export const legacyFor = (root: Folder, path: string): LegacyLinks | undefined =>
  root.disk ? root.disk.rows.get(path)?.legacy : simulation!.legacyFor(root.id, path)
export async function detachLegacy(root: Folder, path: string, legacy: LegacyLinks) {
  const disk = root.disk
  if (!disk) return simulation!.detachLegacy(root.id, path, legacy.stamp)
  return request<{ detached: number; added: number }>('detachLegacy', {
    mount: root.id,
    path,
    token: disk.rows.get(path)!.token,
    revision: disk.info.version,
    stamp: legacy.stamp,
    confirm: 'detach',
  })
}
export function reportFor(root: Folder, roles: Roles, paths: string[]) {
  if (!root.disk) return plan(roles, simulation!.folderFiles(root.id), paths)
  const data = plan(roles, {}, paths)
  for (const row of data.rows.values()) {
    const entry = root.disk.rows.get(row.path)!
    row.count = entry.count
    data.total += entry.count
    if (entry.cover) row.direct.push(entry.cover)
  }
  return data
}
export async function request<T>(action: string, body: object = {}): Promise<T> {
  if (showcase) throw Error('公开演示只使用示例目录')
  const response = await fetch('/api/v1/filing', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, ...body }),
  })
  const data = await response.json().catch(() => null)
  if (!response.ok || !data) throw Error(data?.error || '无法读取文件夹，请检查连接和权限')
  return data
}
export async function configure(root: Folder, changes: Assignment[], remove: string[] = []) {
  const disk = root.disk
  if (!disk) return simulation!.configure(root.id, changes, remove)
  await request('saveFolders', {
    mount: root.id,
    base: disk.base,
    revision: disk.info.version,
    confirmRemove: remove.length > 0,
    confirmWrite: changes.some((c) => c.access === 'rw'),
    changes: [...changes, ...remove.map((path) => ({ path, role: 'excluded' }))].map((c) => ({
      ...c,
      token: disk.rows.get(c.path)!.token,
    })),
  })
}
