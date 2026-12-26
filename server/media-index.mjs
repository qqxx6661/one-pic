import { indexRange, scopeFilter } from './ocr-batch.mjs'

// Trusted plugin descriptors supply the table name, never a client. Photo
// comparisons and both embedding indexes share the same admission rules.
export function mediaIndex(
  db,
  mounts,
  queue,
  { plugin, table, model, isVideo = false, available = true, estimateBytes, extra = () => ({}) },
) {
  const type = isVideo ? 'video' : 'image'
  const counts = db.prepare(`SELECT state,count(*) AS n FROM tasks WHERE plugin='${plugin}' GROUP BY state`)
  const eligibleCount = db.prepare(
    `SELECT count(*) AS n FROM media WHERE parent IS NULL AND type GLOB '${type}/*'`,
  )
  let installed = !!db.prepare('SELECT 1 FROM plugin_installs WHERE plugin=? AND engine=?').get(plugin, model)
  let ready = false,
    closed = false
  const enabled = () => available && installed && ready && !closed

  function status() {
    const totals = Object.fromEntries(counts.all().map((r) => [r.state, r.n]))
    const eligible = eligibleCount.get().n
    const complete = totals.complete ?? 0
    const queued = totals.queued ?? 0
    const running = totals.running ?? 0
    const failed = totals.failed ?? 0
    const paused = totals.paused ?? 0
    const tracked = complete + queued + running + failed + paused
    return {
      installed,
      ...(installed ? extra() : {}),
      suspended: queue.suspended,
      waiting: queue.waiting,
      counts: totals,
      coverage: {
        eligible,
        complete,
        queued,
        running,
        failed,
        unindexed: Math.max(0, eligible - tracked),
      },
      pace: queue.pace(totals),
    }
  }
  function configure(action, discard = false) {
    if (!available || !ready) return false
    if (action === 'install') {
      db.prepare('INSERT OR REPLACE INTO plugin_installs VALUES (?,?)').run(plugin, model)
      installed = true
      queue.enable()
    } else if (action === 'uninstall' && installed) {
      db.exec('BEGIN IMMEDIATE')
      try {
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
      ` FROM media WHERE parent IS NULL AND type GLOB '${type}/*'` + clauses.map((c) => ' AND ' + c).join('')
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
  function onScan(automatic) {
    stale.run()
    if (installed && automatic) enqueue(select('all'), true)
  }
  function batch(data) {
    if (!enabled()) throw Object.assign(Error(), { status: 409 })
    const { scope, action, auto = false } = data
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
      return { total, stored, count, pending, estimateBytes: isVideo ? null : count * estimateBytes }
    }
    const managing = action === 'clear' || action === 'rebuild'
    if (auto !== false || (action !== 'start' && !managing)) throw Object.assign(Error(), { status: 400 })
    if (data.priority !== undefined && (action !== 'start' || typeof data.priority !== 'boolean'))
      throw Object.assign(Error(), { status: 400 })
    db.exec('BEGIN IMMEDIATE')
    let added, removed, prioritized
    try {
      if (managing) removed = range.remove(data)
      added = action === 'clear' ? 0 : enqueue(selection)
      if (data.priority) prioritized = queue.prioritize(scope, isVideo ? 'video' : 'photo', selection)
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
