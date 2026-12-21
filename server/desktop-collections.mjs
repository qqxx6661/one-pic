import { createHash } from 'node:crypto'
import { relative } from 'node:path'
import { lstatSync } from 'node:fs'

// Only the desktop parent provides old IDs. Never interpret input as a path.
// Previous IDs bound a bookmark, relative filename and inode, so a different
// disk or a replacement file must not acquire another asset's memberships.
export function importPreviewLists(db, mounts, collections, legacy) {
  if (!legacy) return
  db.exec('CREATE TABLE IF NOT EXISTS desktop_import(id INTEGER PRIMARY KEY)')
  if (db.prepare('SELECT 1 FROM desktop_import WHERE id=1').get()) return
  const data = JSON.parse(legacy)
  if (!Array.isArray(data.favorites) || !Array.isArray(data.albums)) return
  const wanted = new Set([...data.favorites, ...data.albums.flatMap((a) => a.ids)])
  if (!wanted.size && !data.albums.length) return
  const mapping = new Map()
  const roots = new Map(mounts.roots.map((r) => [r.id, r]))
  for (const row of db.prepare('SELECT id,mount,path FROM media').iterate()) {
    const root = roots.get(row.mount)
    if (!root?.nativeId) continue
    const info = lstatSync(row.path, { bigint: true })
    if (!info.isFile()) continue
    const old = createHash('sha256')
      .update(root.nativeId + '/' + relative(root.path, row.path) + '/' + info.ino)
      .digest('hex')
    if (wanted.has(old)) mapping.set(old, row.id)
  }
  const ids = (values) => values.map((id) => mapping.get(id)).filter(Boolean)
  collections.update({
    action: 'merge',
    confirm: 'merge',
    favorites: ids(data.favorites),
    albums: data.albums.map((a) => ({ name: a.name, ids: ids(a.ids) })),
  })
  db.prepare('INSERT INTO desktop_import VALUES(1)').run()
}
