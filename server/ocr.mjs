import { batchIndex } from './ocr-batch.mjs'

// Images produce one event at time zero. Videos use the plugin sampling interval. Scheduling is shared across plugins.
export function createTextIndex(db, open, engine, registry, mounts, workload, ai, slimVideoPreviews = false) {
  db.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS plugin_installs(plugin TEXT PRIMARY KEY,engine TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS ocr_jobs(
      id TEXT PRIMARY KEY, bytes INTEGER NOT NULL, modified REAL NOT NULL, engine TEXT NOT NULL,
      stepMs INTEGER NOT NULL,
      durationMs INTEGER
    );
    CREATE TABLE IF NOT EXISTS ocr_hits(
      mediaId TEXT REFERENCES ocr_jobs(id) ON DELETE CASCADE,
      atMs INTEGER NOT NULL, lastMs INTEGER NOT NULL, text TEXT NOT NULL,
      confidence REAL NOT NULL, preview BLOB NOT NULL, PRIMARY KEY(mediaId,atMs)
    );
    CREATE INDEX IF NOT EXISTS ocr_adjacent ON ocr_hits(mediaId,lastMs);
    CREATE TABLE IF NOT EXISTS ocr_search(
      mediaId TEXT NOT NULL,
      atMs INTEGER NOT NULL,
      normalized TEXT NOT NULL,
      PRIMARY KEY(mediaId,atMs)
    ) WITHOUT ROWID;
    CREATE TRIGGER IF NOT EXISTS ocr_search_ins AFTER INSERT ON ocr_hits BEGIN
      INSERT OR REPLACE INTO ocr_search VALUES(
        NEW.mediaId, NEW.atMs,
        replace(replace(replace(NEW.text,' ',''),char(10),''),char(9),'')
      );
    END;
    CREATE TRIGGER IF NOT EXISTS ocr_search_upd AFTER UPDATE OF text ON ocr_hits BEGIN
      INSERT OR REPLACE INTO ocr_search VALUES(
        NEW.mediaId, NEW.atMs,
        replace(replace(replace(NEW.text,' ',''),char(10),''),char(9),'')
      );
    END;
    CREATE TRIGGER IF NOT EXISTS ocr_search_del AFTER DELETE ON ocr_hits BEGIN
      DELETE FROM ocr_search WHERE mediaId=OLD.mediaId AND atMs=OLD.atMs;
    END;
    INSERT OR IGNORE INTO ocr_search
      SELECT mediaId,atMs,replace(replace(replace(text,' ',''),char(10),''),char(9),'') FROM ocr_hits;
    CREATE TRIGGER IF NOT EXISTS drop_ocr_task AFTER DELETE ON ocr_jobs BEGIN
      DELETE FROM tasks WHERE plugin='onepic.ocr' AND id=OLD.id;
    END;`)
  // Preserve checkpoints and manual pauses when opening a 0.1 library.
  if (
    db
      .prepare('PRAGMA table_info(ocr_jobs)')
      .all()
      .some((c) => c.name === 'state')
  ) {
    db.exec(`BEGIN IMMEDIATE;
      INSERT INTO tasks(plugin,id,state,done)
        SELECT 'onepic.ocr',id,CASE state WHEN 'running' THEN 'queued' ELSE state END,done FROM ocr_jobs;
      ALTER TABLE ocr_jobs DROP COLUMN state;
      ALTER TABLE ocr_jobs DROP COLUMN done;
      COMMIT;`)
  }
  const queue = registry.register({ id: 'onepic.ocr', apiVersion: 1, provides: 'text.span.v1' })
  const enhancedId = engine?.enhancedId ?? 'onepic.ppocrv4-zh-en-v1'
  const preference = db.prepare("SELECT engine FROM plugin_installs WHERE plugin='onepic.ocr'")
  let enhanced = engine?.bundled && preference.get()?.engine === enhancedId
  const provider = () => (enhanced && ai ? enhancedId : engine.id)
  const batches = batchIndex(db, mounts, engine, queue, provider)
  const watched = db.prepare(`SELECT j.id,t.state,t.done,j.durationMs FROM json_each(?) w
    JOIN ocr_jobs j ON j.id=w.value JOIN tasks t ON t.plugin='onepic.ocr' AND t.id=j.id`)
  const states = db.prepare("SELECT state,count(*) AS n FROM tasks WHERE plugin='onepic.ocr' GROUP BY state")
  const current = db.prepare(
    "SELECT id,done FROM tasks WHERE plugin='onepic.ocr' AND state='running' LIMIT 1",
  )
  const optional = engine?.bundled === true
  const plugin = 'onepic.ocr'
  let installed = optional
    ? !!db.prepare('SELECT 1 FROM plugin_installs WHERE plugin=?').get(plugin)
    : !!engine
  if (engine) queue.connect('local', run)
  if (engine?.adaptive && workload)
    queue.connect('local-2', run, () => !enhanced && workload.plan().slots > 1)
  const job = db.prepare('SELECT * FROM ocr_jobs WHERE id=?')
  const erase = db.prepare('DELETE FROM ocr_jobs WHERE id=?')
  const list = db.prepare(`SELECT j.id,t.state,t.done,j.durationMs FROM ocr_jobs j JOIN tasks t
    ON t.plugin='onepic.ocr' AND t.id=j.id ORDER BY j.rowid`)
  const merge = db.prepare('UPDATE ocr_hits SET lastMs=? WHERE mediaId=? AND lastMs=? AND text=?')
  const add = db.prepare('INSERT INTO ocr_hits VALUES (?,?,?,?,?,?)')
  const hitQuery = (scope) =>
    db.prepare(`SELECT h.mediaId,h.atMs,h.lastMs,h.text,h.confidence FROM ocr_search s
    JOIN ocr_hits h ON h.mediaId=s.mediaId AND h.atMs=s.atMs
    WHERE ${scope ? 's.mediaId IN (' + scope.ids + ') AND ' : ''}(? IS NULL OR s.mediaId=?) AND instr(s.normalized,?)>0
    ORDER BY s.mediaId,s.atMs LIMIT ? OFFSET ?`)
  const hits = hitQuery()
  const image = db.prepare('SELECT preview FROM ocr_hits WHERE mediaId=? AND atMs=?')
  let ready = false,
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
      if (preview === '') {
        jpeg = Buffer.alloc(0)
      } else {
        jpeg = Buffer.from(preview, 'base64')
        if (jpeg[0] !== 255 || jpeg[1] !== 216 || jpeg.at(-2) !== 255 || jpeg.at(-1) !== 217)
          throw Error('Invalid JPEG')
      }
    }
    if (text && !merge.run(atMs, id, atMs - engine.stepMs, text).changes)
      add.run(id, atMs, atMs, text, confidence, jpeg)
  }

  function remove(id) {
    erase.run(id)
    queue.reconcile()
  }
  async function run(lease) {
    const { id, signal } = lease
    const row = job.get(id)
    const high = row.engine === enhancedId
    if (high && !ai) return queue.waitFor(null)
    const file = await open(id)
    try {
      if (!lease.valid()) return
      if (!file) return remove(id)
      let done = lease.done,
        total
      const schedule = engine.adaptive
        ? (work) =>
            workload.run(
              high ? 'enhanced' : 'ocr',
              signal,
              () => {
                if (!lease.yieldIfNeeded()) return work()
              },
              () => lease.heartbeat(done),
              lease.rank,
            )
        : undefined
      for await (const event of engine.run(
        file.handle.fd,
        done,
        signal,
        file,
        schedule,
        high ? ai : undefined,
      )) {
        if (!lease.valid()) return
        if (total === undefined) {
          const duration = event.durationMs
          if (
            !Number.isSafeInteger(duration) ||
            duration <= 0 ||
            duration > 86400000 ||
            (row.durationMs !== null && row.durationMs !== duration)
          )
            throw Error('Invalid duration')
          total = Math.ceil(duration / row.stepMs)
          db.prepare('UPDATE ocr_jobs SET durationMs=? WHERE id=?').run(duration, id)
          continue
        }
        if (event.eof && done > 0) {
          total = done
          break
        }
        if (done >= total || event.atMs !== done * row.stepMs) throw Error('Unexpected frame')
        const stat = await file.handle.stat()
        if (!lease.valid()) return
        if (stat.size !== row.bytes || stat.mtimeMs !== row.modified) return remove(id)
        if (
          !lease.checkpoint(done, () => {
            if (high && !file.type.startsWith('video/') && event.text)
              db.prepare('DELETE FROM ocr_hits WHERE mediaId=?').run(id)
            record(id, event)
          })
        )
          throw Error('Rejected progress')
        done++
        if (done < total && lease.yieldIfNeeded()) return
      }
      if (done !== total) throw Error('Incomplete video')
    } catch (error) {
      if (high && lease.valid() && !(await ai.status()) && lease.valid()) queue.waitFor(() => ai.status())
      throw error
    } finally {
      await file?.handle.close()
    }
  }
  // A stale text or thumbnail URL must not bypass the same file checks as video playback.
  async function valid(id) {
    const row = job.get(id)
    if (!row) return false
    const file = await open(id).catch(() => null)
    await file?.handle.close()
    if (closed || !installed) return false
    const current = job.get(id)
    if (!current || row.bytes !== current.bytes || row.modified !== current.modified) return false
    if (!file) remove(id)
    return !!file
  }

  return {
    get enhanced() {
      return !!(installed && enhanced && ai)
    },
    setEnhanced(value) {
      if (!optional || !installed || !ai || typeof value !== 'boolean') return false
      const next = value ? enhancedId : engine.id
      db.prepare("UPDATE plugin_installs SET engine=? WHERE plugin='onepic.ocr'").run(next)
      enhanced = value
      return true
    },
    get photos() {
      return !!engine?.photos
    },
    get enabled() {
      return installed && ready
    },
    reconcile() {
      db.exec(`DELETE FROM ocr_jobs WHERE NOT EXISTS
        (SELECT 1 FROM media m WHERE m.id=ocr_jobs.id AND m.parent IS NULL AND m.bytes=ocr_jobs.bytes AND m.modified=ocr_jobs.modified);
        UPDATE ocr_hits SET preview=X'' WHERE length(preview)>256${
          slimVideoPreviews
            ? ''
            : " AND mediaId IN (SELECT id FROM media WHERE parent IS NULL AND type GLOB 'image/*')"
        };`)
      if (installed)
        db.prepare('DELETE FROM ocr_jobs WHERE engine NOT IN (?,?) OR stepMs<>?').run(
          engine.id,
          optional ? enhancedId : engine.id,
          engine.stepMs,
        )
      ready = true
      if (installed) queue.enable()
    },
    configure(action, discard = false) {
      if (!optional || !ready || !['install', 'uninstall'].includes(action)) return false
      if (action === 'install' && !installed) {
        // Switching recognizers must never silently discard existing work.
        if (
          db
            .prepare('SELECT 1 FROM ocr_jobs WHERE engine NOT IN (?,?) OR stepMs<>? LIMIT 1')
            .get(engine.id, enhancedId, engine.stepMs)
        )
          return false
        db.prepare('INSERT INTO plugin_installs VALUES(?,?)').run(plugin, engine.id)
        enhanced = false
        installed = true
        queue.enable()
      } else if (action === 'uninstall' && installed) {
        db.exec('BEGIN IMMEDIATE')
        try {
          db.prepare('UPDATE tasks SET priority=0 WHERE plugin=? AND priority>0').run(plugin)
          db.prepare('DELETE FROM plugin_installs WHERE plugin=?').run(plugin)
          if (discard === true) db.exec('DELETE FROM ocr_jobs')
          db.exec('COMMIT')
        } catch (err) {
          db.exec('ROLLBACK')
          throw err
        }
        installed = false
        queue.disable()
      }
      return true
    },
    suspend: queue.suspend,
    onScan() {
      if (installed) batches.onScan()
    },
    batch(data) {
      if (!installed || !ready) throw Object.assign(Error('Plugin unavailable'), { status: 409 })
      return batches.apply(data ?? {})
    },
    status(ids) {
      const capabilities = optional
        ? {
            bundled: engine.id,
            photos: !!engine.photos,
            ...(ai ? { enhanced: !!(installed && enhanced) } : {}),
          }
        : {}
      if (!installed || !ready) return { ...capabilities, engine: null, jobs: [] }
      const counts = ids ? Object.fromEntries(states.all().map((row) => [row.state, row.n])) : undefined
      return {
        ...capabilities,
        engine: engine.id,
        stepMs: engine.stepMs,
        suspended: queue.suspended,
        waiting: queue.waiting,
        ...(ids
          ? {
              counts,
              pace: queue.pace(counts),
              current: current.get(),
            }
          : {}),
        jobs: ids ? watched.all(JSON.stringify(ids)) : list.all(),
      }
    },
    change(id, action) {
      if (!installed || !ready) return false
      if (action === 'delete') {
        remove(id)
        return true
      }
      if (action === 'pause') return queue.pause(id)
      if (!job.get(id)) {
        const added = db
          .prepare(
            `INSERT INTO ocr_jobs(id,bytes,modified,engine,stepMs)
          SELECT id,bytes,modified,?,? FROM media WHERE id=? AND parent IS NULL AND (type LIKE 'video/%' OR (?=1 AND type LIKE 'image/%'))`,
          )
          .run(provider(), engine.stepMs, id, engine.photos ? 1 : 0)
        if (!added.changes) return false
      }
      queue.enqueue(id)
      return true
    },
    async search({ query, mediaId = null, offset = 0, limit = 30 }, scope) {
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
      if (!installed) return null
      const statement = scope ? hitQuery(scope) : hits
      const rows = statement.all(
        ...(scope ? [scope.json] : []),
        mediaId,
        mediaId,
        query.replace(/[ \n\t]/g, ''),
        limit + 1,
        offset,
      )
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
      if (installed && (await valid(id))) return image.get(id, atMs)?.preview
    },
    close() {
      closed = true
      queue.disable()
    },
  }
}
