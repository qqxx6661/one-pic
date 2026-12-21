// A transfer lives inside a verified, writable managed space. Only committed
// originals are picked up by the regular scanner, once per client batch.
import { randomUUID, createHash } from 'node:crypto'
import { join, extname } from 'node:path'
import {
  constants,
  openSync,
  closeSync,
  writeSync,
  fstatSync,
  lstatSync,
  statfsSync,
  linkSync,
  unlinkSync,
  fsyncSync,
  createReadStream,
} from 'node:fs'
import { check, leaf, guarded } from './filing.mjs'
import { version } from './mounts.mjs'
const fingerprint = (s) => s.dev + ':' + s.ino
const stat = (p) => lstatSync(p, { bigint: true })
function signature(type, buf) {
  const ascii = buf.toString('latin1')
  if (type === 'image/jpeg') return buf[0] === 255 && buf[1] === 216 && buf[2] === 255
  if (type === 'image/png') return buf.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
  if (type === 'image/webp') return ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WEBP'
  if (type === 'image/gif') return /^GIF8[79]a/.test(ascii)
  if (type === 'video/webm') return buf.subarray(0, 4).toString('hex') === '1a45dfa3'
  return /^(ftyp|moov|wide|mdat)/.test(ascii.slice(4))
}
export function uploads(db, filing, types, space) {
  db.exec(`CREATE TABLE IF NOT EXISTS transfers(
 id TEXT PRIMARY KEY,actor TEXT,space TEXT,album TEXT,name TEXT,bytes INTEGER,client TEXT,stamp TEXT,updated INTEGER);
 CREATE TABLE IF NOT EXISTS incoming(path TEXT PRIMARY KEY,mount TEXT,album TEXT,stamp TEXT,digest TEXT,space TEXT);
 CREATE TABLE IF NOT EXISTS received(space TEXT,digest TEXT,id TEXT,version TEXT,PRIMARY KEY(space,digest));`)
  const forget = db.prepare('DELETE FROM transfers WHERE id=?')
  const index = db.prepare('SELECT * FROM transfers WHERE actor=? AND id=?')
  const temp = (row) => '.onepic-' + row.id + '.part'
  function verify(row, dir) {
    const path = join(dir, temp(row)),
      s = stat(path)
    check(s.isFile() && s.nlink === 1n && fingerprint(s) === row.stamp)
    return path
  }
  function discard(row, scope) {
    const dst = filing.destination(row, scope)
    guarded(dst.path, (dir) => unlinkSync(verify(row, dir)))
    forget.run(row.id)
  }
  function enough(path, size) {
    const fs = statfsSync(path)
    check(!space.diskLow() && fs.bavail * fs.bsize > size + 128 * 1024 ** 2, 507, '可用空间不足，已停止上传')
  }
  function start(data, scope, actor) {
    const dst = filing.destination(data, scope)
    const name = leaf(data.name)
    check(types.has(extname(name).toLowerCase()), 400, '暂不支持这种文件格式')
    check(
      Number.isSafeInteger(data.bytes) &&
        data.bytes > 0 &&
        data.bytes <= 32 * 1024 ** 3 &&
        typeof data.client === 'string' &&
        data.client.length <= 160,
      400,
    )
    for (const row of db
      .prepare('SELECT * FROM transfers WHERE updated<? LIMIT 32')
      .all(Date.now() - 86400000)) {
      try {
        discard(row)
      } catch {
        /* never clean up an unavailable or replaced file */
      }
    }
    const args = [actor, data.space, data.album || null, name, data.bytes, data.client]
    const old = db
      .prepare(
        'SELECT * FROM transfers WHERE actor=? AND space=? AND album IS ? AND name=? AND bytes=? AND client=?',
      )
      .get(...args)
    if (old) return guarded(dst.path, (dir) => ({ id: old.id, offset: Number(stat(verify(old, dir)).size) }))
    check(
      db.prepare('SELECT count(*) n FROM transfers WHERE actor=?').get(actor).n < 32,
      429,
      '未完成上传过多，请先完成或取消',
    )
    enough(dst.path, data.bytes)
    const id = randomUUID()
    guarded(dst.path, (dir) => {
      const fd = openSync(join(dir, temp({ id })), 'wx', 0o600)
      try {
        db.prepare('INSERT INTO transfers VALUES(?,?,?,?,?,?,?,?,?)').run(
          id,
          ...args,
          fingerprint(fstatSync(fd, { bigint: true })),
          Date.now(),
        )
      } finally {
        closeSync(fd)
      }
    })
    return { id, offset: 0 }
  }
  async function apply(data, scope, actor, valid) {
    check(valid(), 401)
    if (data.action === 'start') return start(data, scope, actor)
    const row = index.get(actor, data.id)
    check(row, 404)
    if (data.action === 'cancel') {
      discard(row, scope)
      return { cancelled: true }
    }
    const dst = filing.destination(row, scope)
    if (data.action === 'chunk') {
      const { chunk, offset } = data
      check(
        Buffer.isBuffer(chunk) &&
          chunk.length &&
          chunk.length <= 2097152 &&
          offset + chunk.length <= row.bytes,
        400,
      )
      enough(dst.path, chunk.length)
      return guarded(dst.path, (dir) => {
        const fd = openSync(
          verify(row, dir),
          constants.O_WRONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
        )
        try {
          const s = fstatSync(fd, { bigint: true })
          check(
            s.isFile() && s.nlink === 1n && fingerprint(s) === row.stamp && Number(s.size) === offset,
            409,
            '进度已变化，请重新选择原文件续传',
          )
          const n = writeSync(fd, chunk, 0, chunk.length, offset)
          if (offset + n === row.bytes) fsyncSync(fd)
          db.prepare('UPDATE transfers SET updated=? WHERE id=?').run(Date.now(), row.id)
          return { offset: offset + n }
        } finally {
          closeSync(fd)
        }
      })
    }
    check(data.action === 'finish', 400)
    const fd = guarded(dst.path, (dir) =>
      openSync(verify(row, dir), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK),
    )
    const s = fstatSync(fd, { bigint: true })
    const hash = createHash('sha256')
    let header
    const stream = createReadStream(null, { fd, autoClose: true })
    try {
      check(s.isFile() && fingerprint(s) === row.stamp && Number(s.size) === row.bytes)
      for await (const buf of stream) {
        header ??= buf.subarray(0, 16)
        hash.update(buf)
      }
    } finally {
      stream.destroy()
    }
    if (!header || !signature(types.get(extname(row.name).toLowerCase()), header)) {
      discard(row, scope)
      check(false, 400, '文件与扩展名不符')
    }
    check(valid(), 401)
    const digest = hash.digest('hex')
    check(filing.destination(row, scope).path === dst.path)
    const prior = db
      .prepare(
        `SELECT m.path,m.id,m.version FROM received r JOIN media m ON m.id=r.id AND m.version=r.version WHERE r.space=? AND r.digest=?`,
      )
      .get(row.space, digest)
    const other = db
      .prepare('SELECT path,stamp FROM incoming WHERE space=? AND digest=?')
      .get(row.space, digest)
    let duplicate = false
    try {
      duplicate = Boolean(
        (prior &&
          (!scope || scope.allows(prior.id)) &&
          filing.logical(prior.id, version(stat(prior.path))) === prior.version) ||
          (other && version(stat(other.path)) === other.stamp),
      )
    } catch {}
    if (duplicate) {
      discard(row, scope)
      return { duplicate: true }
    }
    return guarded(dst.path, (dir) => {
      const src = verify(row, dir),
        dest = join(dir, row.name)
      check(version(stat(src)) === version(s))
      try {
        linkSync(src, dest)
      } catch (e) {
        if (e.code === 'EEXIST') {
          unlinkSync(src)
          forget.run(row.id)
          check(false, 409, '目标已有同名文件，请改名后上传')
        }
        throw e
      }
      check(fingerprint(stat(dest)) === row.stamp)
      unlinkSync(src)
      db.prepare('INSERT OR REPLACE INTO incoming VALUES(?,?,?,?,?,?)').run(
        join(dst.path, row.name),
        dst.root.id,
        row.album,
        version(stat(dest)),
        digest,
        row.space,
      )
      forget.run(row.id)
      return { saved: true }
    })
  }
  function reconcile() {
    for (const r of db
      .prepare(
        'SELECT i.*,m.id,m.version,m.parent FROM incoming i JOIN media m ON m.mount=i.mount AND m.path=i.path',
      )
      .all()) {
      if (r.stamp === r.version) {
        db.prepare('INSERT OR REPLACE INTO received VALUES(?,?,?,?)').run(r.space, r.digest, r.id, r.version)
        if (!r.parent) filing.imported(r, r.album)
      }
      db.prepare('DELETE FROM incoming WHERE path=?').run(r.path)
    }
  }
  return { apply, reconcile }
}
