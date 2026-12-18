// SQLite is owned by the service. One trusted adapter runs at a time, per private library.
export function createTextIndex(db, open, engine) {
  db.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS ocr_jobs(
      id TEXT PRIMARY KEY, bytes INTEGER NOT NULL, modified REAL NOT NULL, engine TEXT NOT NULL,
      stepMs INTEGER NOT NULL, state TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0,
      durationMs INTEGER
    );
    CREATE TABLE IF NOT EXISTS ocr_hits(
      mediaId TEXT REFERENCES ocr_jobs(id) ON DELETE CASCADE,
      atMs INTEGER NOT NULL, lastMs INTEGER NOT NULL, text TEXT NOT NULL,
      confidence REAL NOT NULL, preview BLOB NOT NULL, PRIMARY KEY(mediaId,atMs)
    );
    CREATE INDEX IF NOT EXISTS ocr_adjacent ON ocr_hits(mediaId,lastMs);
    UPDATE ocr_jobs SET state='queued' WHERE state='running';`)
  const next = db.prepare("SELECT * FROM ocr_jobs WHERE state='queued' ORDER BY rowid LIMIT 1")
  const job = db.prepare('SELECT * FROM ocr_jobs WHERE id=?')
  const state = db.prepare('UPDATE ocr_jobs SET state=? WHERE id=?')
  const erase = db.prepare('DELETE FROM ocr_jobs WHERE id=?')
  const list = db.prepare('SELECT id,state,done,durationMs FROM ocr_jobs ORDER BY rowid')
  const merge = db.prepare('UPDATE ocr_hits SET lastMs=? WHERE mediaId=? AND lastMs=? AND text=?')
  const add = db.prepare('INSERT INTO ocr_hits VALUES (?,?,?,?,?,?)')
  const checkpoint = db.prepare('UPDATE ocr_jobs SET done=done+1 WHERE id=?')
  const hits = db.prepare(`SELECT mediaId,atMs,lastMs,text,confidence FROM ocr_hits
    WHERE (? IS NULL OR mediaId=?) AND instr(text,?)>0
    ORDER BY mediaId,atMs LIMIT ? OFFSET ?`)
  const image = db.prepare('SELECT preview FROM ocr_hits WHERE mediaId=? AND atMs=?')
  let ready = false,
    active,
    closed = false

  function record(id, frame) {
    const { atMs, text, confidence, preview } = frame
    if (typeof text !== 'string' || text.length > 8192 || text.includes('\0')) throw Error('Invalid OCR text')
    let jpeg
    if (text) {
      if (
        !Number.isFinite(confidence) ||
        confidence < 0 ||
        confidence > 1 ||
        typeof preview !== 'string' ||
        preview.length > 180000
      )
        throw Error('Invalid OCR result')
      jpeg = Buffer.from(preview, 'base64')
      if (jpeg[0] !== 255 || jpeg[1] !== 216 || jpeg.at(-2) !== 255 || jpeg.at(-1) !== 217)
        throw Error('Invalid JPEG')
    }
    db.exec('BEGIN IMMEDIATE')
    try {
      if (text && !merge.run(atMs, id, atMs - engine.stepMs, text).changes)
        add.run(id, atMs, atMs, text, confidence, jpeg)
      checkpoint.run(id)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  function remove(id) {
    if (active?.id === id) active.controller.abort()
    erase.run(id)
  }
  async function pump() {
    if (closed || !engine || !ready || active) return
    const row = next.get()
    if (!row) return
    const { id, stepMs } = row
    const controller = new AbortController()
    const { signal } = controller
    active = { id, controller }
    state.run('running', id)
    let file
    try {
      file = await open(id)
      if (signal.aborted) return
      if (!file) return remove(id)
      let done = row.done,
        total
      for await (const event of engine.run(file.handle.fd, done, signal)) {
        if (signal.aborted) return
        if (total === undefined) {
          const duration = event.durationMs
          if (
            !Number.isSafeInteger(duration) ||
            duration <= 0 ||
            duration > 86400000 ||
            (row.durationMs !== null && row.durationMs !== duration)
          )
            throw Error('Invalid duration')
          total = Math.ceil(duration / stepMs)
          db.prepare('UPDATE ocr_jobs SET durationMs=? WHERE id=?').run(duration, id)
          continue
        }
        if (done >= total || event.atMs !== done * stepMs) throw Error('Unexpected frame')
        const stat = await file.handle.stat()
        if (signal.aborted) return
        if (stat.size !== row.bytes || stat.mtimeMs !== row.modified) return remove(id)
        record(id, event)
        done++
      }
      if (!signal.aborted) state.run(done === total ? 'complete' : 'failed', id)
    } catch {
      if (!signal.aborted) state.run('failed', id)
    } finally {
      await file?.handle.close()
      active = undefined
      if (!closed) setImmediate(pump)
    }
  }
  // A stale text or thumbnail URL must not bypass the same file checks as video playback.
  async function valid(id) {
    const row = job.get(id)
    if (!row) return false
    const file = await open(id).catch(() => null)
    await file?.handle.close()
    if (closed) return false
    const current = job.get(id)
    if (!current || row.bytes !== current.bytes || row.modified !== current.modified) return false
    if (!file) remove(id)
    return !!file
  }

  return {
    get enabled() {
      return !!engine && ready
    },
    reconcile() {
      db.exec(`DELETE FROM ocr_jobs WHERE NOT EXISTS
        (SELECT 1 FROM media m WHERE m.id=ocr_jobs.id AND m.bytes=ocr_jobs.bytes AND m.modified=ocr_jobs.modified)`)
      if (engine)
        db.prepare('DELETE FROM ocr_jobs WHERE engine<>? OR stepMs<>?').run(engine.id, engine.stepMs)
      if (active && !job.get(active.id)) active.controller.abort()
      ready = true
      void pump()
    },
    status() {
      if (!engine || !ready) return { engine: null, jobs: [] }
      return { engine: engine.id, stepMs: engine.stepMs, jobs: list.all() }
    },
    change(id, action) {
      if (!engine || !ready) return false
      if (action === 'delete') {
        remove(id)
        return true
      }
      const row = job.get(id)
      if (action === 'pause') {
        if (!row || !['running', 'queued'].includes(row.state)) return false
        if (active?.id === id) active.controller.abort()
        state.run('paused', id)
      } else if (!row) {
        const added = db
          .prepare(
            `INSERT INTO ocr_jobs(id,bytes,modified,engine,stepMs,state)
          SELECT id,bytes,modified,?,?,'queued' FROM media WHERE id=? AND type LIKE 'video/%'`,
          )
          .run(engine.id, engine.stepMs, id)
        if (!added.changes) return false
      } else if (['paused', 'failed'].includes(row.state)) state.run('queued', id)
      void pump()
      return true
    },
    async search({ query, mediaId = null, offset = 0, limit = 30 }) {
      if (
        typeof query !== 'string' ||
        query.length > 256 ||
        (!query.trim() && !mediaId) ||
        query.includes('\0') ||
        (mediaId !== null && (typeof mediaId !== 'string' || !/^[a-f0-9]{64}$/.test(mediaId))) ||
        !Number.isSafeInteger(limit) ||
        limit < 1 ||
        limit > 100 ||
        !Number.isSafeInteger(offset) ||
        offset < 0
      )
        return null
      const rows = hits.all(mediaId, mediaId, query, limit + 1, offset)
      const allowed = new Set()
      for (const id of new Set(rows.map((row) => row.mediaId))) if (await valid(id)) allowed.add(id)
      return {
        hits: rows
          .slice(0, limit)
          .filter((row) => allowed.has(row.mediaId))
          .map((row) => ({
            ...row,
            preview: '/api/v1/ocr/' + row.mediaId + '/' + row.atMs + '.jpg',
          })),
        nextOffset: rows.length > limit ? offset + limit : null,
      }
    },
    async preview(id, atMs) {
      if (await valid(id)) return image.get(id, atMs)?.preview
    },
    close() {
      closed = true
      active?.controller.abort()
    },
  }
}
