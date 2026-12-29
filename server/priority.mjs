const plugins = [
  'onepic.ocr',
  'onepic.vision',
  'onepic.video',
  'onepic.duplicates',
  'onepic.scenes',
  'onepic.faces',
]

// One policy for the NAS, independent of installed plugins and their pause flags.
// This SQLite connection is the sole writer. Reads in the scheduler stay in memory.
function queuePolicy(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS queue_policy (
    id INTEGER PRIMARY KEY CHECK(id=1), automatic INTEGER NOT NULL, ordering TEXT NOT NULL)`)
  const saved = db.prepare('SELECT * FROM queue_policy WHERE id=1').get()
  let automatic = saved ? !!saved.automatic : true
  let order = saved ? JSON.parse(saved.ordering) : plugins
  // Preserve 0.15 order. Newly available plugins start below existing queues.
  order = [...order.filter((id) => plugins.includes(id)), ...plugins.filter((id) => !order.includes(id))]
  const write = db.prepare('INSERT OR REPLACE INTO queue_policy VALUES(1,?,?)')
  return {
    get: () => ({ automatic, order: [...order] }),
    rank: (plugin) => (plugins.includes(plugin) ? order.length - order.indexOf(plugin) : 0),
    update(data) {
      const next = data.order
      if (data.action === 'automatic' && typeof data.enabled === 'boolean') {
        write.run(Number(data.enabled), JSON.stringify(order))
        automatic = data.enabled
      } else if (
        data.action === 'order' &&
        Array.isArray(next) &&
        next.length === plugins.length &&
        plugins.every((plugin) => next.includes(plugin))
      ) {
        write.run(Number(automatic), JSON.stringify(next))
        order = [...next]
      } else throw Object.assign(Error('Invalid queue policy'), { status: 400 })
    },
  }
}

// Within a plugin, a priority applies to the selected jobs at submission time. It is never
// inherited by future scans, replacement files or manually resumed failures.
export function priorities(db) {
  if (
    !db
      .prepare('PRAGMA table_info(tasks)')
      .all()
      .some((r) => r.name === 'priority')
  )
    db.exec('ALTER TABLE tasks ADD COLUMN priority INTEGER NOT NULL DEFAULT 0')
  db.exec(`CREATE TABLE IF NOT EXISTS priority_batches(
      id INTEGER PRIMARY KEY AUTOINCREMENT, plugin TEXT NOT NULL, scope TEXT NOT NULL, kind TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS task_order ON tasks(plugin,state,priority DESC);
    CREATE INDEX IF NOT EXISTS priority_tasks ON tasks(priority) WHERE priority>0;
    CREATE TRIGGER IF NOT EXISTS leave_priority AFTER UPDATE OF state ON tasks
    WHEN NEW.priority>0 AND NEW.state NOT IN ('queued','running') BEGIN
      UPDATE tasks SET priority=0 WHERE rowid=NEW.rowid;
    END;
    CREATE TRIGGER IF NOT EXISTS expire_batch AFTER UPDATE OF priority ON tasks
    WHEN OLD.priority>0 AND OLD.priority!=NEW.priority BEGIN
      DELETE FROM priority_batches WHERE id=OLD.priority AND NOT EXISTS
        (SELECT 1 FROM tasks WHERE priority>0 AND priority=OLD.priority);
    END;
    CREATE TRIGGER IF NOT EXISTS expire_deleted_batch AFTER DELETE ON tasks
    WHEN OLD.priority>0 BEGIN
      DELETE FROM priority_batches WHERE id=OLD.priority AND NOT EXISTS
        (SELECT 1 FROM tasks WHERE priority>0 AND priority=OLD.priority);
    END;`)
  const policy = queuePolicy(db)
  const insert = db.prepare('INSERT INTO priority_batches(plugin,scope,kind) VALUES (?,?,?)')
  const find = db.prepare('SELECT * FROM priority_batches WHERE id=?')
  const remove = db.prepare('DELETE FROM priority_batches WHERE id=?')
  const list = db.prepare(`SELECT b.id,b.plugin,b.scope,b.kind,count(*) AS remaining,
    sum(t.state='running') AS active FROM tasks t JOIN priority_batches b ON b.id=t.priority
    WHERE t.priority>0 GROUP BY b.id ORDER BY b.id DESC`)
  return {
    policy: policy.get,
    rank: policy.rank,
    list: () => list.all().map((r) => ({ ...r, scope: JSON.parse(r.scope) })),
    // Inside the same transaction as enqueue, before workers claim the new rows.
    mark(plugin, scope, kind, { where, args }) {
      const location = scope === 'all' ? 'all' : { mount: scope.mount, relative: scope.relative }
      const id = insert.run(plugin, JSON.stringify(location), kind).lastInsertRowid
      const n = db
        .prepare(
          `UPDATE tasks SET priority=? WHERE plugin=? AND state IN ('queued','running')
        AND id IN (SELECT id${where})`,
        )
        .run(id, plugin, ...args).changes
      if (!n) remove.run(id)
      return n
    },
    change(data) {
      const { action, id } = data
      if (action === 'order' || action === 'automatic') return policy.update(data)
      if (!Number.isSafeInteger(id) || id < 1 || !['top', 'normal'].includes(action))
        throw Object.assign(Error('Invalid action'), { status: 400 })
      const batch = find.get(id)
      if (!batch) throw Object.assign(Error('Expired batch'), { status: 409 })
      db.exec('BEGIN IMMEDIATE')
      try {
        const next = action === 'top' ? insert.run(batch.plugin, batch.scope, batch.kind).lastInsertRowid : 0
        db.prepare('UPDATE tasks SET priority=? WHERE priority>0 AND priority=?').run(next, id)
        db.exec('COMMIT')
      } catch (e) {
        db.exec('ROLLBACK')
        throw e
      }
    },
  }
}
