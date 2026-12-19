import { setImmediate as yieldTurn } from 'node:timers/promises'
import { renderFrame } from './preview-worker.mjs'
import { scopeFilter } from './ocr-batch.mjs'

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
      'ocr',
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
          if (lease.valid() && !(await ai.status()) && lease.valid()) queue.suspend(true)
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
      suspended: queue.suspended,
      counts: Object.fromEntries(counts.all().map((r) => [r.state, r.n])),
    }
  }
  function configure(action) {
    if (!ai || !ready) return false
    if (action === 'install') {
      db.prepare('INSERT OR REPLACE INTO plugin_installs VALUES (?,?)').run(plugin, model)
      installed = true
      queue.enable()
    } else if (action === 'uninstall') {
      installed = false
      queue.disable()
      db.prepare('DELETE FROM plugin_installs WHERE plugin=?').run(plugin)
    } else if (installed && ['pause', 'resume'].includes(action)) queue.suspend(action === 'pause')
    else if (installed && action === 'retry') {
      db.exec("UPDATE tasks SET state='queued' WHERE plugin='onepic.vision' AND state='failed'")
      queue.reconcile()
    } else return false
    return true
  }
  function batch({ scope, action }) {
    if (!enabled()) throw Object.assign(Error(), { status: 409 })
    const { clauses, args } = scopeFilter(mounts, scope)
    const where =
      ` FROM media WHERE parent IS NULL AND type GLOB 'image/*'
      AND NOT EXISTS(SELECT 1 FROM vision_jobs j WHERE j.id=media.id)` +
      clauses.map((c) => ' AND ' + c).join('')
    if (action === 'plan') return db.prepare('SELECT count(*) AS count' + where).get(...args)
    if (action !== 'start') throw Object.assign(Error(), { status: 400 })
    db.exec('BEGIN IMMEDIATE')
    let added
    try {
      added = db
        .prepare(
          'INSERT INTO vision_jobs(id,version,model) SELECT id,version,?' +
            where +
            ' ORDER BY -sortTime,name,id',
        )
        .run(model, ...args).changes
      db.exec(`INSERT OR IGNORE INTO tasks(plugin,id,state)
        SELECT 'onepic.vision',id,'queued' FROM vision_jobs WHERE embedding IS NULL; COMMIT`)
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
    queue.reconcile()
    return { added }
  }
  // Bounded top-k scan. Never load the whole library into the Node heap.
  const chunk = db.prepare(`SELECT rowid,id,version,embedding FROM vision_jobs
    WHERE rowid>? AND model=? AND embedding IS NOT NULL ORDER BY rowid LIMIT 128`)
  async function search(query, signal) {
    if (!enabled() || searching) throw Object.assign(Error(), { status: 409 })
    if (typeof query !== 'string' || !query.trim() || query.length > 256 || query.includes('\0'))
      throw Object.assign(Error(), { status: 400 })
    searching = true
    try {
      const embedding = vector(
        await workload.run('ocr', signal, () => ai.run('text', Buffer.from(query.trim()), signal)),
      )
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
        results.push({ id, version })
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
    reconcile() {
      db.exec(`DELETE FROM vision_jobs WHERE NOT EXISTS(
        SELECT 1 FROM media WHERE media.id=vision_jobs.id AND media.version=vision_jobs.version
        AND parent IS NULL AND type GLOB 'image/*')`)
      ready = true
      if (enabled()) queue.enable()
    },
    close() {
      closed = true
      queue.disable()
    },
  }
}
