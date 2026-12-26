import { createHash, randomUUID } from 'node:crypto'
import {
  accessSync,
  closeSync,
  constants,
  fstatSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  realpathSync,
  renameSync,
  rmdirSync,
  unlinkSync,
} from 'node:fs'
import { basename, dirname, join, isAbsolute, relative, resolve, sep } from 'node:path'

import { browseDirectories, matchesScope, scopeRevision, target, validateSelection } from './directories.mjs'

export const key = (value) => createHash('sha256').update(value).digest('hex')
const identity = (s) => s.dev + ':' + s.ino
// Link count and change time change during a move. Keep the stable part for crash recovery.
const fingerprint = (s) => identity(s) + ':' + s.size + ':' + s.mtimeNs
export const version = (s) => key(fingerprint(s) + ':' + s.ctimeNs)
export const inside = (root, path) =>
  !isAbsolute(relative(root, path)) && relative(root, path).split(sep)[0] !== '..'
const stat = (path) => lstatSync(path, { bigint: true })
function check(value, status = 409) {
  if (!value) throw Object.assign(Error('Folder operation refused'), { status })
}
function optionalStat(path) {
  try {
    return stat(path)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}
export function pin(path) {
  check(realpathSync(path) === path)
  const fd = openSync(path, constants.O_DIRECTORY | constants.O_NOFOLLOW | constants.O_RDONLY)
  const base = '/proc/self/fd/' + fd
  try {
    check(realpathSync(base) === path)
    return { base, stat: fstatSync(fd, { bigint: true }), close: () => closeSync(fd) }
  } catch (error) {
    closeSync(fd)
    throw error
  }
}

// Validate the state path before even creating a directory or WAL in a media tree.
export function prepareState(configs, database, desktop = false) {
  if (!Array.isArray(configs) || (!configs.length && !desktop))
    throw Error('Expected a nonempty directory list')
  if (database === ':memory:') return
  const file = resolve(database)
  let ancestor = dirname(file)
  while (!optionalStat(ancestor)) ancestor = dirname(ancestor)
  const target = join(realpathSync(ancestor), relative(ancestor, file))
  if (configs.some((c) => inside(realpathSync(c.path), target)))
    throw Error('Keep data outside media directories')
  for (const path of [file, file + '-wal', file + '-shm', file + '-journal']) {
    const s = optionalStat(path)
    if (s && (!s.isFile() || s.nlink !== 1n)) throw Error('Expected private state files')
  }
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
}

// Restoration relies on exclusive hard links. Reject unsupported filesystems
// while the original is still untouched.
function checkRestore(base) {
  const probe = join(base, 'check')
  const alias = join(base, 'alias')
  closeSync(openSync(probe, 'wx', 0o600))
  try {
    linkSync(probe, alias)
    unlinkSync(alias)
  } finally {
    unlinkSync(probe)
  }
}

function writable(path) {
  try {
    accessSync(path, constants.W_OK | constants.X_OK)
    return true
  } catch {
    return false
  }
}

export function mountStore(db, configs, database, desktop) {
  if (!Array.isArray(configs) || (!configs.length && !desktop))
    throw Error('Expected a nonempty directory list')
  db.exec(`CREATE TABLE IF NOT EXISTS mounts(id TEXT PRIMARY KEY, mode TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS mount_guards(id TEXT PRIMARY KEY, shared INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS folder_choices(id TEXT PRIMARY KEY, selection TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS trash(id TEXT PRIMARY KEY, mount TEXT NOT NULL, path TEXT NOT NULL,
      stamp TEXT NOT NULL, created INTEGER NOT NULL)`)
  const mode = db.prepare('SELECT mode FROM mounts WHERE id=?')
  const guard = db.prepare('SELECT shared FROM mount_guards WHERE id=?')
  const saveGuard = db.prepare('INSERT OR REPLACE INTO mount_guards VALUES (?,?)')
  const save = db.prepare('INSERT OR REPLACE INTO mounts VALUES (?,?)')
  const forget = db.prepare('DELETE FROM trash WHERE id=?')
  const choices = db.prepare('SELECT selection FROM folder_choices WHERE id=?')
  const saveChoices = db.prepare('INSERT OR REPLACE INTO folder_choices VALUES (?,?)')
  const roots = []
  function register(config, adding = false) {
    const path = realpathSync(config.path)
    const s = stat(path)
    let name = config.name ?? basename(path)
    if (desktop) {
      check(!inside(dirname(resolve(database)), path))
      const label = name.slice(0, 70)
      name = label
      for (let i = 2; roots.some((r) => r.name === name); i++) name = label + ' (' + i + ')'
    }
    if (
      !s.isDirectory() ||
      path === sep ||
      typeof name !== 'string' ||
      !name.trim() ||
      !nameValid(name) ||
      inside(path, resolve(database)) ||
      roots.some(
        (r) => r.name === name || inside(path, r.path) || inside(r.path, path) || identity(s) === r.identity,
      )
    )
      throw Error('Invalid, duplicate or overlapping media directory')
    const id = key(path + '\0' + identity(s))
    const capable = config.allowWrite === true && (process.platform === 'linux' || !!desktop?.modify)
    const allowWrite = capable && writable(path)
    const stored = adding ? undefined : choices.get(id)
    const initialMode =
      desktop && !stored
        ? adding && allowWrite && config.preferWrite
          ? 'rw'
          : 'ro'
        : config.legacy
          ? 'ro'
          : null
    let current = (adding ? null : mode.get(id)?.mode) ?? initialMode
    if (current === 'rw' && !allowWrite) {
      current = 'ro'
      save.run(id, current)
    }
    const selection = stored ? JSON.parse(stored.selection) : current ? [{ relative: '', token: id }] : []
    const storedGuard = adding ? undefined : guard.get(id)
    const shared = storedGuard ? Boolean(storedGuard.shared) : Boolean(config.shared)
    const root = {
      nativeId: desktop && config.nativeId,
      capable,
      path,
      id,
      name,
      identity: identity(s),
      allowWrite,
      shared,
      mode: selection.length ? current : null,
      selection,
    }
    roots.push(root)
    return root
  }
  for (const config of configs) {
    const root = register(config)
    if (desktop && !choices.get(root.id)) persist(root)
  }
  // An offline Mac volume can return later. Keep its previous selection, including read-only mode.
  if (!desktop) {
    // Never silently reactivate a previously removed writable configuration.
    for (const row of db.prepare('SELECT id FROM mounts').all())
      if (!roots.some((r) => r.id === row.id)) db.prepare('DELETE FROM mounts WHERE id=?').run(row.id)

    for (const row of db.prepare('SELECT id FROM folder_choices').all())
      if (!roots.some((r) => r.id === row.id)) db.prepare('DELETE FROM folder_choices WHERE id=?').run(row.id)
  }
  function verify(root) {
    check(root && realpathSync(root.path) === root.path && identity(stat(root.path)) === root.identity)
    root.allowWrite = root.capable && writable(root.path)
    if (root.mode === 'rw' && !root.allowWrite) {
      root.mode = 'ro'
      persist(root)
    }
  }
  function get(id) {
    const root = roots.find((r) => r.id === id)
    check(root, 404)
    verify(root)
    return root
  }
  function status(containerPaths = false) {
    for (const root of roots) {
      try {
        verify(root)
      } catch {
        root.allowWrite = false
      }
    }
    const folders = roots.map((root) => ({
      id: root.id,
      name: root.name,
      ...(containerPaths ? { containerPath: root.path } : {}),
      mode: root.mode,
      allowWrite: root.allowWrite,
      shared: root.shared,
      revision: scopeRevision(root),
      selection: root.selection.map((choice) => {
        try {
          verify(root)
          target(root, choice)
          return choice
        } catch {
          return { ...choice, unavailable: true }
        }
      }),
    }))
    const trash = []
    for (const row of db.prepare('SELECT * FROM trash ORDER BY created DESC').all()) {
      const root = roots.find((r) => r.id === row.mount)
      if (!matchesScope(root, row.path)) continue
      trash.push({ id: row.id, mount: root.id, title: relative(root.path, row.path), created: row.created })
    }
    return { folders, trash }
  }
  // Stage changes in memory, then commit with the matching media index.
  function persist(root) {
    if (root.mode) save.run(root.id, root.mode)
    else db.prepare('DELETE FROM mounts WHERE id=?').run(root.id)
    saveGuard.run(root.id, root.shared ? 1 : 0)
    saveChoices.run(root.id, JSON.stringify(root.selection))
  }
  function setMode(id, data) {
    const root = get(id)
    const scoped = data?.selection !== undefined
    check(data && (['ro', 'rw'].includes(data.mode) || (scoped && data.mode === null)), 400)
    check(data.shared === undefined || typeof data.shared === 'boolean', 400)
    check(data.previous === root.mode)
    if (!scoped && data.revision !== undefined) check(data.revision === scopeRevision(root))
    const selection = scoped
      ? validateSelection(root, data)
      : root.selection.length
        ? root.selection
        : [{ relative: '', token: id }]
    if (data.mode === 'rw') {
      check(root.allowWrite && data.confirmWrite === true, 403)
      for (const choice of selection) accessSync(target(root, choice), constants.W_OK | constants.X_OK)
    }
    const previous = { mode: root.mode, selection: root.selection, shared: root.shared }
    root.mode = data.mode
    root.selection = selection
    if (data.shared !== undefined) root.shared = data.shared
    return () => {
      Object.assign(root, previous)
      // Never reopen write access after a failed downgrade.
      if (previous.mode === 'rw' && data.mode !== 'rw') {
        root.mode = 'ro'
        persist(root)
      }
    }
  }

  // Pin the real parent on Linux, including when an ancestor gets renamed.
  // All write targets come from scanned rows, never from a client-supplied path.
  function modify(row, action, data) {
    check(row, 404)
    const root = get(row.mount)
    check(root.allowWrite && root.mode === 'rw' && matchesScope(root, row.path), 403)
    if (action === 'trash') check(!root.shared, 403)
    check(
      ['trash', 'restore', 'purge'].includes(action) &&
        data?.confirm === action &&
        inside(root.path, row.path),
      400,
    )
    check(
      !relative(root.path, row.path)
        .split(sep)
        .some((part) => part.startsWith('.')),
    )
    const id = action === 'trash' ? randomUUID() : row.id
    if (desktop?.modify) {
      const parent = dirname(row.path)
      check(realpathSync(parent) === parent)
      if (action === 'trash') {
        const s = stat(row.path)
        check(s.isFile() && s.nlink === 1n && data.version === row.version && version(s) === row.version)
        const stamp = fingerprint(s)
        db.prepare('INSERT INTO trash VALUES (?,?,?,?,?)').run(id, root.id, row.path, stamp, Date.now())
        try {
          desktop.modify(action, parent, basename(row.path), id, stamp)
        } catch (error) {
          forget.run(id)
          throw error
        }
      } else {
        desktop.modify(action, parent, basename(row.path), id, row.stamp)
        forget.run(id)
      }
      return
    }
    const parent = pin(dirname(row.path))
    const binName = '.onepic-trash-' + id
    const dir = join(parent.base, binName)
    const source = join(parent.base, basename(row.path))
    let bin
    try {
      if (action === 'trash') {
        const s = stat(source)
        check(s.isFile() && s.nlink === 1n && data.version === row.version && version(s) === row.version)
        // A fresh private directory gives this rename a unique destination.
        mkdirSync(dir, { mode: 0o700 })
        try {
          bin = pin(join(dirname(row.path), binName))
          check(identity(bin.stat) === identity(stat(dir)))
          checkRestore(bin.base)
          db.prepare('INSERT INTO trash VALUES (?,?,?,?,?)').run(
            id,
            root.id,
            row.path,
            fingerprint(s),
            Date.now(),
          )
          check(version(stat(source)) === row.version)
          renameSync(source, join(bin.base, 'original'))
        } catch (error) {
          forget.run(id)
          try {
            rmdirSync(dir)
          } catch {}
          throw error
        }
        return
      }
      bin = pin(join(dirname(row.path), binName))
      check(identity(bin.stat) === identity(stat(dir)))
      const file = join(bin.base, 'original')
      const s = stat(file)
      check(s.isFile() && fingerprint(s) === row.stamp)
      if (action === 'restore') {
        const existing = optionalStat(source)
        // link() is exclusive. Never overwrite a newer photo, even during a concurrent restore.
        if (existing) check(existing.isFile() && identity(existing) === identity(s))
        else linkSync(file, source)
        check(identity(stat(source)) === identity(s))
      } else check(action === 'purge' && s.nlink === 1n, 409)
      unlinkSync(file)
      forget.run(id)
      try {
        rmdirSync(dir)
      } catch {}
    } finally {
      bin?.close()
      parent.close()
    }
  }

  // An interrupted rename, restore or purge can leave a journal entry with no trash file.
  function reconcile() {
    for (const row of db.prepare('SELECT * FROM trash').all()) {
      const root = roots.find((r) => r.id === row.mount)
      if (!matchesScope(root, row.path)) continue
      const parent = dirname(row.path)
      const dir = join(parent, '.onepic-trash-' + row.id)
      try {
        if (realpathSync(parent) !== parent) continue
        const s = optionalStat(dir)
        if (!s || (s.isDirectory() && !optionalStat(join(dir, 'original')))) forget.run(row.id)
      } catch {
        /* Keep the journal if the parent is temporarily unavailable. */
      }
    }
  }
  return {
    roots,
    register,
    status,
    get,
    verify,
    setMode,
    modify,
    reconcile,
    persist,
    browse: (id, body) => browseDirectories(get(id), body, pin),
  }
}

function nameValid(name) {
  return name.length <= 80 && !/[\\/\x00-\x1f]/.test(name)
}
