import { spawn } from 'node:child_process'
import { randomUUID, createHash } from 'node:crypto'
import { mediaIndex } from './media-index.mjs'
import { renderFrame, codecFlags } from './preview-worker.mjs'
import { trackWorker } from './resources.mjs'

const plugin = 'onepic.duplicates'
const model = 'sha256-dhash-rgb-v1'
const pixels = 9 * 8 * 3

// Read only the pinned descriptor. Use a low-priority child so hashing does
// not block the HTTP loop and its CPU is attributed to this plugin.
async function helper(command, args, input, signal, max) {
  signal.throwIfAborted()
  const pipe = Buffer.isBuffer(input)
  const mac = process.platform !== 'linux'
  const child = spawn(mac ? command : 'nice', mac ? args : ['-n', '15', command, ...args], {
    stdio: [pipe ? 'pipe' : input, 'pipe', 'ignore'],
    windowsHide: true,
    env:
      process.platform === 'win32'
        ? process.env
        : { PATH: process.env.PATH, OMP_NUM_THREADS: '1', MALLOC_ARENA_MAX: '1' },
  })
  trackWorker(child, 'duplicates')
  const stop = () => child.kill('SIGKILL')
  const timer = setTimeout(stop, 60000)
  signal.addEventListener('abort', stop, { once: true })
  try {
    const chunks = []
    let bytes = 0
    child.stdout.on('data', (chunk) => {
      bytes += chunk.length
      if (bytes > max) stop()
      else chunks.push(chunk)
    })
    const done = new Promise((resolve, reject) => {
      child.once('error', reject)
      child.once('close', (code) => resolve(code === 0))
    })
    if (pipe) {
      child.stdin.on('error', stop)
      child.stdin.end(input)
    }
    if (!(await done) || bytes > max) throw Error(pipe ? 'No preview' : 'Read failed')
    return Buffer.concat(chunks)
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', stop)
  }
}

async function digest(file, signal) {
  if (process.platform !== 'linux') {
    const hash = createHash('sha256')
    const buffer = Buffer.alloc(256 * 1024)
    for (let offset = 0; offset < file.size; ) {
      signal.throwIfAborted()
      const { bytesRead } = await file.handle.read(
        buffer,
        0,
        Math.min(buffer.length, file.size - offset),
        offset,
      )
      if (!bytesRead) throw Error('Read failed')
      hash.update(buffer.subarray(0, bytesRead))
      offset += bytesRead
    }
    return hash.digest('hex')
  }
  const result = await helper('sha256sum', [], file.handle.fd, signal, 128)
  const hash = result.toString('ascii', 0, 64)
  if (!/^[0-9a-f]{64}$/.test(hash)) throw Error('Read failed')
  return hash
}

async function thumbnail(file, signal) {
  const frame = await renderFrame(file, signal, 'duplicates')
  if (!frame) throw Error('No preview')
  if (frame.pixels) return frame.pixels
  // HEIC uses ImageIO or libvips for the primary item.
  return helper(
    'ffmpeg',
    [
      ...codecFlags,
      '-nostdin',
      '-v',
      'error',
      '-threads',
      '1',
      '-filter_threads',
      '1',
      '-protocol_whitelist',
      'pipe',
      '-f',
      process.platform !== 'linux' ? 'jpeg_pipe' : 'mjpeg',
      '-i',
      'pipe:0',
      '-frames:v',
      '1',
      '-vf',
      'scale=9:8:flags=area',
      '-threads',
      '1',
      '-pix_fmt',
      'rgb24',
      '-f',
      'rawvideo',
      'pipe:1',
    ],
    frame.jpeg,
    signal,
    pixels,
  )
}

export function signature(rgb) {
  if (rgb.length !== pixels) throw Error('No preview')
  const bands = [0, 0, 0, 0]
  const light = (i) => Math.round((rgb[i] * 3 + rgb[i + 1] * 6 + rgb[i + 2]) / 10)
  for (let i = 0; i < 64; i++) {
    const offset = 3 * (i + Math.floor(i / 8))
    if (light(offset) > light(offset + 3) + 2) bands[i >> 4] |= 1 << i % 16
  }
  return bands
}

