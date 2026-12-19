import { setImmediate as yieldTurn } from 'node:timers/promises'
import { renderFrame } from './preview-worker.mjs'
import { indexRange, scopeFilter } from './ocr-batch.mjs'

const plugin = 'onepic.vision'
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
  const queue = registry.register({ id: plugin, apiVersion: 1, provides: 'image.embedding.v1' })
  db.exec('CREATE TABLE IF NOT EXISTS vision_automatic(id INTEGER PRIMARY KEY, rule TEXT NOT NULL)')
  const rule = db.prepare('SELECT rule FROM vision_automatic WHERE id=1')
  const automatic = () => JSON.parse(rule.get()?.rule ?? 'null')
  const clearRule = db.prepare('DELETE FROM vision_automatic')
  const counts = db.prepare(
    "SELECT state,count(*) AS n FROM tasks WHERE plugin='onepic.vision' GROUP BY state",
  )
  const jobs = db.prepare('SELECT version FROM vision_jobs WHERE id=? AND model=?')
  const save = db.prepare('UPDATE vision_jobs SET embedding=? WHERE id=? AND version=?')
  let installed = !!db.prepare('SELECT 1 FROM plugin_installs WHERE plugin=? AND engine=?').get(plugin, model)
  let ready = false,
    closed = false,
    searching = false
  const enabled = () => !!ai && installed && ready && !closed

  async function run(lease) {
    const { id, signal } = lease
    const row = jobs.get(id, model)
    if (!row) throw Error('Unknown model')
    await workload.run(
      'vision',
      signal,
      async () => {
        const file = await open(id, row.version)
        if (!file) throw Error('Photo changed')
        let frame
        try {
          frame = await render(file, signal, 'vision')
        } finally {
          await file.handle.close()
        }
        if (!frame) throw Error('No preview')
        let embedding
        try {
          embedding = vector(await ai.run('vision', frame.jpeg, signal))
        } catch (error) {
          if (lease.valid() && !(await ai.status()) && lease.valid()) queue.waitFor(() => ai.status())
          throw error
        }
        if (!lease.valid()) return
        const current = await open(id, row.version)
        if (!current) throw Error('Photo changed')
        await current.handle.close()
        if (!lease.checkpoint(0, () => save.run(Buffer.from(embedding.buffer), id, row.version)))
          throw Error('Expired')
      },
      () => lease.heartbeat(0),
    )
  }
  if (ai) queue.connect('cpu', run)
  function status() {
    return {
      installed,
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
        if (discard === true) db.exec('DELETE FROM vision_jobs')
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
      db.exec("UPDATE tasks SET state='queued' WHERE plugin='onepic.vision' AND state='failed'")
      queue.reconcile()
    } else return false
    return true
  }
  const stale = db.prepare(`DELETE FROM vision_jobs WHERE NOT EXISTS(
        SELECT 1 FROM media WHERE media.id=vision_jobs.id AND media.version=vision_jobs.version
        AND parent IS NULL AND type GLOB 'image/*')`)
  function select(scope) {
    const { clauses, args } = scopeFilter(mounts, scope)
    const where =
      " FROM media WHERE parent IS NULL AND type GLOB 'image/*'" + clauses.map((c) => ' AND ' + c).join('')
    return { where, args }
  }
  function enqueue({ where, args }, changesOnly = false) {
    const added = db
      .prepare(
        'INSERT INTO vision_jobs(id,version,model) SELECT id,version,?' +
          where +
          ' AND NOT EXISTS(SELECT 1 FROM vision_jobs j WHERE j.id=media.id)' +
          (changesOnly ? ' AND id IN (SELECT id FROM staging)' : '') +
          ' ORDER BY -sortTime,name,id',
      )
      .run(model, ...args).changes
    if (added)
      db.exec(`INSERT OR IGNORE INTO tasks(plugin,id,state)
        SELECT 'onepic.vision',id,'queued' FROM vision_jobs WHERE embedding IS NULL`)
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
    const range = indexRange(db, 'vision_jobs', selection)
    if (action === 'plan') {
      const { total, stored } = range.stats()
      const count = total - stored
      return { total, stored, count, estimateBytes: count * dimension * 4 }
    }
    const managing = action === 'clear' || action === 'rebuild'
    if (typeof auto !== 'boolean' || (action !== 'start' && (!managing || auto)))
      throw Object.assign(Error(), { status: 400 })
    db.exec('BEGIN IMMEDIATE')
    let added, removed
    try {
      if (managing) removed = range.remove(data)
      added = action === 'clear' ? 0 : enqueue(selection)
      if (auto) {
        const folder =
          scope === 'all' ? scope : { mount: scope.mount, relative: scope.relative, token: scope.token }
        db.prepare('INSERT OR REPLACE INTO vision_automatic VALUES(1,?)').run(
          JSON.stringify({ scope: folder }),
        )
      }
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
    queue.reconcile()
    return managing ? { added, removed } : { added }
  }
  // Bounded top-k scan. Never load the whole library into the Node heap.
  const chunk = db.prepare(`SELECT rowid,id,version,embedding FROM vision_jobs
    WHERE rowid>? AND model=? AND embedding IS NOT NULL ORDER BY rowid LIMIT 128`)
  // Cache just two generic prompts. Some images (notably plain text on white)
  // score highly for many unrelated queries in the same language.
  const reference = new Map()
  async function search(query, signal, broad = false) {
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
      let cursor = 0
      const top = []
      while (enabled()) {
        signal.throwIfAborted()
        const rows = chunk.all(cursor, model)
        if (!rows.length) break
        for (const row of rows) {
          cursor = row.rowid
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
            top.push({ id: row.id, version: row.version, score })
            top.sort((a, b) => b.score - a.score)
            if (top.length > 24) top.pop()
          }
        }
        await yieldTurn()
      }
      const results = []
      for (const { id, version } of top) {
        if (!enabled() || signal.aborted) return []
        const file = await open(id, version).catch(() => null)
        if (!file) continue
        await file.handle.close()
        if (jobs.get(id, model)?.version === version) results.push({ id, version })
      }
      return enabled() ? results : []
    } finally {
      searching = false
    }
  }
  return {
    status,
    configure,
    batch,
    search,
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
