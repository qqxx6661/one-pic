// A priority applies to the selected jobs at submission time. It is never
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
  const insert = db.prepare('INSERT INTO priority_batches(plugin,scope,kind) VALUES (?,?,?)')
  const find = db.prepare('SELECT * FROM priority_batches WHERE id=?')
  const remove = db.prepare('DELETE FROM priority_batches WHERE id=?')
  const list = db.prepare(`SELECT b.id,b.plugin,b.scope,b.kind,count(*) AS remaining,
    sum(t.state='running') AS active FROM tasks t JOIN priority_batches b ON b.id=t.priority
    WHERE t.priority>0 GROUP BY b.id ORDER BY b.id DESC`)
  return {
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
    change({ action, id }) {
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