export function meanRgb(rgb) {
  let sum = 0
  for (let i = 0; i < pixels; i++) sum += rgb[i]
  return Math.round(sum / pixels)
}

function scoreMatch(rgb, bands, candidate) {
  let difference = 0
  for (const [i, k] of ['a', 'b', 'c', 'd'].entries()) {
    let bits = bands[i] ^ candidate[k]
    while (bits) {
      if (++difference > 3) return null
      bits &= bits - 1
    }
  }
  let delta = 0,
    contrastA = 0,
    contrastB = 0
  for (let i = 0; i < pixels; i++) {
    delta += Math.abs(rgb[i] - candidate.rgb[i])
    if (i >= 3) {
      contrastA += Math.abs(rgb[i] - rgb[i - 3])
      contrastB += Math.abs(candidate.rgb[i] - candidate.rgb[i - 3])
    }
  }
  if (delta > pixels * 12 || contrastA < pixels * 4 || contrastB < pixels * 4) return null
  return difference * 100000 + delta
}

// Require similar color and structure. Reject near-constant images symmetrically,
// which otherwise share a hash regardless of their content.
export function similar(rgb, bands, candidate) {
  return scoreMatch(rgb, bands, candidate) !== null
}

export function createDuplicates(db, open, registry, mounts, workload) {
  db.exec(`CREATE TABLE IF NOT EXISTS media_digests(
    id TEXT PRIMARY KEY, version TEXT NOT NULL, digest TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS media_digests_digest ON media_digests(digest);
    CREATE TABLE IF NOT EXISTS duplicate_jobs(
    id TEXT PRIMARY KEY, version TEXT NOT NULL, model TEXT NOT NULL, digest TEXT);
    CREATE INDEX IF NOT EXISTS duplicate_contents ON duplicate_jobs(digest);
    CREATE TABLE IF NOT EXISTS fingerprints(
      digest TEXT PRIMARY KEY, cluster TEXT NOT NULL, leader INTEGER NOT NULL,
      a INTEGER NOT NULL,b INTEGER NOT NULL,c INTEGER NOT NULL,d INTEGER NOT NULL,rgb BLOB NOT NULL,
      luma INTEGER);`)
  const fpCols = db.prepare('PRAGMA table_info(fingerprints)').all()
  if (!fpCols.some((c) => c.name === 'luma')) db.exec('ALTER TABLE fingerprints ADD COLUMN luma INTEGER')
  for (const row of db.prepare('SELECT digest,rgb FROM fingerprints WHERE luma IS NULL').all())
    db.prepare('UPDATE fingerprints SET luma=? WHERE digest=?').run(meanRgb(row.rgb), row.digest)
  db.exec(`CREATE INDEX IF NOT EXISTS fingerprint_groups ON fingerprints(cluster);
    CREATE INDEX IF NOT EXISTS fp_a ON fingerprints(a) WHERE leader=1;
    CREATE INDEX IF NOT EXISTS fp_b ON fingerprints(b) WHERE leader=1;
    CREATE INDEX IF NOT EXISTS fp_c ON fingerprints(c) WHERE leader=1;
    CREATE INDEX IF NOT EXISTS fp_d ON fingerprints(d) WHERE leader=1;
    CREATE INDEX IF NOT EXISTS fp_a_luma ON fingerprints(a,luma) WHERE leader=1;
    CREATE INDEX IF NOT EXISTS fp_b_luma ON fingerprints(b,luma) WHERE leader=1;
    CREATE INDEX IF NOT EXISTS fp_c_luma ON fingerprints(c,luma) WHERE leader=1;
    CREATE INDEX IF NOT EXISTS fp_d_luma ON fingerprints(d,luma) WHERE leader=1;
    CREATE TRIGGER IF NOT EXISTS drop_duplicate_task AFTER DELETE ON duplicate_jobs BEGIN
      DELETE FROM tasks WHERE plugin='onepic.duplicates' AND id=OLD.id;
      DELETE FROM fingerprints WHERE digest=OLD.digest AND NOT EXISTS
        (SELECT 1 FROM duplicate_jobs WHERE digest=OLD.digest);
    END;
    CREATE TRIGGER IF NOT EXISTS new_group_leader AFTER DELETE ON fingerprints WHEN OLD.leader=1 BEGIN
      UPDATE fingerprints SET leader=1 WHERE rowid=(SELECT rowid FROM fingerprints WHERE cluster=OLD.cluster LIMIT 1);
    END;
    INSERT OR IGNORE INTO plugin_usage VALUES('duplicates',0);
    CREATE TRIGGER IF NOT EXISTS fp_added AFTER INSERT ON fingerprints BEGIN
      UPDATE plugin_usage SET bytes=bytes+length(NEW.rgb)+length(NEW.digest)+length(NEW.cluster)+8 WHERE plugin='duplicates';
    END;
    CREATE TRIGGER IF NOT EXISTS fp_removed AFTER DELETE ON fingerprints BEGIN
      UPDATE plugin_usage SET bytes=bytes-length(OLD.rgb)-length(OLD.digest)-length(OLD.cluster)-8 WHERE plugin='duplicates';
    END;
    CREATE TRIGGER IF NOT EXISTS duplicate_added AFTER UPDATE OF digest ON duplicate_jobs WHEN OLD.digest IS NULL BEGIN
      UPDATE plugin_usage SET bytes=bytes+length(NEW.digest) WHERE plugin='duplicates';
    END;
    CREATE TRIGGER IF NOT EXISTS duplicate_removed AFTER DELETE ON duplicate_jobs WHEN OLD.digest IS NOT NULL BEGIN
      UPDATE plugin_usage SET bytes=bytes-length(OLD.digest) WHERE plugin='duplicates';
    END;`)
  let truncated = 0
  const queue = registry.register({ id: plugin, apiVersion: 1, provides: 'photo.duplicates.v1' })
  const index = mediaIndex(db, mounts, queue, {
    plugin,
    table: 'duplicate_jobs',
    model,
    estimateBytes: 388,
    extra: () => ({ truncated }),
  })
  const job = db.prepare('SELECT version FROM duplicate_jobs WHERE id=? AND model=?')
  const known = db.prepare('SELECT 1 FROM fingerprints WHERE digest=?')
  const storedDigest = db.prepare('SELECT digest FROM media_digests WHERE id=? AND version=?')
  const saveDigest = db.prepare('INSERT OR REPLACE INTO media_digests VALUES (?,?,?)')
  const pruneDigests = db.prepare(
    'DELETE FROM media_digests WHERE NOT EXISTS(SELECT 1 FROM media WHERE media.id=media_digests.id AND media.version=media_digests.version)',
  )
  const motionOf = db.prepare(
    'SELECT m2.id,m2.version,m2.bytes FROM media m1 JOIN media m2 ON m2.id=m1.motion WHERE m1.id=?',
  )
  const bandLimit = 256
  // At most three different bits leaves one of four 16-bit bands intact.
  // Triangle inequality guarantees |mean(a) - mean(b)| <= 12 whenever MAD <= 12.
  const candidates = ['a', 'b', 'c', 'd'].map((key) =>
    db.prepare(`SELECT cluster,a,b,c,d,rgb FROM fingerprints INDEXED BY fp_${key}_luma
      WHERE leader=1 AND ${key}=? AND luma BETWEEN ? AND ? LIMIT ${bandLimit + 1}`),
  )
  function findGroup(rgb, bands, luma) {
    let best = null
    let bestScore = Infinity
    for (const [i, query] of candidates.entries()) {
      const rows = query.all(bands[i], luma - 13, luma + 13)
      if (rows.length > bandLimit) {
        truncated++
        rows.length = bandLimit
      }
      for (const candidate of rows) {
        const score = scoreMatch(rgb, bands, candidate)
        if (score !== null && score < bestScore) {
          bestScore = score
          best = candidate
        }
      }
    }
    return best
  }
  const insert = db.prepare('INSERT INTO fingerprints VALUES (?,?,?,?,?,?,?,?,?)')
  const save = db.prepare('UPDATE duplicate_jobs SET digest=? WHERE id=? AND version=?')
  queue.connect('local', async (lease) => {
    if (lease.done) return
    const { id, signal } = lease
    const version = job.get(id, model)?.version
    async function read(fn, targetId = id, targetVersion = version) {
      const file = targetVersion && (await open(targetId, targetVersion))
      if (!file) throw Error('Media changed')
      try {
        return await fn(file, signal)
      } finally {
        await file.handle.close()
      }
    }
    await workload.run(
      'duplicates',
      signal,
      async () => {
        if (lease.yieldIfNeeded()) return
        let hash = storedDigest.get(id, version)?.digest
        if (!hash) {
          hash = await read(digest)
          if (!lease.valid()) return
          // Persist file SHA-256 independently of visual decoding so decode
          // failures still contribute to upload deduplication.
          saveDigest.run(id, version, hash)
        }
        const companion = motionOf.get(id)
        if (companion && !storedDigest.get(companion.id, companion.version)) {
          try {
            const mHash = await read(digest, companion.id, companion.version)
            if (lease.valid()) saveDigest.run(companion.id, companion.version, mHash)
          } catch {}
        }
        const rgb = known.get(hash) ? null : await read(thumbnail)
        if (!lease.valid()) return
        await read(() => {})
        if (!lease.valid()) return
        if (!rgb && !known.get(hash)) throw Error('Media changed')
        const saved = lease.checkpoint(0, () => {
          if (rgb) {
            const bands = signature(rgb)
            const luma = meanRgb(rgb)
            const match = findGroup(rgb, bands, luma)
            insert.run(hash, match?.cluster ?? randomUUID(), Number(!match), ...bands, rgb, luma)
          }
          if (!save.run(hash, id, version).changes) throw Error('Media changed')
        })
        if (!saved) throw Error('Media changed')
      },
      () => lease.heartbeat(0),
      lease.rank,
    )
  })
  function classifyLive(ids, exact) {
    const empty = {
      liveStatus: 'none',
      liveSummary: {
        total: ids.length,
        liveCount: 0,
        missingCount: 0,
        unknownCount: 0,
        distinctMotions: 0,
        motionStatus: 'none',
      },
    }
    if (ids.length < 2) return empty
    const motions = ids.map((id) => motionOf.get(id) ?? null)
    const present = motions.filter(Boolean)
    const liveCount = present.length
    if (!liveCount) return empty
    const missingCount = ids.length - liveCount
    const digests = present.map((m) => storedDigest.get(m.id, m.version)?.digest ?? null)
    const unknownCount = digests.filter((d) => !d).length
    const distinctSizes = new Set(present.map((m) => m.bytes)).size
    const distinctKnown = new Set(digests.filter(Boolean)).size
    const distinctMotions = Math.max(distinctKnown, distinctSizes)
    let motionStatus
    if (missingCount > 0) motionStatus = 'motion_partial'
    else if (distinctSizes > 1 || distinctKnown > 1) motionStatus = 'motion_differs'
    else if (unknownCount > 0) motionStatus = 'motion_unknown'
    else motionStatus = 'motion_match'
    // Only report complete_match when static files AND all companion videos in
    // the entire group are verified identical.
    const liveStatus = motionStatus === 'motion_match' ? (exact ? 'complete_match' : 'motion_match') : motionStatus
    return {
      liveStatus,
      liveSummary: {
        total: ids.length,
        liveCount,
        missingCount,
        unknownCount,
        distinctMotions,
        motionStatus,
      },
    }
  }
  const allEqualRgb = (rows) =>
    rows.length > 1 && rows.every((r) => r.rgb && Buffer.from(r.rgb).equals(Buffer.from(rows[0].rgb)))
  // Exact groups contain every copy. Similar groups show just one file per
  // distinct content hash. No hashes or absolute paths leave the server.
  function groups({ kind, page = 0, offset = 0, anchor }, describe) {
    if (!index.enabled()) throw Object.assign(Error(), { status: 409 })
    if (
      !['exact', 'similar'].includes(kind) ||
      ![page, offset].every((n) => Number.isSafeInteger(n) && n >= 0)
    )
      throw Object.assign(Error(), { status: 400 })
    const exact = kind === 'exact'
    const emptyLive = classifyLive([], exact)
    // A detail link follows the selected photo, never a mutable group number.
    // Check its revision and put that exact file first even if it has other copies.
    if (anchor !== undefined) {
      if (typeof anchor?.id !== 'string' || typeof anchor.version !== 'string')
        throw Object.assign(Error(), { status: 400 })
      const empty = { total: 0, page: 0, offset: 0, count: 0, items: [], ...emptyLive }
      const row = db
        .prepare(
          `SELECT digest,cluster,rgb FROM duplicate_jobs j JOIN fingerprints USING(digest)
          JOIN media m ON j.id=m.id AND j.version=m.version
          WHERE j.id=? AND j.version=? AND j.model=? AND m.parent IS NULL`,
        )
        .get(anchor.id, anchor.version, model)
      if (!row) return empty
      const key = exact ? row.digest : row.cluster
      const rest = exact
        ? `SELECT j.id FROM duplicate_jobs j JOIN media m ON m.id=j.id AND m.version=j.version
           WHERE j.digest=? AND j.id<>? AND m.parent IS NULL ORDER BY j.rowid`
        : `SELECT (SELECT j.id FROM duplicate_jobs j JOIN media m ON m.id=j.id AND m.version=j.version
           WHERE j.digest=f.digest AND m.parent IS NULL ORDER BY j.rowid LIMIT 1) AS id, f.rgb
           FROM fingerprints f WHERE f.cluster=? AND f.digest<>? ORDER BY f.rowid`
      const fullRows = [
        { id: anchor.id, rgb: row.rgb },
        ...db.prepare(rest).all(key, exact ? anchor.id : row.digest).filter((r) => r.id),
      ]
      const count = fullRows.length
      if (count < 2) return empty
      if (offset >= count) offset = 0
      const pageRows = fullRows.slice(offset, offset + 8)
      const items = pageRows.map((r) => describe(r.id)).filter(Boolean)
      const visualExact = !exact && allEqualRgb(fullRows)
      return {
        total: 1,
        page: 0,
        offset,
        count,
        items,
        ...classifyLive(
          fullRows.map((r) => r.id),
          exact,
        ),
        ...(exact ? {} : { visualExact, matchKind: visualExact ? 'visual_exact' : 'similar' }),
      }
    }
    const set = exact
      ? 'SELECT digest AS k,count(*) AS n FROM duplicate_jobs WHERE digest IS NOT NULL GROUP BY digest HAVING count(*)>1'
      : 'SELECT cluster AS k,count(*) AS n FROM fingerprints GROUP BY cluster HAVING count(*)>1'
    const total = db.prepare('SELECT count(*) AS n FROM (' + set + ')').get().n
    if (!total) return { total, page: 0, offset: 0, count: 0, items: [], ...emptyLive }
    page = Math.min(page, total - 1)
    const { k } = db.prepare(set + ' ORDER BY k LIMIT 1 OFFSET ?').get(page)
    const fullRows = db
      .prepare(
        exact
          ? `SELECT j.id FROM duplicate_jobs j JOIN media m ON m.id=j.id AND m.version=j.version
             WHERE j.digest=? AND m.parent IS NULL ORDER BY j.rowid`
          : `SELECT (SELECT j.id FROM duplicate_jobs j JOIN media m ON m.id=j.id AND m.version=j.version
             WHERE j.digest=f.digest AND m.parent IS NULL ORDER BY j.rowid LIMIT 1) AS id, f.rgb
             FROM fingerprints f WHERE f.cluster=? ORDER BY f.rowid`,
      )
      .all(k)
      .filter((r) => r.id)
    const n = fullRows.length
    offset = offset < n ? offset : 0
    const pageRows = fullRows.slice(offset, offset + 8)
    const items = pageRows.map((r) => describe(r.id)).filter(Boolean)
    const visualExact = !exact && allEqualRgb(fullRows)
    return {
      total,
      page,
      offset,
      count: n,
      items,
      ...classifyLive(
        fullRows.map((r) => r.id),
        exact,
      ),
      ...(exact ? {} : { visualExact, matchKind: visualExact ? 'visual_exact' : 'similar' }),
    }
  }
  return {
    ...index,
    onScan(automatic) {
      pruneDigests.run()
      return index.onScan(automatic)
    },
    reconcile(pruned = false) {
      if (!pruned) pruneDigests.run()
      return index.reconcile(pruned)
    },
    groups,
  }
}
