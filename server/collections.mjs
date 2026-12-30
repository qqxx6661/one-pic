import { randomBytes } from 'node:crypto'

const mediaId = /^[0-9a-f]{64}$/
export const collectionId = /^(?:favorites|[0-9a-f]{32})$/
const maxAlbums = 500

function check(ok, status = 400) {
  if (!ok) throw Object.assign(Error('Invalid collection request'), { status })
}

function albumName(raw) {
  check(typeof raw === 'string')
  const name = raw.trim().normalize('NFC')
  check(name.length && name.length <= 100 && !/[\x00-\x1f\x7f]/.test(name))
  return name
}

// Collections belong to this private library. Keep associations separate from
// the replaceable media index, so a rescan or restore can recover the selection.
// Include the mount identity to avoid transferring it to a different disk.
export function collectionStore(db, albumDeleted, mounts) {
  db.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS collections (
      id TEXT PRIMARY KEY, name TEXT UNIQUE
    );
    INSERT OR IGNORE INTO collections(id,name) VALUES('favorites',NULL);
    CREATE TABLE IF NOT EXISTS collection_items (
      album TEXT NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
      media TEXT NOT NULL, root TEXT NOT NULL,
      PRIMARY KEY(album,media,root)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS membership ON collection_items(media,root);
    CREATE TABLE IF NOT EXISTS collection_state (
      id INTEGER PRIMARY KEY, revision INTEGER NOT NULL
    );
    INSERT OR IGNORE INTO collection_state VALUES(1,0)`)
  db.exec(`CREATE TABLE IF NOT EXISTS locations(
 id TEXT PRIMARY KEY,mount TEXT NOT NULL,relative TEXT NOT NULL,token TEXT NOT NULL,
 base TEXT,name TEXT NOT NULL,owner TEXT NOT NULL,mode TEXT NOT NULL, UNIQUE(mount,relative))`)
  const albums = db.prepare(
    'SELECT c.id,coalesce(l.name,c.name) AS name,l.mount,l.relative FROM collections c LEFT JOIN locations l ON l.id=c.id WHERE c.name IS NOT NULL ORDER BY c.rowid',
  )
  const revision = db.prepare('SELECT revision FROM collection_state WHERE id=1')
  const byId = db.prepare('SELECT * FROM collections WHERE id=?')
  const byName = db.prepare('SELECT id FROM collections WHERE name=?')
  const count = db.prepare('SELECT count(*) AS n FROM collections WHERE name IS NOT NULL')
  const insert = db.prepare('INSERT INTO collections(id,name) VALUES(?,?)')
  const item = db.prepare('SELECT id,motion,mount,version FROM media WHERE id=? AND parent IS NULL')
  const membership = db.prepare(
    'SELECT DISTINCT album FROM collection_items WHERE root=? AND media IN (?,?) ORDER BY album',
  )
  const has = db.prepare('SELECT 1 FROM collection_items WHERE album=? AND root=? AND media IN (?,?) LIMIT 1')
  const include = db.prepare('INSERT OR IGNORE INTO collection_items VALUES(?,?,?)')
  const exclude = db.prepare('DELETE FROM collection_items WHERE album=? AND root=? AND media IN (?,?)')
  const current = () => revision.get().revision
  const presentAlbum = (row) => {
    const out = { id: row.id, name: row.name }
    if (row.mount) {
      const root = mounts?.roots.find((r) => r.id === row.mount)
      if (root) {
        out.mount = row.mount
        out.group = root.name
        out.relative = row.relative ?? ''
      }
    }
    return out
  }
  const list = (scope) => {
    const rows = !scope
      ? albums.all()
      : db
          .prepare(
            `SELECT k.id,coalesce(l.name,k.name) AS name,l.mount,l.relative FROM collections k LEFT JOIN locations l ON l.id=k.id WHERE k.name IS NOT NULL AND (l.owner=? OR k.id IN
      (SELECT c.album FROM collection_items c JOIN media m ON m.id=c.media AND m.mount=c.root
       WHERE m.id IN (${scope.ids}))) ORDER BY k.rowid`,
          )
          .all(scope.user, scope.json)
    return {
      revision: current(),
      albums: rows
        .map(presentAlbum)
        .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true })),
    }
  }
  const memberships = (id, motion, root, scope) =>
    membership
      .all(root, id, motion)
      .flatMap(({ album }) =>
        album === (scope?.favorites ?? 'favorites')
          ? ['favorites']
          : album !== 'favorites' && collectionId.test(album)
            ? [album]
            : [],
      )

  function create(name) {
    check(count.get().n < maxAlbums, 413)
    const id = randomBytes(16).toString('hex')
    insert.run(id, name)
    return id
  }
  function select(album, row, selected) {
    if (selected) {
      if (has.get(album, row.mount, row.id, row.motion)) return 0
      if (album !== 'favorites' && !album.startsWith('user:')) {
        // Even old clients may never create a second ordinary membership.
        if (
          membership
            .all(row.mount, row.id, row.motion)
            .some((a) => a.album !== 'favorites' && !a.album.startsWith('user:'))
        )
          return 0
      }
      return include.run(album, row.id, row.mount).changes
    }
    // A formerly independent MOV may have been selected before Live Photo pairing.
    return exclude.run(album, row.mount, row.id, row.motion).changes
  }

  // Legacy browser data is sent only after confirmation. Merge, never replace.
  function merge(data) {
    check(data.confirm === 'merge' && Array.isArray(data.albums) && data.albums.length <= maxAlbums)
    let added = 0,
      skipped = 0,
      created = 0,
      remaining = 16384
    const original = db.prepare('SELECT coalesce(parent,id) AS id FROM media WHERE id=?')
    function group(album, ids) {
      check(Array.isArray(ids))
      remaining -= ids.length
      check(remaining >= 0, 413)
      for (const id of ids) {
        check(typeof id === 'string' && mediaId.test(id))
        const media = original.get(id)
        if (!media) skipped++
        else {
          const row = item.get(media.id)
          if (album === 'favorites') {
            added += select(album, row, true)
            continue
          }
          const current = membership
            .all(row.mount, row.id, row.motion)
            .filter((a) => a.album !== 'favorites' && !a.album.startsWith('user:'))
          if (current.some((a) => a.album === album)) continue
          const bound = db.prepare('SELECT 1 FROM locations WHERE id=?')
          if (bound.get(album) || current.some((a) => bound.get(a.album))) {
            skipped++
            continue
          }
          if (
            current.length ||
            db.prepare('SELECT 1 FROM previous_albums WHERE media=? AND root=?').get(row.id, row.mount)
          ) {
            for (const link of [...current, { album }]) {
              db.prepare('INSERT OR IGNORE INTO previous_albums VALUES(?,?,?,?)').run(
                row.id,
                row.mount,
                link.album,
                byId.get(link.album).name,
              )
              exclude.run(link.album, row.mount, row.id, row.motion)
            }
            db.prepare('INSERT OR IGNORE INTO inbox SELECT ?,?,coalesce(max(ordinal),0)+1 FROM inbox').run(
              row.id,
              row.mount,
            )
            skipped++
          } else added += select(album, row, true)
        }
      }
    }
    group('favorites', data.favorites)
    for (const entry of data.albums) {
      const name = albumName(entry?.name)
      let album = byName.get(name)?.id
      if (!album) {
        album = create(name)
        created++
      }
      group(album, entry.ids)
    }
    return { added, skipped, created }
  }

  function update(data, scope) {
    check(data && typeof data === 'object' && !Array.isArray(data))
    const { action, media, version, selected } = data
    let album = data.album
    if (scope) {
      check(action === 'set' && album === 'favorites', 403)
      check(typeof media === 'string' && scope.allows(media), 404)
      album = scope.favorites
    }
    db.exec('BEGIN IMMEDIATE')
    try {
      let changed = false
      let result = {}
      if (action === 'merge') {
        const stats = merge(data)
        changed = !!(stats.added || stats.created)
        result = { stats }
      } else {
        if (action !== 'create') {
          check(typeof album === 'string' && (scope ? album === scope.favorites : collectionId.test(album)))
          check(byId.get(album), 404)
          check(!db.prepare('SELECT 1 FROM locations WHERE id=?').get(album), 409)
        }
        if (action === 'rename' || action === 'delete') {
          check(album !== 'favorites')
          // A stale delete must not discard another device's newly added items.
          check(data.revision === current(), 409)
          if (action === 'delete') {
            check(data.confirm === 'delete')
            const dirs =
              albumDeleted &&
              db
                .prepare(
                  `SELECT DISTINCT m.mount,onepic_dir(m.path) dir
              FROM collection_items c JOIN media m ON m.id=c.media AND m.mount=c.root WHERE c.album=?`,
                )
                .all(album)
            db.prepare('DELETE FROM collections WHERE id=?').run(album)
            albumDeleted?.(dirs)
          } else {
            const name = albumName(data.name)
            const found = byName.get(name)
            check(!found || found.id === album, 409)
            db.prepare('UPDATE collections SET name=? WHERE id=?').run(name, album)
          }
          changed = true
        } else {
          check(action === 'create' || (action === 'set' && typeof selected === 'boolean'))
          let target = album
          if (action === 'create') {
            const name = albumName(data.name)
            check(!byName.get(name), 409)
            target = create(name)
            changed = true
          }
          if (action === 'set' || media !== undefined) {
            check(typeof media === 'string' && mediaId.test(media))
            const row = item.get(media)
            check(row, 404)
            check(row.version === version, 409)
            if (select(target, row, action === 'create' || selected)) changed = true
            result = { item: { id: media, collections: memberships(row.id, row.motion, row.mount, scope) } }
          }
        }
      }
      if (changed) db.exec('UPDATE collection_state SET revision=revision+1 WHERE id=1')
      const snapshot = list(scope)
      db.exec('COMMIT')
      return { ...snapshot, changed, ...result }
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  return { list, update, current, memberships }
}
