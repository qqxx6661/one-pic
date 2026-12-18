import { setTimeout as sleep } from 'node:timers/promises'
import { DatabaseSync } from 'node:sqlite'
import { key, mountStore, version, inside, prepareState } from './mounts.mjs'
import { constants } from 'node:fs'
import { open, opendir, realpath } from 'node:fs/promises'
import { dirname, extname, join, relative } from 'node:path'
import { taskRegistry } from './tasks.mjs'
import { mediaPages } from './pages.mjs'
import { createPreviews } from './previews.mjs'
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

export async function library(directory, database, recognizer, scanDelayMs = 0, previewOptions) {
  if (!Number.isInteger(scanDelayMs) || scanDelayMs < 0 || scanDelayMs > 5000)
    throw Error('Expected ONEPIC_SCAN_DELAY_MS between 0 and 5000')
  const configs = typeof directory === 'string' ? [{ path: directory, legacy: true }] : directory
  prepareState(configs, database)
  const cache = database === ':memory:' ? database : join(dirname(database), 'previews.sqlite')
  if (previewOptions) prepareState(configs, cache)
  const db = new DatabaseSync(database)
  db.exec(`PRAGMA journal_mode=WAL;
    PRAGMA cache_size=-4096;
    PRAGMA temp_store=FILE;
    PRAGMA temp.cache_size=-2048;
    CREATE TABLE IF NOT EXISTS media(
      id TEXT PRIMARY KEY, path TEXT NOT NULL, name TEXT NOT NULL, type TEXT NOT NULL,
      bytes INTEGER NOT NULL, modified REAL NOT NULL, date TEXT NOT NULL
    )`)
  const fields = db.prepare('PRAGMA table_info(media)').all()
  for (const name of ['mount', 'version'])
    if (!fields.some((field) => field.name === name))
      db.exec('ALTER TABLE media ADD COLUMN ' + name + ' TEXT')
  let mounts, previews
  try {
    mounts = mountStore(db, configs, database)
    if (previewOptions) previews = createPreviews(db, cache, openMedia, previewOptions)
  } catch (error) {
    db.close()
    throw error
  }
  // Stage the walk separately. A failed scan must not replace a good catalog,
  // and asynchronous filesystem calls must not hold a transaction over OCR writes.
  db.exec(`CREATE INDEX IF NOT EXISTS media_order ON media(-modified,name,id);
    CREATE TEMP TABLE staging AS SELECT * FROM media WHERE 0;
    CREATE UNIQUE INDEX temp.staging_ids ON staging(id)`)
  const put = db.prepare('INSERT INTO staging VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
  const get = db.prepare('SELECT * FROM media WHERE id=?')
  const pages = mediaPages(db, present)
  const order = ' ORDER BY -modified,name,id LIMIT 128'
  const first = db.prepare('SELECT * FROM media' + order)
  const next = db.prepare('SELECT * FROM media WHERE -modified>=? AND (-modified,name,id) > (?,?,?)' + order)
  let ready = false
  let revision = 0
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
    let walked = 0
    function flush() {
      db.exec('BEGIN')
      try {
        for (const row of entries) put.run(...row)
        db.exec('COMMIT')
        entries.length = 0
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    }
    async function visit(root, folder) {
      if ((await realpath(folder)) !== folder) throw Error('Directory changed')
      for await (const dirent of await opendir(folder)) {
        if (scanDelayMs && ++walked % 64 === 0) await sleep(scanDelayMs)
        if (dirent.isSymbolicLink() || dirent.name.startsWith('.')) continue
        // QTS can expose recycle bins and snapshots inside a shared folder.
        if (dirent.isDirectory() && ['@Recycle', '@Recently-Snapshot'].includes(dirent.name)) continue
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
        if (entries.length >= 128) flush()
      }
    }
    db.exec('DELETE FROM staging')
    for (const root of mounts.roots) {
      if (!root.mode) continue
      mounts.verify(root)
      await visit(root, root.path)
    }
    if (entries.length) flush()
    for (const root of mounts.roots) if (root.mode) mounts.verify(root)
    mounts.reconcile()
    db.exec('BEGIN IMMEDIATE')
    try {
      db.exec(`
        DELETE FROM ocr_jobs WHERE id IN (
          SELECT m.id FROM media m JOIN staging s ON m.id=s.id WHERE m.version IS NOT s.version
        );
        DELETE FROM media WHERE id NOT IN (SELECT id FROM staging);
        INSERT OR REPLACE INTO media SELECT s.* FROM staging s LEFT JOIN media m ON m.id=s.id
          WHERE m.id IS NULL OR m.version IS NOT s.version OR m.mount IS NOT s.mount OR m.date IS NOT s.date;
        DELETE FROM staging;
        COMMIT`)
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
    revision++
    previews?.reconcile()
    ocr.reconcile()
    ready = true
  }

  function present({ id, name, type, date, bytes, path, mount, version }) {
    const root = mounts.roots.find((r) => r.id === mount)
    const url = '/api/file/' + id
    const video = type.startsWith('video/')
    return {
      id,
      title: name,
      origin: 'disk',
      date,
      bytes,
      video,
      url,
      poster: previews ? '/api/v1/previews/' + id + '/' + version + '.jpg' : video ? undefined : url,
      folder: root.name,
      relativeName: relative(root.path, path),
      version,
      writable: root.mode === 'rw',
    }
  }
  // Use a stable cursor and release each SQLite statement before yielding to a
  // slow reader. Never silently combine two revisions in a single response.
  function* batches() {
    const snapshot = revision
    let cursor
    for (;;) {
      if (snapshot !== revision) throw Error('Catalog changed during transfer')
      const page = cursor ? next.all(...cursor) : first.all()
      if (!page.length) return
      const last = page.at(-1)
      cursor = [-last.modified, -last.modified, last.name, last.id]
      yield page.map(present)
    }
  }
  function* json() {
    let prefix = '['
    for (const page of batches()) {
      yield prefix + page.map((row) => JSON.stringify(row)).join(',')
      prefix = ','
    }
    yield prefix === '[' ? '[]' : ']'
  }
  const list = () => Array.from(batches()).flat()
  async function openMedia(id, expectedVersion) {
    const row = get.get(id)
    if (!row || (expectedVersion && row.version !== expectedVersion)) return null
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
  let preparing
  function prepare(cached = false) {
    if (cached && ready)
      return exclusive(async () => {
        if (!ready) return scan()
        for (const root of mounts.roots) if (root.mode) mounts.verify(root)
      })
    if (!preparing) {
      preparing = exclusive(scan).finally(() => {
        preparing = undefined
      })
    }
    return preparing
  }
  return {
    ocr,
    previews,
    open: openMedia,
    prepare,
    page: (data) => pages.page(data, revision),
    totalVideos: pages.totalVideos,
    describe(id) {
      const row = get.get(id)
      if (!ready || !row) return null
      const root = mounts.get(row.mount)
      return root.mode ? present(row) : null
    },
    json,
    scan: () =>
      exclusive(async () => {
        await scan()
        return list()
      }),
    folders: mounts.status,
    mount: (id, data, includeList = true) =>
      exclusive(async () => {
        const undo = mounts.setMode(id, data)
        ready = false
        revision++
        try {
          await scan()
          if (includeList) return list()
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
        revision++
        if (action === 'restore') ready = false
        if (trashing) {
          db.prepare('DELETE FROM media WHERE id=?').run(id)
          previews?.remove(id)
          ocr.reconcile()
        }
      }),
    close() {
      closed = true
      previews?.close()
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
