import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open, opendir, realpath } from 'node:fs/promises'
import { extname, join, relative, sep } from 'node:path'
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
const key = (path) => createHash('sha256').update(path).digest('hex')
const localDate = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10)

export async function library(directory, database, recognizer) {
  const root = await realpath(directory)
  const db = new DatabaseSync(database)
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS media(
      id TEXT PRIMARY KEY, path TEXT NOT NULL, name TEXT NOT NULL, type TEXT NOT NULL,
      bytes INTEGER NOT NULL, modified REAL NOT NULL, date TEXT NOT NULL
    )`)
  const put = db.prepare('INSERT INTO media VALUES (?, ?, ?, ?, ?, ?, ?)')
  const get = db.prepare('SELECT * FROM media WHERE id=?')
  const all = db.prepare('SELECT id,name,type,bytes,date FROM media ORDER BY modified DESC,name')
  // Resolve each path again when serving a file. Never accept a user-supplied path.
  async function access(path) {
    if ((await realpath(path)) !== path || relative(root, path).split(sep).includes('..'))
      throw Error('Outside library')
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = await handle.stat()
      if (!stat.isFile() || (await realpath(path)) !== path) throw Error('Not a regular media file')
      return { handle, stat }
    } catch (error) {
      await handle.close()
      throw error
    }
  }
  async function scan() {
    const entries = []
    async function visit(folder) {
      for await (const dirent of await opendir(folder)) {
        if (dirent.isSymbolicLink() || dirent.name.startsWith('.')) continue
        const path = join(folder, dirent.name)
        if (dirent.isDirectory()) {
          await visit(path)
          continue
        }
        const type = types.get(extname(path).toLowerCase())
        if (!dirent.isFile() || !type) continue
        const { handle, stat } = await access(path)
        await handle.close()
        entries.push([key(path), path, dirent.name, type, stat.size, stat.mtimeMs, localDate(stat.mtime)])
      }
    }
    await visit(root)
    db.exec('BEGIN IMMEDIATE')
    try {
      db.exec('DELETE FROM media')
      for (const row of entries) put.run(...row)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
    ocr.reconcile()
    return all.all().map(({ id, name, type, date, bytes }) => {
      const url = '/api/file/' + id,
        video = type.startsWith('video/')
      return { id, title: name, origin: 'disk', date, bytes, video, url, poster: video ? undefined : url }
    })
  }
  async function openMedia(id) {
    const row = get.get(id)
    if (!row) return null
    const { handle, stat } = await access(row.path)
    if (row.bytes !== stat.size || row.modified !== stat.mtimeMs) {
      await handle.close()
      return null
    }
    return { handle, size: stat.size, type: row.type }
  }
  const ocr = createTextIndex(db, openMedia, recognizer)
  let scanning
  return {
    ocr,
    open: openMedia,
    scan() {
      return (scanning ??= scan().finally(() => {
        scanning = undefined
      }))
    },
    close() {
      ocr.close()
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
