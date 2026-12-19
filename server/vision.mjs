import { setImmediate as yieldTurn } from 'node:timers/promises'
import { renderFrame } from './preview-worker.mjs'
import { indexRange, scopeFilter } from './ocr-batch.mjs'

const stepMs = 5000
const model = 'siglip-multilingual-256-int8-443f7a60'
const dimension = 768

function vector(values) {
  if (
    !Array.isArray(values) ||
    values.length !== dimension ||
    !values.every(Number.isFinite) ||
    Math.abs(Math.hypot(...values) - 1) > 0.001
  )
    throw Error('Invalid embedding')
  return Float32Array.from(values)
}

export function createVision(db, open, registry, mounts, workload, ai, render = renderFrame) {
  db.exec(`CREATE TABLE IF NOT EXISTS vision_jobs(
    id TEXT PRIMARY KEY, version TEXT NOT NULL, model TEXT NOT NULL, embedding BLOB
  );
  CREATE TRIGGER IF NOT EXISTS drop_vision_task AFTER DELETE ON vision_jobs BEGIN
    DELETE FROM tasks WHERE plugin='onepic.vision' AND id=OLD.id;
  END;`)

  db.exec(`CREATE TABLE IF NOT EXISTS video_jobs(
    id TEXT PRIMARY KEY, version TEXT NOT NULL, model TEXT NOT NULL, durationMs INTEGER
  );
  CREATE TABLE IF NOT EXISTS video_vectors(
    id TEXT NOT NULL REFERENCES video_jobs(id) ON DELETE CASCADE,
    atMs INTEGER NOT NULL, embedding BLOB NOT NULL, UNIQUE(id,atMs)
  );
  CREATE TRIGGER IF NOT EXISTS drop_video_task AFTER DELETE ON video_jobs BEGIN
    DELETE FROM tasks WHERE plugin='onepic.video' AND id=OLD.id;
  END;
  CREATE TABLE IF NOT EXISTS video_automatic(id INTEGER PRIMARY KEY,rule TEXT NOT NULL);`)
  const frameAt = db.prepare(
    'SELECT 1 FROM video_vectors v JOIN video_jobs j ON j.id=v.id WHERE v.id=? AND j.version=? AND v.atMs=?',
  )
  db.exec('CREATE TABLE IF NOT EXISTS vision_automatic(id INTEGER PRIMARY KEY, rule TEXT NOT NULL)')
  const photos = makeIndex(false)
  const video = makeIndex(true)
  const enabled = () => photos.enabled() || video.enabled()
  function makeIndex(isVideo) {
    const plugin = isVideo ? 'onepic.video' : 'onepic.vision'
    const type = isVideo ? 'video' : 'image'
    const table = isVideo ? 'video_jobs' : 'vision_jobs'
    const rules = isVideo ? 'video_automatic' : 'vision_automatic'
    const queue = registry.register({ id: plugin, apiVersion: 1, provides: type + '.embedding.v1' })
    const rule = db.prepare(`SELECT rule FROM ${rules} WHERE id=1`)
    const automatic = () => JSON.parse(rule.get()?.rule ?? 'null')
    const clearRule = db.prepare(`DELETE FROM ${rules}`)
    const counts = db.prepare(`SELECT state,count(*) AS n FROM tasks WHERE plugin='${plugin}' GROUP BY state`)
    const jobs = db.prepare(
      `SELECT version${isVideo ? ',durationMs' : ''} FROM ${table} WHERE id=? AND model=?`,
    )
    const save = db.prepare(
      isVideo
        ? 'INSERT INTO video_vectors (embedding,id,atMs) VALUES (?,?,?)'
        : 'UPDATE vision_jobs SET embedding=? WHERE id=? AND version=?',
    )
    const duration = db.prepare('UPDATE video_jobs SET durationMs=? WHERE id=?')
    const active = db.prepare(
      "SELECT t.done,j.durationMs FROM tasks t JOIN video_jobs j ON j.id=t.id WHERE plugin='onepic.video' AND state='running' LIMIT 1",
    )
    let installed = !!db
      .prepare('SELECT 1 FROM plugin_installs WHERE plugin=? AND engine=?')
      .get(plugin, model)
    let ready = false,
      closed = false
    const enabled = () => !!ai && installed && ready && !closed

    async function run(lease) {
      const { id, signal } = lease
      const row = jobs.get(id, model)
      if (!row) throw Error('Unknown model')
      let done = lease.done
      let total = isVideo && row.durationMs ? Math.ceil(row.durationMs / stepMs) : 1
      // Each sample reopens a pinned descriptor, and yields its model slot.
      // A restart resumes at the first uncommitted timestamp.
      while (done < total && lease.valid()) {
        const atMs = done * stepMs
        await workload.run(
          'vision',
          signal,
          async () => {
            if (lease.yieldIfNeeded()) return
            const file = await open(id, row.version)
            if (!file) throw Error('Media changed')
            let frame
            try {
              frame = await render(file, signal, isVideo ? 'videoVision' : 'vision', atMs)
            } finally {
              await file.handle.close()
            }
            if (!lease.valid()) return
            if (!frame) throw Error('No preview')
            if (isVideo && !done) {
              row.durationMs = Math.round(frame.seconds * 1000)
              if (!Number.isSafeInteger(row.durationMs) || row.durationMs < 1 || row.durationMs > 86400000)
                throw Error('Invalid duration')
              total = Math.ceil(row.durationMs / stepMs)
            }
            let embedding
            try {
              embedding = vector(await ai.run('vision', frame.jpeg, signal))
            } catch (error) {
              if (lease.valid() && !(await ai.status()) && lease.valid()) queue.waitFor(() => ai.status())
              throw error
            }
            if (!lease.valid()) return
            const current = await open(id, row.version)
            if (!current) throw Error('Media changed')
            await current.handle.close()
            if (
              !lease.checkpoint(done, () => {
                if (isVideo && !done) duration.run(row.durationMs, id)
                save.run(Buffer.from(embedding.buffer), id, isVideo ? atMs : row.version)
              })
            )
              throw Error('Expired')
            done++
          },
          () => lease.heartbeat(done),
          lease.priority,
        )
        if (done < total && lease.yieldIfNeeded()) return
      }
    }
    if (ai) queue.connect('cpu', run)
    function status() {
      return {
        installed,
        ...(isVideo && installed ? { stepMs, current: active.get() } : {}),
        automatic: installed ? automatic() : null,
        suspended: queue.suspended,
        waiting: queue.waiting,
        counts: Object.fromEntries(counts.all().map((r) => [r.state, r.n])),
      }
    }
    function configure(action, discard = false) {
      if (!ai || !ready) return false
      if (action === 'install') {
        db.prepare('INSERT OR REPLACE INTO plugin_installs VALUES (?,?)').run(plugin, model)
        installed = true
        queue.enable()
      } else if (action === 'uninstall' && installed) {
        db.exec('BEGIN IMMEDIATE')
        try {
          clearRule.run()
          if (discard === true) db.exec(`DELETE FROM ${table}`)
          db.prepare('UPDATE tasks SET priority=0 WHERE plugin=? AND priority>0').run(plugin)
          db.prepare('DELETE FROM plugin_installs WHERE plugin=?').run(plugin)
          db.exec('COMMIT')
        } catch (err) {
          db.exec('ROLLBACK')
          throw err
        }
        installed = false
        queue.disable()
      } else if (installed && ['pause', 'resume'].includes(action)) queue.suspend(action === 'pause')
      else if (installed && action === 'retry') {
        db.prepare("UPDATE tasks SET state='queued' WHERE plugin=? AND state='failed'").run(plugin)
        queue.reconcile()
      } else return false
      return true
    }
    const stale = db.prepare(`DELETE FROM ${table} WHERE NOT EXISTS(
        SELECT 1 FROM media WHERE media.id=${table}.id AND media.version=${table}.version
        AND parent IS NULL AND type GLOB '${type}/*')`)
    function select(scope) {
      const { clauses, args } = scopeFilter(mounts, scope)
      const where =
        ` FROM media WHERE parent IS NULL AND type GLOB '${type}/*'` +
        clauses.map((c) => ' AND ' + c).join('')
      return { where, args }
    }
    function enqueue({ where, args }, changesOnly = false) {
      const added = db
        .prepare(
          `INSERT INTO ${table}(id,version,model) SELECT id,version,?` +
            where +
            ` AND NOT EXISTS(SELECT 1 FROM ${table} j WHERE j.id=media.id)` +
            (changesOnly ? ' AND id IN (SELECT id FROM staging)' : '') +
            ' ORDER BY -sortTime,name,id',
        )
        .run(model, ...args).changes
      if (added)
        db.exec(`INSERT OR IGNORE INTO tasks(plugin,id,state)
        SELECT '${plugin}',id,'queued' FROM ${table} j WHERE NOT EXISTS(SELECT 1 FROM tasks t WHERE t.id=j.id AND t.plugin='${plugin}') ORDER BY j.rowid`)
      return added
    }
    function onScan() {
      stale.run()
      const saved = automatic()
      if (!installed || !saved) return
      let selection
      try {
        selection = select(saved.scope)
      } catch {
        clearRule.run()
        return
      }
      enqueue(selection, true)
    }
    function batch(data) {
      if (!enabled()) throw Object.assign(Error(), { status: 409 })
      const { scope, action, auto = false } = data
      if (action === 'disableAuto') {
        clearRule.run()
        return { added: 0 }
      }
      const selection = select(scope)
      const range = indexRange(db, table, selection)
      if (action === 'plan') {
        const { total, stored } = range.stats()
        const count = total - stored
        const pending = db
          .prepare(
            'SELECT count(*) AS n' +
              selection.where +
              " AND id IN (SELECT id FROM tasks WHERE plugin=? AND state IN ('queued','running'))",
          )
          .get(...selection.args, plugin).n
        return { total, stored, count, pending, estimateBytes: isVideo ? null : count * dimension * 4 }
      }
      const managing = action === 'clear' || action === 'rebuild'
      if (typeof auto !== 'boolean' || (action !== 'start' && (!managing || auto)))
        throw Object.assign(Error(), { status: 400 })
      if (data.priority !== undefined && (action !== 'start' || typeof data.priority !== 'boolean'))
        throw Object.assign(Error(), { status: 400 })
      db.exec('BEGIN IMMEDIATE')
      let added, removed, prioritized
      try {
        if (managing) removed = range.remove(data)
        added = action === 'clear' ? 0 : enqueue(selection)
        if (data.priority) prioritized = queue.prioritize(scope, isVideo ? 'video' : 'photo', selection)
        if (auto) {
          const folder =
            scope === 'all' ? scope : { mount: scope.mount, relative: scope.relative, token: scope.token }
          db.prepare(`INSERT OR REPLACE INTO ${rules} VALUES(1,?)`).run(JSON.stringify({ scope: folder }))
        }
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
      queue.reconcile()
      return managing ? { added, removed } : data.priority ? { added, prioritized } : { added }
    }
    return {
      status,
      configure,
      batch,
      jobs,
      enabled,
      onScan,
      reconcile(pruned = false) {
        if (!pruned) stale.run()
        ready = true
        if (enabled()) queue.enable()
      },
      close() {
        closed = true
        queue.disable()
      },
    }
  }

  let searching = false
  const photoChunk = db.prepare(`SELECT rowid,id,version,embedding FROM vision_jobs
    WHERE rowid>? AND model=? AND embedding IS NOT NULL ORDER BY rowid LIMIT 128`)
  const videoChunk = db.prepare(`SELECT v.rowid,v.id,j.version,v.atMs,v.embedding FROM video_vectors v
    JOIN video_jobs j ON v.id=j.id WHERE v.rowid>? AND j.model=? ORDER BY v.rowid LIMIT 128`)
  const reference = new Map()
  async function search(query, signal, broad = false, scope) {
    if (!enabled() || searching) throw Object.assign(Error(), { status: 409 })
    if (
      typeof broad !== 'boolean' ||
      typeof query !== 'string' ||
      !query.trim() ||
      query.length > 256 ||
      query.includes('\0')
    )
      throw Object.assign(Error(), { status: 400 })
    searching = true
    try {
      const label = /\p{Script=Han}/u.test(query) ? '一张图片' : 'an image'
      const embedding = await workload.run('query', signal, async () => {
        if (!broad && !reference.has(label))
          reference.set(label, vector(await ai.run('text', Buffer.from(label), signal)))
        return vector(await ai.run('text', Buffer.from(query.trim()), signal))
      })
      const baseline = broad ? null : reference.get(label)
      const top = []
      for (const [source, chunk] of [
        [photos, photoChunk],
        [video, videoChunk],
      ]) {
        let cursor = 0
        while (source.enabled()) {
          signal.throwIfAborted()
          const rows = chunk.all(cursor, model)
          if (!rows.length) break
          // Filter before scoring. Keep at most one frame batch of permission
          // decisions, even if the reader can see the entire library.
          const allowed = scope ? new Map() : null
          for (const row of rows) {
            cursor = row.rowid
            if (allowed) {
              if (!allowed.has(row.id)) allowed.set(row.id, scope.contains(row.id))
              if (!allowed.get(row.id)) continue
            }
            const bytes = row.embedding
            if (bytes.byteLength !== dimension * 4) continue
            const values = new Float32Array(
              bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
            )
            let score = 0
            for (let i = 0; i < dimension; i++) score += values[i] * embedding[i]
            // Calibrated for this quantized SigLIP model. Cosines are not probabilities.
            if (!Number.isFinite(score) || score < (broad ? 0.035 : 0.05)) continue
            if (baseline) {
              let generic = 0
              for (let i = 0; i < dimension; i++) generic += values[i] * baseline[i]
              // Rank by the same adjusted score used for admission. A card with
              // a high generic score should not displace a specific match.
              score -= 0.8 * Math.max(0, generic)
              if (score < 0.028) continue
            }
            if (top.length < 24 || score > top.at(-1).score) {
              // A long video can occupy at most one of the 24 results.
              if (row.atMs != null) {
                const old = top.findIndex((hit) => hit.id === row.id)
                if (old >= 0) {
                  if (top[old].score >= score) continue
                  top.splice(old, 1)
                }
              }
              top.push({ id: row.id, version: row.version, score, atMs: row.atMs })
              top.sort((a, b) => b.score - a.score)
              if (top.length > 24) top.pop()
            }
          }
          await yieldTurn()
        }
      }
      const results = []
      for (const { id, version, atMs } of top) {
        if (!enabled() || signal.aborted) return []
        const file = await open(id, version).catch(() => null)
        if (!file) continue
        await file.handle.close()
        const valid =
          atMs == null
            ? photos.enabled() && photos.jobs.get(id, model)?.version === version
            : hasFrame(id, version, atMs)
        if (valid) results.push(atMs == null ? { id, version } : { id, version, atMs })
      }
      return enabled() ? results : []
    } finally {
      searching = false
    }
  }

  function hasFrame(id, version, atMs) {
    return video.enabled() && !!frameAt.get(id, version, atMs)
  }
  return {
    status: photos.status,
    configure: photos.configure,
    batch: photos.batch,
    video,
    search,
    hasFrame,
    onScan() {
      photos.onScan()
      video.onScan()
    },
    reconcile(pruned) {
      photos.reconcile(pruned)
      video.reconcile(pruned)
    },
    close() {
      photos.close()
      video.close()
    },
  }
}
