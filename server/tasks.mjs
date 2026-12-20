// One SQLite owner per service. Only trusted host adapters get a lease, never a
// database handle or permission to run a write supplied by a remote worker.
import { failureCode, pace } from './diagnostics.mjs'
import { priorities } from './priority.mjs'
import { randomUUID } from 'node:crypto'

export function taskRegistry(db, now = Date.now) {
  db.exec(`CREATE TABLE IF NOT EXISTS plugin_settings(
    plugin TEXT PRIMARY KEY, suspended INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS tasks(
    plugin TEXT NOT NULL, id TEXT NOT NULL, state TEXT NOT NULL,
    done INTEGER NOT NULL DEFAULT 0, lease TEXT, deadline INTEGER, worker TEXT,
    PRIMARY KEY(plugin,id));
    CREATE INDEX IF NOT EXISTS pending_tasks ON tasks(plugin,state);
    UPDATE tasks SET state='queued',lease=NULL,deadline=NULL,worker=NULL WHERE state='running';`)
  if (
    !db
      .prepare('PRAGMA table_info(tasks)')
      .all()
      .some((c) => c.name === 'failure')
  )
    db.exec('ALTER TABLE tasks ADD COLUMN failure TEXT')
  db.exec(`CREATE TRIGGER IF NOT EXISTS clear_failure AFTER UPDATE OF state ON tasks
    WHEN NEW.failure IS NOT NULL AND NEW.state!='failed' BEGIN
      UPDATE tasks SET failure=NULL WHERE rowid=NEW.rowid;
    END;`)
  const priority = priorities(db)
  const higher = db.prepare("SELECT 1 FROM tasks WHERE plugin=? AND state='queued' AND priority>? LIMIT 1")
  const channels = new Map()
  const next = db.prepare(`UPDATE tasks SET state='running',lease=?,deadline=?,worker=?
    WHERE rowid=(SELECT rowid FROM tasks WHERE plugin=? AND state='queued' ORDER BY priority DESC,rowid LIMIT 1)
    AND state='queued' RETURNING id,done`)
  const read = db.prepare('SELECT * FROM tasks WHERE plugin=? AND id=?')
  const start = db.prepare(`INSERT INTO tasks(plugin,id,state) VALUES (?,?,'queued')
    ON CONFLICT(plugin,id) DO UPDATE SET state='queued' WHERE state IN ('failed','paused')`)
  const change = db.prepare(`UPDATE tasks SET state=?,failure=?,lease=NULL,deadline=NULL,worker=NULL
    WHERE plugin=? AND id=? AND state IN ('queued','running')`)
  const renew = db.prepare(`UPDATE tasks SET deadline=?,done=done+? WHERE lease=? AND plugin=? AND id=?
    AND done=? AND state='running' AND deadline>?`)
  let closed = false
  function register({ id: plugin, apiVersion, provides, timeoutMs = 120000 }) {
    if (
      closed ||
      apiVersion !== 1 ||
      typeof plugin !== 'string' ||
      !/^[a-z][a-z0-9.-]+$/.test(plugin) ||
      typeof provides !== 'string' ||
      !provides ||
      channels.has(plugin) ||
      !Number.isSafeInteger(timeoutMs) ||
      timeoutMs < 1 ||
      timeoutMs > 3600000
    )
      throw Error('Invalid or duplicate plugin')
    const workers = new Map()
    let enabled = false
    let suspended = !!db.prepare('SELECT suspended FROM plugin_settings WHERE plugin=?').get(plugin)
      ?.suspended
    const speed = pace(now)
    function release(slot, state, failure = null) {
      const active = slot.active
      if (!active) return
      slot.active = null
      clearTimeout(active.timer)
      if (!closed && read.get(plugin, active.id)?.lease === active.token) {
        change.run(state, failure, plugin, active.id)
        if (state === 'complete') speed.complete()
      }
      active.controller.abort()
    }
    function disconnect(slot) {
      if (workers.get(slot.name) !== slot) return
      workers.delete(slot.name)
      release(slot, 'queued')
      schedule()
    }
    // A lost connection is transient. Only a user's pause goes into SQLite.
    let waiting = false,
      retryTimer,
      generation = 0
    function waitFor(probe, delay = 5000) {
      if (closed || !enabled || waiting) return
      speed.reset()
      waiting = true
      const id = ++generation
      for (const slot of workers.values()) release(slot, 'queued')
      if (!probe) return
      async function retry() {
        let online
        try {
          online = await probe()
        } catch {
          online = false
        }
        if (closed || !enabled || id !== generation) return
        if (!online) retryTimer = setTimeout(retry, delay).unref()
        else {
          waiting = false
          schedule()
        }
      }
      retryTimer = setTimeout(retry, delay).unref()
    }
    function schedule() {
      if (!enabled || closed || suspended || waiting) return
      for (const slot of workers.values()) {
        if (slot.active || (slot.available && !slot.available())) continue
        const token = randomUUID()
        const row = next.get(token, now() + timeoutMs, slot.name, plugin)
        if (!row) {
          if (![...workers.values()].some((w) => w.active)) speed.reset()
          break
        }
        speed.start()
        const { id } = row
        const active = { id, token, controller: new AbortController() }
        slot.active = active
        function valid() {
          if (slot.active !== active || closed) return false
          const task = read.get(plugin, id)
          if (task?.lease !== token) return false
          if (task.deadline <= now()) {
            disconnect(slot)
            return false
          }
          return true
        }
        // A timed out worker must explicitly reconnect before claiming again.
        function expire() {
          if (!valid()) return
          active.timer = setTimeout(expire, Math.max(1, read.get(plugin, id).deadline - now()))
          active.timer.unref()
        }
        active.timer = setTimeout(expire, timeoutMs)
        active.timer.unref()
        function commit(done, save) {
          if (!valid()) return false
          const time = now()
          db.exec('BEGIN IMMEDIATE')
          try {
            const updated = renew.run(time + timeoutMs, save ? 1 : 0, token, plugin, id, done, time).changes
            if (updated && save) {
              const result = save()
              if (result?.then) throw Error('Checkpoints must be synchronous')
            }
            db.exec('COMMIT')
            return !!updated
          } catch (error) {
            db.exec('ROLLBACK')
            throw error
          }
        }
        const lease = {
          ...row,
          signal: active.controller.signal,
          valid,
          // Rank plugins globally, compare batch ids only for jobs in this plugin.
          rank: () => priority.rank(plugin),
          yieldIfNeeded() {
            if (!valid() || !higher.get(plugin, read.get(plugin, id)?.priority ?? 0)) return false
            release(slot, 'queued')
            return true
          },
          heartbeat: (done) => commit(done),
          checkpoint: (done, save) => commit(done, save),
        }
        async function execute() {
          let state = 'failed',
            failure = null
          try {
            if (valid()) {
              await slot.run(lease)
              state = 'complete'
            }
          } catch (error) {
            failure = failureCode(error)
          } finally {
            if (valid()) release(slot, state, failure)
            if (!closed) setImmediate(schedule)
          }
        }
        void execute()
      }
    }
    function reconcile() {
      for (const slot of workers.values())
        if (slot.active && read.get(plugin, slot.active.id)?.lease !== slot.active.token)
          release(slot, 'queued')
      schedule()
    }
    const api = {
      pace: speed.read,
      get enabled() {
        return enabled
      },
      prioritize: (scope, kind, selection) => priority.mark(plugin, scope, kind, selection),
      connect(name, run, available) {
        if (
          closed ||
          !name ||
          workers.has(name) ||
          typeof run !== 'function' ||
          (available !== undefined && typeof available !== 'function')
        )
          throw Error('Invalid or duplicate worker')
        const slot = { name, run, available, active: null }
        workers.set(name, slot)
        schedule()
        return () => disconnect(slot)
      },
      waitFor,
      get waiting() {
        return waiting
      },
      get suspended() {
        return suspended
      },
      suspend(value) {
        if (typeof value !== 'boolean' || closed) throw Error('Invalid plugin state')
        db.prepare('INSERT OR REPLACE INTO plugin_settings VALUES (?,?)').run(plugin, Number(value))
        if (value) speed.reset()
        suspended = value
        if (suspended) for (const slot of workers.values()) release(slot, 'queued')
        else schedule()
      },
      enable() {
        enabled = true
        reconcile()
      },
      disable() {
        speed.reset()
        enabled = false
        waiting = false
        generation++
        clearTimeout(retryTimer)
        for (const slot of workers.values()) release(slot, 'queued')
      },
      reconcile,
      enqueue(id) {
        start.run(plugin, id)
        schedule()
      },
      pause(id) {
        const ok = change.run('paused', null, plugin, id).changes
        reconcile()
        return !!ok
      },
      cancel(id) {
        db.prepare('DELETE FROM tasks WHERE plugin=? AND id=?').run(plugin, id)
        reconcile()
      },
      status(id) {
        return read.get(plugin, id)
      },
    }
    channels.set(plugin, api)
    return api
  }
  return {
    register,
    priority,
    failures({ plugin, action, id, offset = 0 }, describe) {
      const channel = channels.get(plugin)
      if (
        !channel ||
        !['list', 'retry', 'retryAll'].includes(action) ||
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        (action === 'retry' ? typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id) : id !== undefined)
      )
        throw Object.assign(Error('Invalid failure request'), { status: 400 })
      if (action === 'list') {
        const rows = db
          .prepare(
            `SELECT id, failure FROM tasks WHERE plugin=? AND state='failed'
          ORDER BY rowid LIMIT 11 OFFSET ?`,
          )
          .all(plugin, offset)
        return {
          more: rows.length > 10,
          items: rows.slice(0, 10).flatMap((row) => {
            const media = describe(row.id)
            return media
              ? [
                  {
                    id: row.id,
                    cause: row.failure ?? 'legacy',
                    folder: media.folder,
                    name: media.relativeName,
                  },
                ]
              : []
          }),
        }
      }
      if (!channel.enabled) throw Object.assign(Error('Queue unavailable'), { status: 409 })
      const added = db
        .prepare(
          `UPDATE tasks SET state='queued' WHERE plugin=? AND state='failed'` +
            (action === 'retry' ? ' AND id=?' : ''),
        )
        .run(plugin, ...(id ? [id] : [])).changes
      if (added) channel.reconcile()
      return { added }
    },
    close() {
      closed = true
      for (const api of channels.values()) api.disable()
    },
  }
}
