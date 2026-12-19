import { sep } from 'node:path'
import { matchesScope, target } from './directories.mjs'

const validId = (s) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s)
function requireValid(ok, status = 400) {
  if (!ok) throw Object.assign(Error('Invalid recognition scope'), { status })
}

// Target by directory identity, never a browser-provided filesystem path. The
// same rule is revalidated on every scan, even when the mount name is unchanged.
export function scopeFilter(mounts, scope) {
  const clauses = []
  const args = []
  if (scope !== 'all') {
    requireValid(validId(scope?.mount) && validId(scope.token) && typeof scope.relative === 'string')
    const root = mounts.get(scope.mount)
    const prefix = target(root, scope) + sep
    requireValid(matchesScope(root, prefix), 403)
    clauses.push('mount=? AND instr(path,?)=1')
    args.push(root.id, prefix)
  }
  return { clauses, args }
}

// Names are internal constants. The browser supplies only a verified scope.
// Re-check both counts inside the write transaction before destructive actions.
export function indexRange(db, table, { where, args }) {
  const totals = db.prepare(
    'SELECT count(*) AS total, count((SELECT 1 FROM ' + table + ' j WHERE j.id=media.id)) AS stored' + where,
  )
  const stats = () => totals.get(...args)
  function remove(data) {
    const { total, stored } = stats()
    requireValid(
      data.confirm === data.action && data.stored === stored && data.total === total && stored > 0,
      409,
    )
    return db.prepare('DELETE FROM ' + table + ' WHERE id IN (SELECT id' + where + ')').run(...args).changes
  }
  return { stats, remove }
}

export function batchIndex(db, mounts, engine, queue, provider = () => engine.id) {
  db.exec(`CREATE TABLE IF NOT EXISTS ocr_automatic(
    id INTEGER PRIMARY KEY, rule TEXT NOT NULL
  )`)
  const get = db.prepare('SELECT rule FROM ocr_automatic WHERE id=1')
  const clear = db.prepare('DELETE FROM ocr_automatic')
  const rule = () => JSON.parse(get.get()?.rule ?? 'null')
  const pending = db.prepare(`INSERT INTO tasks(plugin,id,state)
    SELECT 'onepic.ocr',j.id,'queued' FROM ocr_jobs j
    WHERE NOT EXISTS(SELECT 1 FROM tasks t WHERE t.plugin='onepic.ocr' AND t.id=j.id)`)
  function select({ scope, kind, upgrade = false }, changesOnly, whole = false) {
    requireValid(kind === 'video' || (engine.photos && ['all', 'photo'].includes(kind)))
    const { clauses, args } = scopeFilter(mounts, scope)
    clauses.push('parent IS NULL')
    if (!whole && upgrade) {
      requireValid(upgrade === true && !changesOnly && kind === 'photo' && provider() !== engine.id)
      clauses.push(
        "EXISTS(SELECT 1 FROM ocr_jobs j JOIN tasks t ON t.id=j.id WHERE j.id=media.id AND j.engine=? AND t.plugin='onepic.ocr' AND t.state='complete')",
      )
      args.push(engine.id)
    } else if (!whole) clauses.push('NOT EXISTS(SELECT 1 FROM ocr_jobs j WHERE j.id=media.id)')
    if (changesOnly) clauses.push('id IN (SELECT id FROM staging)')
    if (kind === 'video') clauses.push("type GLOB 'video/*'")
    if (kind === 'photo') clauses.push("type GLOB 'image/*'")
    return { where: ' FROM media WHERE ' + clauses.join(' AND '), args }
  }
  function enqueue({ where, args }, id = provider()) {
    const added = db
      .prepare(
        'INSERT INTO ocr_jobs(id,bytes,modified,engine,stepMs) SELECT id,bytes,modified,?,?' +
          where +
          ' ORDER BY -sortTime,name,id',
      )
      .run(id, engine.stepMs, ...args).changes
    if (added) pending.run()
    return added
  }
  function apply(data) {
    const { action, scope, kind, auto, upgrade } = data
    if (action === 'disableAuto') {
      clear.run()
      return { added: 0 }
    }
    const managing = action === 'clear' || action === 'rebuild'
    requireValid(
      action === 'plan' ||
        (action === 'start' && typeof auto === 'boolean') ||
        (managing && !auto && !upgrade),
    )
    const whole = select(data, false, true)
    const range = indexRange(db, 'ocr_jobs', whole)
    const selection = select({ scope, kind, upgrade }, false)
    requireValid(!(upgrade && auto))
    if (action === 'plan') {
      const { count, videos } = db
        .prepare(
          "SELECT count(*) AS count, count(*) FILTER (WHERE type GLOB 'video/*') AS videos" + selection.where,
        )
        .get(...selection.args)
      const pendingCount = db
        .prepare(
          'SELECT count(*) AS n' +
            whole.where +
            " AND id IN (SELECT id FROM tasks WHERE plugin='onepic.ocr' AND state IN ('queued','running'))",
        )
        .get(...whole.args).n
      return {
        count,
        pending: pendingCount,
        videos,
        estimateBytes: (count - videos) * 24576,
        ...range.stats(),
      }
    }
    if (data.priority !== undefined)
      requireValid(typeof data.priority === 'boolean' && action === 'start' && !upgrade)
    db.exec('BEGIN IMMEDIATE')
    let added, removed, prioritized
    try {
      if (managing) {
        removed = range.remove(data)
        added = action === 'rebuild' ? enqueue(selection) : 0
      } else if (upgrade) {
        // Keep old hits searchable until the new photo result commits.
        db.exec('CREATE TEMP TABLE upgrading(id TEXT PRIMARY KEY)')
        db.prepare('INSERT INTO upgrading SELECT id' + selection.where).run(...selection.args)
        added = db.prepare('UPDATE ocr_jobs SET engine=? WHERE id IN upgrading').run(provider()).changes
        db.exec(
          "UPDATE tasks SET state='queued',done=0 WHERE plugin='onepic.ocr' AND id IN upgrading; DROP TABLE upgrading",
        )
      } else added = enqueue(selection)
      if (data.priority) prioritized = queue.prioritize(scope, kind, whole)
      if (auto) {
        const folder =
          scope === 'all' ? scope : { mount: scope.mount, relative: scope.relative, token: scope.token }
        db.prepare('INSERT OR REPLACE INTO ocr_automatic VALUES(1,?)').run(
          JSON.stringify({ scope: folder, kind, engine: provider() }),
        )
      }
      db.exec('COMMIT')
    } catch (err) {
      db.exec('ROLLBACK')
      throw err
    }
    queue.reconcile()
    return managing ? { added, removed } : data.priority ? { added, prioritized } : { added }
  }
  // Called inside the scan transaction, while staging still identifies new
  // and replaced files. A manually cleared result stays cleared on rescan.
  function onScan() {
    const saved = rule()
    if (!saved) return
    let selection
    try {
      requireValid(saved.engine === engine.id || saved.engine === provider())
      selection = select(saved, true)
    } catch {
      clear.run()
      return
    }
    enqueue(selection, saved.engine)
  }
  return { apply, onScan, rule, clear: () => clear.run() }
}
