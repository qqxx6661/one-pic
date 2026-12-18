import { DatabaseSync } from 'node:sqlite'
import { key, mountStore, version, inside, prepareState } from './mounts.mjs'
import { constants } from 'node:fs'
import { open, opendir, realpath } from 'node:fs/promises'
import { extname, join, relative } from 'node:path'
import { taskRegistry } from './tasks.mjs'
import { createTextIndex } from './ocr.mjs'

const types = new Map(
  Object.entries({
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.avif': 'image/avif',
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
    '.mov': 'video/quicktime',
  }),
)
const localDate = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10)

export async function library(directory, database, recognizer) {
  const configs = typeof directory === 'string' ? [{ path: directory, legacy: true }] : directory
  prepareState(configs, database)
  const db = new DatabaseSync(database)
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS media(
      id TEXT PRIMARY KEY, path TEXT NOT NULL, name TEXT NOT NULL, type TEXT NOT NULL,
      bytes INTEGER NOT NULL, modified REAL NOT NULL, date TEXT NOT NULL
    )`)
  let mounts
  try {
    mounts = mountStore(db, configs, database)
  } catch (error) {
    db.close()
    throw error
  }
  const fields = db.prepare('PRAGMA table_info(media)').all()
  for (const name of ['mount', 'version'])
    if (!fields.some((field) => field.name === name))
      db.exec('ALTER TABLE media ADD COLUMN ' + name + ' TEXT')
  const put = db.prepare('INSERT INTO media VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
  const get = db.prepare('SELECT * FROM media WHERE id=?')
  const all = db.prepare('SELECT * FROM media ORDER BY modified DESC,name')
  // Resolve each path again when serving a file. Never accept a user-supplied path.
  async function access(root, path) {
    if ((await realpath(path)) !== path || !inside(root.path, path)) throw Error('Outside library')
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = await handle.stat()
      if (!stat.isFile() || (await realpath(path)) !== path) throw Error('Not a regular media file')
      return { handle, stat, stamp: version(await handle.stat({ bigint: true })) }
    } catch (error) {
      await handle.close()
      throw error
    }
  }
  async function scan() {
    const entries = []
    async function visit(root, folder) {
      if ((await realpath(folder)) !== folder) throw Error('Directory changed')
      for await (const dirent of await opendir(folder)) {
        if (dirent.isSymbolicLink() || dirent.name.startsWith('.')) continue
        const path = join(folder, dirent.name)
        if (dirent.isDirectory()) {
          await visit(root, path)
          continue
        }
        const type = types.get(extname(path).toLowerCase())
        if (!dirent.isFile() || !type) continue
        const { handle, stat, stamp } = await access(root, path)
        await handle.close()
        entries.push([
          key(path),
          path,
          dirent.name,
          type,
          stat.size,
          stat.mtimeMs,
          localDate(stat.mtime),
          root.id,
          stamp,
        ])
      }
    }
    for (const root of mounts.roots) {
      if (!root.mode) continue
      mounts.verify(root)
      await visit(root, root.path)
      mounts.verify(root)
    }
    mounts.reconcile()
    db.exec('BEGIN IMMEDIATE')
    try {
      const previous = db.prepare('SELECT version FROM media WHERE id=?')
      const invalidate = db.prepare('DELETE FROM ocr_jobs WHERE id=?')
      for (const row of entries) {
        const old = previous.get(row[0])?.version
        if (old && old !== row[8]) invalidate.run(row[0])
      }
      db.exec('DELETE FROM media')
      for (const row of entries) put.run(...row)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
    ocr.reconcile()
    return all.all().map(({ id, name, type, date, bytes, path, mount, version }) => {
      const root = mounts.roots.find((r) => r.id === mount)
      const url = '/api/file/' + id,
        video = type.startsWith('video/')
      return {
        id,
        title: name,
        origin: 'disk',
        date,
        bytes,
        video,
        url,
        poster: video ? undefined : url,
        folder: root.name,
        relativeName: relative(root.path, path),
        version,
        writable: root.mode === 'rw',
      }
    })
  }
  async function openMedia(id) {
    const row = get.get(id)
    if (!row) return null
    const root = mounts.get(row.mount)
    if (!root.mode) return null
    const { handle, stat, stamp } = await access(root, row.path)
    if (stamp !== row.version || row.bytes !== stat.size || row.modified !== stat.mtimeMs) {
      await handle.close()
      return null
    }
    return { handle, size: stat.size, type: row.type }
  }
  const registry = taskRegistry(db)
  const ocr = createTextIndex(db, openMedia, recognizer, registry)
  // Serialize scans and filesystem mutations to prevent stale scan commits.
  let tail = Promise.resolve()
  let closed = false
  function exclusive(fn) {
    const result = tail.then(() => {
      if (closed) throw Error('Library closed')
      return fn()
    })
    tail = result.catch(() => {})
    return result
  }
  return {
    ocr,
    open: openMedia,
    scan: () => exclusive(scan),
    folders: mounts.status,
    mount: (id, data) =>
      exclusive(async () => {
        const undo = mounts.setMode(id, data)
        try {
          return await scan()
        } catch (err) {
          // Never reopen a write permission that the user just revoked.
          if (data.mode === 'rw' || data.previous === null) undo()
          throw err
        }
      }),
    modify: (id, action, data) =>
      exclusive(() => {
        if (!['trash', 'restore', 'purge'].includes(action)) throw Error('Unknown action')
        const trashing = action === 'trash'
        const row = trashing ? get.get(id) : db.prepare('SELECT * FROM trash WHERE id=?').get(id)
        mounts.modify(row, action, data)
        if (trashing) {
          db.prepare('DELETE FROM media WHERE id=?').run(id)
          ocr.reconcile()
        }
      }),
    close() {
      closed = true
      ocr.close()
      registry.close()
      db.close()
    },
  }
}

// Single byte ranges including suffix and open-ended ranges, for browser seeking.
export function byteRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header)
  if (!m || (!m[1] && !m[2])) return null
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]))
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1
  return start <= end && start < size ? { start, end } : null
}
