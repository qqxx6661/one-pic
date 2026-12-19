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
  function select({ scope, kind, upgrade = false }, changesOnly) {
    requireValid(kind === 'video' || (engine.photos && ['all', 'photo'].includes(kind)))
    const { clauses, args } = scopeFilter(mounts, scope)
    clauses.push('parent IS NULL')
    if (upgrade) {
      requireValid(upgrade === true && !changesOnly && kind === 'photo' && provider() !== engine.id)
      clauses.push(
        "EXISTS(SELECT 1 FROM ocr_jobs j JOIN tasks t ON t.id=j.id WHERE j.id=media.id AND j.engine=? AND t.plugin='onepic.ocr' AND t.state='complete')",
      )
      args.push(engine.id)
    } else clauses.push('NOT EXISTS(SELECT 1 FROM ocr_jobs j WHERE j.id=media.id)')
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
  function apply({ action, scope, kind, auto, upgrade }) {
    if (action === 'disableAuto') {
      clear.run()
      return { added: 0 }
    }
    requireValid(action === 'plan' || (action === 'start' && typeof auto === 'boolean'))
    const selection = select({ scope, kind, upgrade }, false)
    requireValid(!(upgrade && auto))
    if (action === 'plan')
      return db.prepare('SELECT count(*) AS count' + selection.where).get(...selection.args)
    db.exec('BEGIN IMMEDIATE')
    let added
    try {
      if (upgrade) {
        // Keep old hits searchable until the new photo result commits.
        db.exec('CREATE TEMP TABLE upgrading(id TEXT PRIMARY KEY)')
        db.prepare('INSERT INTO upgrading SELECT id' + selection.where).run(...selection.args)
        added = db.prepare('UPDATE ocr_jobs SET engine=? WHERE id IN upgrading').run(provider()).changes
        db.exec(
          "UPDATE tasks SET state='queued',done=0 WHERE plugin='onepic.ocr' AND id IN upgrading; DROP TABLE upgrading",
        )
      } else added = enqueue(selection)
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
    return { added }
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
