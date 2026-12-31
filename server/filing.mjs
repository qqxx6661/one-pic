// One real directory per album. Clients only send IDs, never filesystem paths.
import { randomBytes, randomUUID } from 'node:crypto'
import {
  constants,
  accessSync,
  linkSync,
  unlinkSync,
  lstatSync,
  realpathSync,
  mkdirSync,
  renameSync,
  rmdirSync,
} from 'node:fs'
import { basename, dirname, join, relative, sep } from 'node:path'
import { directory, target, matchesScope, visibleDirectory } from './directories.mjs'
import { key, version, pin } from './mounts.mjs'

export function check(ok, status = 409, message = '目录或文件已更改，请刷新后重试') {
  if (!ok) throw Object.assign(Error(message), { status })
}
export function leaf(value) {
  const name = typeof value === 'string' ? value.trim().normalize('NFC') : ''
  check(
    name &&
      name.length <= 170 &&
      Buffer.byteLength(name) <= 240 &&
      visibleDirectory(name) &&
      !/[<>:"|?*]/.test(name) &&
      !/[. ]$/.test(name) &&
      !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name) &&
      !/(?:\.photoslibrary|\.app|\.bundle|\.photolibrary|\.framework|\.package|\.library|\.sparsebundle)$/i.test(
        name,
      ),
    400,
    '名称无效，请换一个简短的名称',
  )
  return name
}
const stamp = (s) => [s.dev, s.ino, s.size, s.mtimeNs].join(':')
const stat = (p) => lstatSync(p, { bigint: true })
function maybe(p) {
  try {
    return stat(p)
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
  }
}
function within(parent, p) {
  return p === parent || p.startsWith(parent + sep)
}
export function guarded(folder, fn) {
  check(realpathSync(folder) === folder)
  const d = process.platform === 'linux' ? pin(folder) : null
  try {
    return fn(d?.base ?? folder)
  } finally {
    d?.close()
  }
}
export function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const value = fn()
    db.exec('COMMIT')
    return value
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
}
function writable(folder) {
  try {
    accessSync(folder, constants.W_OK | constants.X_OK)
    return true
  } catch {
    return false
  }
}
export function filingStore(db, mounts, rules, changed) {
  db.exec(`
 CREATE TABLE IF NOT EXISTS inbox(media TEXT PRIMARY KEY,root TEXT NOT NULL,ordinal INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS inbox_order ON inbox(ordinal,media);
 CREATE TABLE IF NOT EXISTS previous_albums(media TEXT NOT NULL,root TEXT NOT NULL,album TEXT NOT NULL,label TEXT NOT NULL,PRIMARY KEY(media,root,album));
 CREATE TABLE IF NOT EXISTS reserved_ids(id TEXT PRIMARY KEY);
 CREATE TABLE IF NOT EXISTS moved_media(id TEXT PRIMARY KEY,mount TEXT NOT NULL,path TEXT NOT NULL,physical TEXT NOT NULL,logical TEXT NOT NULL, UNIQUE(mount,path));
 CREATE TABLE IF NOT EXISTS moves(token TEXT PRIMARY KEY,actor TEXT NOT NULL,entry TEXT NOT NULL,created INTEGER NOT NULL,done INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS media_path_lookup ON media(mount,path);
 CREATE INDEX IF NOT EXISTS library_inbox_member ON collection_items(root,media,album);`)
  const loc = db.prepare('SELECT * FROM locations WHERE id=?')
  const places = db.prepare('SELECT * FROM locations ORDER BY rowid')
  const item = db.prepare('SELECT * FROM media WHERE id=?')
  const mapping = db.prepare('SELECT * FROM moved_media WHERE mount=? AND path=?')
  const mapped = db.prepare('SELECT * FROM moved_media WHERE id=?')
  const reserved = db.prepare('SELECT 1 FROM reserved_ids WHERE id=?')
  const note = db.prepare('INSERT OR REPLACE INTO moved_media VALUES(?,?,?,?,?)')
  const enqueue = db.prepare('INSERT OR IGNORE INTO inbox VALUES(?,?,?)')
  const drop = db.prepare('DELETE FROM inbox WHERE media=?')
  const bump = () => db.exec('UPDATE collection_state SET revision=revision+1 WHERE id=1')
  const previous = db.prepare(
    'SELECT c.album,coalesce(l.name,k.name) AS name FROM collection_items c JOIN collections k ON k.id=c.album LEFT JOIN locations l ON l.id=k.id WHERE c.media=? AND c.root=? AND k.name IS NOT NULL',
  )
  const clear = db.prepare(
    'DELETE FROM collection_items WHERE media=? AND root=? AND album IN (SELECT id FROM collections WHERE name IS NOT NULL)',
  )
  const add = db.prepare('INSERT OR IGNORE INTO collection_items VALUES(?,?,?)')
  const names = db.prepare('SELECT label FROM previous_albums WHERE media=? AND root=?')
  const old = db.prepare('INSERT OR IGNORE INTO previous_albums VALUES(?,?,?,?)')
  const start = db.prepare('SELECT coalesce(max(ordinal),0)+1 n FROM inbox')
  function identity(mount, path) {
    const moved = mapping.get(mount, path)
    if (moved) return moved
    let id = key(path)
    // Never give a newly imported file the ID of an original moved elsewhere.
    while (reserved.get(id) || mapped.get(id)) id = key(id + '\0' + mount + '\0' + path)
    return { id }
  }
  function logical(id, physical) {
    const m = mapped.get(id)
    return m?.physical === physical ? m.logical : physical
  }
  function details(row) {
    const record = mapped.get(row.id)
    return {
      physical: record?.logical === row.version ? record.physical : row.version,
      location: key(row.mount + '\0' + row.path + '\0' + row.version),
    }
  }
  const locationPath = (root, l) => join(root.path, ...l.relative.split('/'))
  function source(root, path) {
    const rel = relative(root.path, dirname(path)).split(sep).join('/')
    let name = rel
    for (;;) {
      const row = byPath.get(root.id, name)
      if (row) return row
      if (name === rel && rules.current(root, dirname(path))) return
      if (!name) break
      name = name.includes('/') ? name.slice(0, name.lastIndexOf('/')) : ''
    }
  }
  const byPath = db.prepare('SELECT * FROM locations WHERE mount=? AND relative=?')
  function resolve(l, scope, write = false) {
    check(l, 404, '找不到此位置')
    const root = mounts.get(l.mount)
    const p = target(root, l)
    check(matchesScope(root, join(p, 'file')), 403)
    const parent = l.base && loc.get(l.base)
    if (parent) {
      check(l.owner === parent.owner && l.mount === parent.mount)
      check(dirname(p) === target(root, parent))
    }
    if (scope) check(l.owner === scope.user, 403, '没有该空间的写入权限')
    const ok =
      root.mode === 'rw' &&
      root.allowWrite &&
      l.mode === 'rw' &&
      (!parent || parent.mode === 'rw') &&
      writable(p)
    if (write) check(ok, 403, '目录为只读，无法修改原件')
    return { root, path: p, ok }
  }
  // Each reader automatically sees their assigned space. A broader grant on
  // the enclosing share must never reveal another account's private space.
  mounts.personal = () =>
    places
      .all()
      .filter((l) => !l.base && l.owner)
      .flatMap((l) => {
        const root = mounts.roots.find((r) => r.id === l.mount)
        if (!root) return []
        let active = false
        try {
          resolve(l)
          active = true
        } catch {}
        return [{ owner: l.owner, mount: l.mount, path: locationPath(root, l) + sep, active }]
      })
  function canChange(row, scope) {
    const root = mounts.roots.find((r) => r.id === row.mount)
    if (!root?.allowWrite || root.mode !== 'rw' || root.shared || !rules.access(root, dirname(row.path), true))
      return false
    const l = source(root, row.path)
    return (
      (!scope || l?.owner === scope.user) &&
      (!l || l.mode === 'rw') &&
      (!l?.base || loc.get(l.base)?.mode !== 'ro')
    )
  }
  function checkSource(row, scope) {
    const root = mounts.get(row.mount)
    check(!root.shared, 403, '已开启共享目录保护（仅标记），禁止移动或移入回收站')
    check(
      root.mode === 'rw' &&
        root.allowWrite &&
        matchesScope(root, row.path) &&
        rules.access(root, dirname(row.path), true),
      403,
      '来源只读，无法移动或删除',
    )
    const l = source(root, row.path)
    if (l) resolve(l, scope, true)
    else check(!scope, 403, '此目录未授权写入')
    check(writable(dirname(row.path)), 403, '来源没有写入权限')
    return l
  }
  function ownInbox(scope) {
    // A shared read grant never exposes the owner's personal work queue.
    return ` AND m.id IN (${scope.ids}) AND EXISTS(SELECT 1 FROM json_each(?) j WHERE m.mount=json_extract(j.value,'$.mount') AND instr(m.path,json_extract(j.value,'$.path'))=1)`
  }
  function inboxArgs(scope) {
    if (!scope) return []
    const owned = mounts.personal().filter((p) => p.active && p.owner === scope.user)
    return [scope.json, JSON.stringify(owned)]
  }
  function list(scope, selected) {
    const folders = [],
      spaces = [],
      albums = []
    if (!scope)
      for (const r of mounts.roots) {
        if (!r.mode) continue
        for (const c of r.selection) {
          try {
            const p = target(mounts.get(r.id), c)
            if (!rules.access(r, p, false) || (source(r, join(p, 'file')) && !rules.current(r, p))) continue
            folders.push({
              id: c.token,
              ...(rules.managed(r, c) && { managed: true }),
              mount: r.id,
              relative: c.relative,
              name: [r.name, c.relative].filter(Boolean).join(' / '),
              writable: r.mode === 'rw' && r.allowWrite && writable(p) && rules.access(r, p, true),
            })
          } catch {}
        }
      }
    for (const l of places.all()) {
      if (scope && l.owner !== scope.user) continue
      try {
        const { root, ok } = resolve(l, scope)
        const parent = l.base && loc.get(l.base)
        const canEnable =
          root.mode === 'rw' &&
          root.allowWrite &&
          (!parent || parent.mode === 'rw') &&
          writable(target(root, l))
        const info = {
          id: l.id,
          name: l.name,
          writable: ok,
          mode: l.mode,
          base: l.base,
          canEnable,
          ...(!scope && { relative: l.relative, mount: l.mount, source: root.name, owner: l.owner }),
        }
        if (l.base) albums.push(info)
        else spaces.push(info)
      } catch {}
    }
    const allowed = scope ? ownInbox(scope) : ''
    const grouped = db
      .prepare(
        `SELECT m.mount,onepic_dir(m.path) AS dir,count(*) AS n
      FROM inbox i JOIN media m ON m.id=i.media AND i.root=m.mount
      WHERE m.parent IS NULL ${allowed} GROUP BY m.mount,onepic_dir(m.path) ORDER BY min(i.ordinal)`,
      )
      .all(...inboxArgs(scope))
    const sources = grouped.map(({ mount, dir, n }) => {
      const root = mounts.roots.find((r) => r.id === mount)
      const rel = root ? relative(root.path, dir).split(sep).join('/') : ''
      const canPromote =
        !scope &&
        !!root &&
        root.mode === 'rw' &&
        root.allowWrite &&
        !!rel &&
        !loc.get(mount) &&
        !byPath.get(mount, rel) &&
        !places.all().some((l) => l.mount === mount && within(dir, locationPath(root, l)))
      return {
        id: key(mount + '\0' + dir),
        name: basename(dir),
        count: n,
        ...(canPromote ? { canPromote: true } : {}),
      }
    })
    const names = new Set()
    const repeated = new Set()
    for (const src of sources) {
      if (names.has(src.name)) repeated.add(src.name)
      names.add(src.name)
    }
    sources.forEach((src, i) => {
      if (repeated.has(src.name)) src.name = scope ? src.name + ' · ' + (i + 1) : grouped[i].dir
    })
    const remaining = sources.reduce((sum, row) => sum + row.count, 0)
    const count = selected ? (sources.find((row) => row.id === selected)?.count ?? 0) : remaining
    return {
      folders,
      spaces,
      albums,
      count,
      remaining,
      sources: [{ id: '', name: '全部来源', count: remaining }, ...sources],
    }
  }
  function base(id, scope, write) {
    const space = loc.get(id)
    if (space) {
      check(!space.base, 400)
      return { ...resolve(space, scope, write), owner: space.owner, relative: space.relative }
    }
    check(!scope, 403)
    for (const root of mounts.roots) {
      const c = root.selection.find((x) => x.token === id)
      if (c) {
        const p = target(mounts.get(root.id), c)
        check(
          root.mode &&
            rules.access(root, p, write) &&
            (!source(root, join(p, 'file')) || rules.current(root, p)),
          403,
        )
        if (write) check(root.allowWrite && root.mode === 'rw' && writable(p), 403, '需要可写的图库文件夹')
        return { root, path: p, owner: '', relative: c.relative }
      }
    }
    check(false, 404)
  }
  function create(data, scope) {
    const isAlbum = data.action === 'album',
      bind = data.action === 'bind'
    check(isAlbum || !scope, 403)
    const name = leaf(data.name)
    check(name.length <= 100, 400)
    if (!isAlbum) check(!loc.get(data.base), 400)
    const from = base(data.base, scope, !bind)
    const owner = isAlbum ? from.owner : data.owner || ''
    if (!isAlbum && owner)
      check(
        !bind && db.prepare("SELECT 1 FROM users WHERE id=? AND role='reader' AND disabled=0").get(owner),
        400,
      )
    const rel = [from.relative, name].filter(Boolean).join('/')
    const path = join(from.path, name)
    check(!rules.current(from.root, path), 409, '目录已有管理记录，请通过文件夹管理恢复或调整设置')
    check(!byPath.get(from.root.id, rel), 409, '此目录已关联')
    const id = isAlbum || bind ? randomBytes(16).toString('hex') : randomUUID()
    if (isAlbum || bind)
      check(
        !db.prepare('SELECT 1 FROM locations WHERE base IS NOT NULL AND owner=? AND name=?').get(owner, name),
        409,
        '已有同名相册',
      )
    const exists = maybe(path)
    if (bind) {
      check(
        exists?.isDirectory() && data.token === directory(from.root, rel).token,
        409,
        '请在当前目录重新选择',
      )
      check(!places.all().some((l) => l.mount === from.root.id && within(path, locationPath(from.root, l))))
    } else {
      check(!exists, 409, '磁盘上已有同名目录，请换名或关联已有目录')
      guarded(from.path, (p) => mkdirSync(join(p, name), { mode: 0o700 }))
    }
    try {
      const d = directory(from.root, rel)
      const mode = bind ? 'ro' : 'rw'
      transaction(db, () => {
        if (isAlbum || bind) {
          // Internal collection keys are unique even for identically named albums of two accounts.
          db.prepare('INSERT INTO collections VALUES(?,?)').run(id, 'album:' + id)
        }
        const managed =
          (isAlbum || bind) &&
          !from.owner &&
          !loc.get(data.base) &&
          rules.created(from.root, d, id, name, mode)
        db.prepare('INSERT INTO locations VALUES(?,?,?,?,?,?,?,?)').run(
          id,
          from.root.id,
          rel,
          d.token,
          managed ? 'directory' : isAlbum || bind ? data.base : null,
          name,
          owner,
          mode,
        )
        if (bind) indexAlbum(loc.get(id), path)
        bump()
      })
      changed()
      return { id }
    } catch (e) {
      if (!bind)
        try {
          rmdirSync(path)
        } catch {}
      throw e
    }
  }
  function setMode(data, scope) {
    const row = loc.get(data.id)
    check(row && ['ro', 'rw'].includes(data.mode) && data.previous === row.mode)
    check(!scope || row.base, 403)
    resolve(row, scope)
    if (data.mode === 'rw') {
      check(data.confirmWrite === true, 403)
      resolve({ ...row, mode: 'rw' }, scope, true)
    }
    transaction(db, () => {
      db.prepare('UPDATE locations SET mode=? WHERE id=?').run(data.mode, row.id)
      rules.mode(row, data.mode)
    })
    changed()
  }
  function indexAlbum(l, path) {
    // Files directly inside an associated folder. Nested albums never inherit parent membership.
    const rows = db.prepare(
      `SELECT m.id,m.mount FROM media m WHERE mount=? AND path>=? AND path<?
         AND instr(substr(path,length(?)+1),?)=0 AND parent IS NULL
         AND NOT EXISTS (SELECT 1 FROM collection_items c WHERE c.album=? AND c.media=m.id AND c.root=m.mount)`,
    )
    const prefix = path + sep
    for (const row of rows.iterate(
      l.mount,
      prefix,
      path + String.fromCharCode(sep.charCodeAt(0) + 1),
      prefix,
      sep,
      l.id,
    )) {
      clear.run(row.id, row.mount)
      add.run(l.id, row.id, row.mount)
      drop.run(row.id)
    }
  }
  function reconcile() {
    // Coalesce an old standalone motion clip before checking conflicts.
    db.exec(`INSERT OR IGNORE INTO collection_items
      SELECT c.album,m.parent,c.root FROM collection_items c JOIN media m ON m.id=c.media AND m.mount=c.root
      JOIN collections k ON k.id=c.album WHERE m.parent IS NOT NULL AND k.name IS NOT NULL;
      DELETE FROM collection_items WHERE album IN (SELECT id FROM collections WHERE name IS NOT NULL)
      AND (media,root) IN (SELECT id,mount FROM media WHERE parent IS NOT NULL);`)
    let n = start.get().n
    for (const row of db
      .prepare(
        `SELECT c.media,c.root FROM collection_items c JOIN collections k ON c.album=k.id WHERE k.name IS NOT NULL GROUP BY c.root,c.media HAVING count(*)>1`,
      )
      .all()) {
      for (const a of previous.all(row.media, row.root)) old.run(row.media, row.root, a.album, a.name)
      clear.run(row.media, row.root)
      enqueue.run(row.media, row.root, n++)
    }
    for (const l of places.all()) {
      if (!l.base) continue
      try {
        indexAlbum(l, resolve(l).path)
      } catch (e) {
        if (e.code === 'ERR_SQLITE_ERROR') throw e
      }
    }
    // Any unfiled media placed inside the default '_待整理' inbox space (including via SMB/Finder)
    // automatically enters the inbox queue so both web upload and direct folder drop work,
    // without altering legacy or private manual spaces.
    const unfiledInSpace = db.prepare(
      `SELECT m.id,m.mount FROM media m WHERE m.mount=? AND m.path>=? AND m.path<? AND m.parent IS NULL
       AND NOT EXISTS (SELECT 1 FROM collection_items c JOIN collections k ON k.id=c.album
         WHERE k.name IS NOT NULL AND c.media=m.id AND c.root=m.mount)
       AND NOT EXISTS (SELECT 1 FROM inbox i WHERE i.media=m.id)
       ORDER BY m.sortTime DESC, m.id`,
    )
    for (const l of places.all()) {
      if (l.base || l.owner || l.mode !== 'rw' || l.name !== '_待整理') continue
      try {
        const res = resolve(l)
        if (!res.ok) continue
        const prefix = res.path + sep
        const hi = res.path + String.fromCharCode(sep.charCodeAt(0) + 1)
        for (const row of unfiledInSpace.iterate(l.mount, prefix, hi)) {
          enqueue.run(row.id, row.mount, n++)
        }
      } catch (e) {
        if (e.code === 'ERR_SQLITE_ERROR') throw e
      }
    }
    db.exec('DELETE FROM moves WHERE done=1 AND created<unixepoch()*1000-86400000')
  }
  function queue(data, scope) {
    let n = start.get().n,
      added = 0
    if (data.album) {
      check(!scope && !loc.get(data.album), 403)
      added = db
        .prepare(
          `INSERT OR IGNORE INTO inbox SELECT m.id,m.mount,?+row_number() OVER (ORDER BY m.sortTime DESC,m.id)
        FROM collection_items c JOIN media m ON c.media=m.id AND c.root=m.mount
        JOIN collections k ON k.id=c.album WHERE k.id=? AND k.name IS NOT NULL AND m.parent IS NULL`,
        )
        .run(n, data.album).changes
    } else if (data.base) {
      const { root, path } = base(data.base, scope, true)
      // Managed folders already reconcile their writable direct files during scans.
      const choice = root.selection.find((c) => c.token === data.base)
      if (choice && rules.managed(root, choice)) return { added: 0 }
      const prefix = path + sep
      added = db
        .prepare(
          `INSERT OR IGNORE INTO inbox SELECT m.id,m.mount,?+row_number() OVER (ORDER BY m.sortTime DESC,m.id)
    FROM media m WHERE m.mount=? AND instr(m.path,?)=1 AND m.parent IS NULL AND NOT EXISTS
    (SELECT 1 FROM collection_items c JOIN collections k ON k.id=c.album AND k.name IS NOT NULL WHERE c.media=m.id AND c.root=m.mount)`,
        )
        .run(n, root.id, prefix).changes
    } else {
      check(Array.isArray(data.ids) && data.ids.length <= 500, 400)
      for (const id of data.ids) {
        const row = item.get(id)
        check(row && !row.parent && (!scope || scope.allows(id)), 404)
        if (scope || rules.current(mounts.get(row.mount), dirname(row.path))) checkSource(row, scope)
        added += enqueue.run(row.id, row.mount, n++).changes
      }
    }
    changed()
    return { added }
  }
  function notify(row, scope) {
    const { location } = details(row)
    const prev = scope ? [] : names.all(row.id, row.mount).map((a) => a.label)
    return {
      placement: location,
      ...(!scope && {
        filingMount: row.mount,
        filingOwner:
          source(
            mounts.roots.find((r) => r.id === row.mount),
            row.path,
          )?.owner || '',
      }),
      ...(prev.length ? { previousAlbums: prev } : {}),
      ...(!row.parent && { canFile: canChange(row, scope) }),
    }
  }
  function pending(scope, limit = 12, selected) {
    check(!selected || typeof selected === 'string', 400)
    check(Number.isInteger(limit) && limit > 0 && limit <= 200, 400)
    return db
      .prepare(
        `SELECT m.* FROM inbox i JOIN media m ON m.id=i.media AND i.root=m.mount
  WHERE m.parent IS NULL ${scope ? ownInbox(scope) : ''} ${selected ? ' AND onepic_source(m.mount,onepic_dir(m.path))=?' : ''} ORDER BY i.ordinal,i.media LIMIT ?`,
      )
      .all(...inboxArgs(scope), ...(selected ? [selected] : []), limit)
  }
  function skip(id, scope) {
    check(!scope || scope.allows(id), 404)
    if (scope) {
      const row = item.get(id)
      check(row && source(mounts.get(row.mount), row.path)?.owner === scope.user, 403)
    }
    db.prepare('UPDATE inbox SET ordinal=? WHERE media=?').run(start.get().n, id)
  }
  const history = db.prepare('SELECT * FROM moves WHERE token=?')
  function pinPair(part, work) {
    const a = mounts.get(part.mount),
      b = mounts.get(part.destMount)
    check(target(a, part.dir) === dirname(part.before) && target(b, part.toDir) === dirname(part.after))
    checkSource({ mount: a.id, path: part.before })
    checkSource({ mount: b.id, path: part.after })
    return guarded(dirname(part.before), (p) =>
      guarded(dirname(part.after), (q) =>
        work(join(p, basename(part.before)), join(q, basename(part.after))),
      ),
    )
  }
  function same(s, f) {
    return s?.isFile() && stamp(s) === f
  }
  function rollBack(entry) {
    for (const part of entry.parts) {
      pinPair(part, (src, dst) => {
        let s = maybe(src),
          d = maybe(dst)
        if (!s) {
          check(same(d, part.stamp))
          linkSync(dst, src)
          s = stat(src)
        }
        check(same(s, part.stamp))
        if (same(d, part.stamp) && s.nlink === 2n) unlinkSync(dst)
        check(stat(src).nlink === 1n)
        note.run(part.id, part.mount, part.before, version(stat(src)), part.logical)
      })
    }
  }
  function recover() {
    for (const j of db.prepare('SELECT * FROM moves WHERE done=0').all()) {
      const entry = JSON.parse(j.entry)
      rollBack(entry)
      db.prepare('DELETE FROM moves WHERE token=?').run(j.token)
    }
  }
  function move(data, scope, actor) {
    let undo
    if (data.action === 'undo') {
      const j = history.get(data.token)
      check(j?.actor === actor && j.done && j.created >= Date.now() - 86400000, 409, '本次操作已无法撤销')
      undo = JSON.parse(j.entry)
    }
    const row = item.get(undo?.parts[0].id ?? data.media)
    check(row && !row.parent && (!scope || scope.allows(row.id)), 404)
    const location = details(row).location
    check((undo ? undo.after : data.location) === location)
    checkSource(row, scope)
    const album = undo ? null : loc.get(data.album)
    check(undo || album?.base, 400)
    const dest = album && resolve(album, scope, true)
    const rows = row.motion ? [row, item.get(row.motion)] : [row]
    if (undo) check(undo.parts.length === rows.length)
    const parts = rows.map((r, i) => {
      const from = checkSource(r, scope)
      const root = mounts.get(r.mount)
      const to = undo ? mounts.get(undo.parts[i].mount) : dest.root
      const after = undo ? undo.parts[i].before : join(dest.path, leaf(basename(r.path)))
      if (undo)
        check(
          undo.parts[i].id === r.id && undo.parts[i].after === r.path && undo.parts[i].logical === r.version,
        )
      const next = checkSource({ mount: to.id, path: after }, scope)
      check((from?.owner || '') === (next?.owner || ''), 403, '请在同一账号的空间内整理')
      check(r.mount === to.id, 409, '跨挂载移动暂不可用，请选择同一来源的相册')
      check(r.path !== after, 409, '已经在此相册')
      const s = stat(r.path)
      check(s.isFile() && s.nlink === 1n && version(s) === details(r).physical)
      check(s.dev === stat(dirname(after)).dev, 409, '无法跨磁盘移动，请保留原件')
      check(
        !maybe(after) && !db.prepare('SELECT 1 FROM media WHERE path=?').get(after),
        409,
        '目标已有同名文件，原件未移动',
      )
      const dir = directory(root, relative(root.path, dirname(r.path)).split(sep).join('/'))
      const toDir = directory(to, relative(to.path, dirname(after)).split(sep).join('/'))
      return {
        id: r.id,
        mount: r.mount,
        destMount: to.id,
        before: r.path,
        after,
        dir,
        toDir,
        stamp: stamp(s),
        logical: r.version,
        original: previous.all(r.id, r.mount),
      }
    })
    const token = randomUUID()
    const after = key(parts[0].destMount + '\0' + parts[0].after + '\0' + row.version)
    const pendingRow = db.prepare('SELECT * FROM inbox WHERE media=?').get(row.id)
    const entry = { parts, after, pending: pendingRow, history: names.all(row.id, row.mount) }
    db.prepare('INSERT INTO moves VALUES(?,?,?,?,0)').run(token, actor, JSON.stringify(entry), Date.now())
    try {
      // link is exclusive. Never overwrite another file. Retain ALL sources
      // until both members of a Live Photo have been materialized and verified.
      for (const p of parts)
        pinPair(p, (src, dst) => {
          const s = stat(src)
          check(s.nlink === 1n && same(s, p.stamp) && version(s) === details(item.get(p.id)).physical)
          linkSync(src, dst)
          check(same(stat(dst), p.stamp))
        })
      for (const p of parts)
        pinPair(p, (src, dst) => {
          check(same(stat(src), p.stamp) && same(stat(dst), p.stamp) && stat(src).nlink === 2n)
          unlinkSync(src)
        })
      transaction(db, () => {
        for (const [i, p] of parts.entries()) {
          const s = stat(p.after)
          check(same(s, p.stamp) && s.nlink === 1n)
          db.prepare('INSERT OR IGNORE INTO reserved_ids VALUES(?)').run(p.id)
          note.run(p.id, p.destMount, p.after, version(s), p.logical)
          db.prepare('UPDATE media SET path=?, name=?,mount=? WHERE id=?').run(
            p.after,
            basename(p.after),
            p.destMount,
            p.id,
          )
          clear.run(p.id, p.mount)
          drop.run(p.id)
          if (undo)
            for (const c of undo.parts[i].original)
              if (db.prepare('SELECT 1 FROM collections WHERE id=?').get(c.album))
                add.run(c.album, p.id, p.destMount)
        }
        if (album) add.run(album.id, row.id, dest.root.id)
        if (undo?.pending) enqueue.run(row.id, row.mount, undo.pending.ordinal)
        db.prepare('DELETE FROM previous_albums WHERE media=?').run(row.id)
        if (undo) for (const { label } of undo.history) old.run(row.id, row.mount, randomUUID(), label)
        if (undo) db.prepare('DELETE FROM moves WHERE token IN (?,?)').run(data.token, token)
        else db.prepare('UPDATE moves SET done=1 WHERE token=?').run(token)
        bump()
      })
    } catch (e) {
      rollBack(entry)
      db.prepare('DELETE FROM moves WHERE token=?').run(token)
      throw e
    }
    changed()
    return {
      id: row.id,
      undo: undo ? null : token,
      source: key(row.mount + '\0' + dirname(row.path)),
      completed: !scope && !undo ? rules.completion(row) : undefined,
    }
  }
  function batchMove(data, scope, actor) {
    check(Array.isArray(data.items) && data.items.length > 0 && data.items.length <= 200, 400)
    check(typeof data.album === 'string' && data.album.length > 0, 400)
    const moved = []
    const skipped = []
    const tokens = []
    let completed
    for (const entry of data.items) {
      try {
        const res = move(
          {
            action: 'move',
            media: entry?.media,
            version: entry?.version,
            location: entry?.location,
            album: data.album,
          },
          scope,
          actor,
        )
        moved.push(res.id)
        if (res.undo) tokens.push(res.undo)
        if (res.completed) completed = res.completed
      } catch (e) {
        skipped.push({ media: entry?.media, error: e?.message || '无法移动' })
      }
    }
    return { moved, skipped, tokens, completed }
  }
  function promote(data, scope) {
    check(!scope, 403)
    check(typeof data.source === 'string' && data.source.length > 0, 400)
    const name = leaf(data.name)
    check(name.length <= 100, 400)
    const lockAlbum = data.lock === true
    const sample = db
      .prepare(
        `SELECT m.mount, onepic_dir(m.path) AS dir FROM inbox i JOIN media m ON m.id=i.media AND i.root=m.mount
         WHERE m.parent IS NULL AND onepic_source(m.mount,onepic_dir(m.path))=? LIMIT 1`,
      )
      .get(data.source)
    check(sample, 404, '未找到待整理文件夹')
    const root = mounts.get(sample.mount)
    check(root.mode === 'rw' && root.allowWrite, 403, '需要可写的图库文件夹')
    const oldDir = sample.dir
    const oldRel = relative(root.path, oldDir).split(sep).join('/')
    check(oldRel && oldDir !== root.path, 400, '不能直接转换挂载根目录')
    check(realpathSync(oldDir) === oldDir && writable(oldDir), 403, '目录不可写，请检查权限')
    check(!byPath.get(root.id, oldRel), 409, '此目录已关联为相册或图库')
    check(
      !places.all().some((l) => l.mount === root.id && within(oldDir, locationPath(root, l))),
      409,
      '目录内包含已管理的子相册或图库，请逐项整理',
    )
    check(
      !db.prepare("SELECT 1 FROM locations WHERE base IS NOT NULL AND owner='' AND name=?").get(name),
      409,
      '已有同名相册',
    )
    const id = randomBytes(16).toString('hex')
    const mode = lockAlbum ? 'ro' : 'rw'
    const canLift =
      data.peer !== false &&
      dirname(oldDir) !== root.path &&
      root.selection.some((c) => c.relative === '') &&
      realpathSync(root.path) === root.path &&
      writable(root.path) &&
      writable(dirname(oldDir)) &&
      !maybe(join(root.path, name)) &&
      !rules.current(root, join(root.path, name)) &&
      !byPath.get(root.id, name)
    const targetRel = canLift ? name : oldRel
    const targetDir = canLift ? join(root.path, name) : oldDir
    if (canLift) {
      // Ensure no nested managed subfolders would be moved unexpectedly
      const hasSubdir = db
        .prepare('SELECT 1 FROM media WHERE mount=? AND instr(path,?)=1 AND instr(substr(path,length(?)+1),?)>0 LIMIT 1')
        .get(root.id, oldDir + sep, oldDir + sep, sep)
      check(!hasSubdir, 409, '该目录包含子文件夹，请先单独整理子文件夹')
      renameSync(oldDir, targetDir)
    }
    try {
      const d = directory(root, targetRel)
      transaction(db, () => {
        if (canLift) {
          const oldPrefix = oldDir + sep
          const rows = db
            .prepare('SELECT id, path, version FROM media WHERE mount=? AND instr(path,?)=1')
            .all(root.id, oldPrefix)
          for (const r of rows) {
            const nextPath = targetDir + sep + r.path.slice(oldPrefix.length)
            const s = stat(nextPath)
            db.prepare('INSERT OR IGNORE INTO reserved_ids VALUES(?)').run(r.id)
            note.run(r.id, root.id, nextPath, version(s), r.version)
            db.prepare('UPDATE media SET path=? WHERE id=?').run(nextPath, r.id)
          }
        }
        db.prepare('INSERT INTO collections VALUES(?,?)').run(id, 'album:' + id)
        const managed = rules.promoted(root, oldRel, d, id, name, mode)
        db.prepare('INSERT INTO locations VALUES(?,?,?,?,?,?,?,?)').run(
          id,
          root.id,
          targetRel,
          d.token,
          managed ? 'directory' : root.id,
          name,
          '',
          mode,
        )
        indexAlbum({ id, mount: root.id }, targetDir)
        bump()
      })
    } catch (e) {
      if (canLift && maybe(targetDir) && !maybe(oldDir)) {
        try {
          renameSync(targetDir, oldDir)
        } catch {}
      }
      throw e
    }
    changed()
    return { id, name, mode, lifted: canLift, relative: targetRel }
  }
  function ensureInbox(data, scope) {
    if (scope) {
      for (const l of places.all()) {
        if (l.base || l.owner !== scope.user) continue
        try {
          if (resolve(l, scope).ok) return { id: l.id, name: l.name, created: false }
        } catch {}
      }
      check(false, 403, '请联系管理员为您分配个人待整理空间')
    }
    const adminSpaces = []
    for (const l of places.all()) {
      if (l.base || l.owner) continue
      try {
        if (resolve(l, null).ok) adminSpaces.push(l)
      } catch {}
    }
    const preferred = adminSpaces.find((l) => l.name === '_待整理') ?? adminSpaces[0]
    if (preferred) return { id: preferred.id, name: preferred.name, created: false }

    let from
    if (data.base) {
      from = base(data.base, null, true)
    } else {
      for (const r of mounts.roots) {
        if (r.mode !== 'rw' || !r.allowWrite) continue
        for (const c of r.selection) {
          try {
            const p = target(mounts.get(r.id), c)
            if (writable(p)) {
              from = { root: mounts.get(r.id), path: p, relative: c.relative, owner: '' }
              break
            }
          } catch {}
        }
        if (from) break
      }
    }
    check(from, 403, '当前没有可写的图库目录，请先挂载一个可写目录')
    const name = '_待整理'
    const rel = from.relative ? from.relative + '/' + name : name
    const path = join(from.path, name)
    check(
      !places.all().some((l) => l.mount === from.root.id && within(path, locationPath(from.root, l))),
      409,
      '「_待整理」目录已被占用为相册',
    )
    const exists = maybe(path)
    let createdDir = false
    if (exists) {
      check(
        exists.isDirectory() && realpathSync(path) === path && writable(path),
        409,
        '磁盘上的「_待整理」不可写或不是目录',
      )
    } else {
      guarded(from.path, (p) => mkdirSync(join(p, name), { mode: 0o700 }))
      createdDir = true
    }
    try {
      const id = randomBytes(16).toString('hex')
      const d = directory(from.root, rel)
      transaction(db, () => {
        db.prepare('DELETE FROM directory_rules WHERE mount=? AND relative=?').run(from.root.id, rel)
        db.prepare('INSERT INTO locations VALUES(?,?,?,?,?,?,?,?)').run(
          id,
          from.root.id,
          rel,
          d.token,
          null,
          name,
          '',
          'rw',
        )
        bump()
      })
      changed()
      return { id, name, created: true }
    } catch (e) {
      if (createdDir) {
        try {
          rmdirSync(path)
        } catch {}
      }
      throw e
    }
  }
  function destination(data, scope, createSubfolder = false) {
    const space = loc.get(data.space)
    check(space && !space.base, 400, '请选择自建图库')
    const chosen = data.album ? loc.get(data.album) : space
    check(chosen && (!data.album || chosen.base === space.id), 403, '相册不属于此图库')
    const baseRes = resolve(chosen, scope, true)
    if (!data.album && data.subfolder) {
      const sub = leaf(data.subfolder)
      const subPath = join(baseRes.path, sub)
      const existing = maybe(subPath)
      if (!existing) {
        if (!createSubfolder) return baseRes
        guarded(baseRes.path, (p) => mkdirSync(join(p, sub), { mode: 0o700 }))
      } else {
        check(existing.isDirectory(), 409, '目标位置已有同名文件')
      }
      check(realpathSync(subPath) === subPath, 403)
      check(writable(subPath), 403, '目录不可写，请检查权限')
      return { root: baseRes.root, path: subPath }
    }
    return baseRes
  }
  function imported(row, album) {
    if (album) add.run(album, row.id, row.mount)
    else enqueue.run(row.id, row.mount, start.get().n)
    bump()
  }
  function apply(data, scope, actor) {
    check(data && typeof data.action === 'string', 400)
    switch (data.action) {
      case 'space':
      case 'album':
      case 'bind':
        return create(data, scope)
      case 'mode':
        return setMode(data, scope)
      case 'queue':
        return queue(data, scope)
      case 'skip':
        return skip(data.media, scope)
      case 'move':
      case 'undo':
        return move(data, scope, actor)
      case 'batchMove':
        return batchMove(data, scope, actor)
      case 'promote':
        return promote(data, scope)
      case 'ensureInbox':
        return ensureInbox(data, scope)
      default:
        check(false, 400)
    }
  }
  return {
    identity,
    logical,
    details,
    notify,
    list,
    apply,
    reconcile,
    recover,
    checkSource,
    pending,
    imported,
    destination,
    bound: (id) => !!loc.get(id),
    changed,
  }
}
