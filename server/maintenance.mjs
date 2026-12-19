import { statfsSync } from 'node:fs'
import { dirname } from 'node:path'

// Check the database volume, never the read-only originals. This path is also
// called while admitting a frame, so cache the local filesystem sample.
export function spaceGuard(database, { reserveMiB = 512, measure = statfsSync, clock = Date.now } = {}) {
  if (!Number.isSafeInteger(reserveMiB) || reserveMiB < 32 || reserveMiB > 1048576)
    throw Error('Invalid ONEPIC_RESERVE_MB')
  const reserve = reserveMiB * 1024 ** 2
  let next = 0,
    low = false
  function diskLow() {
    const now = clock()
    if (database !== ':memory:' && now >= next) {
      next = now + 5000
      try {
        const { bavail, bsize } = measure(dirname(database))
        low = !(bavail * bsize > reserve)
      } catch {
        low = true
      }
    }
    return low
  }
  return { reserve, diskLow }
}

// Schedule from completion, not from start. A long directory walk never
// builds a backlog of scans. The normal library lock serializes mutations.
export function maintenance(db, space, scan, { timer = setTimeout, clock = Date.now } = {}, warm = false) {
  db.exec('CREATE TABLE IF NOT EXISTS scan_schedule(id INTEGER PRIMARY KEY, minutes INTEGER NOT NULL)')
  let minutes = db.prepare('SELECT minutes FROM scan_schedule WHERE id=1').get()?.minutes ?? 0
  let handle,
    next = null,
    last = null,
    state = 'idle',
    stopped = false,
    running = false
  let resume =
    warm ||
    !!db
      .prepare(
        `SELECT 1 FROM tasks t JOIN plugin_installs i ON i.plugin=t.plugin
    LEFT JOIN plugin_settings p ON t.plugin=p.plugin
    WHERE t.state='queued' AND coalesce(p.suspended,0)=0 LIMIT 1`,
      )
      .get()
  function schedule(ms) {
    clearTimeout(handle)
    next = null
    if (stopped || running || (!minutes && !resume)) return
    next = clock() + ms
    handle = timer(tick, ms)
    handle?.unref?.()
  }
  async function tick() {
    if (stopped || running || (!minutes && !resume)) return
    next = null
    if (space.diskLow()) {
      state = 'disk'
      schedule(30000)
      return
    }
    running = true
    state = 'scanning'
    try {
      await scan(() => !stopped && (minutes > 0 || resume))
      last = clock()
      state = 'idle'
      resume = false
    } catch {
      state = 'failed'
    } finally {
      running = false
      schedule(resume ? 60000 : minutes * 60000)
    }
  }
  schedule(resume ? 3000 : minutes * 60000)
  return {
    status: () => ({ minutes, last, next, state, reserve: space.reserve }),
    prepared() {
      if (!resume) return
      resume = false
      if (!running) state = 'idle'
      schedule(minutes * 60000)
    },
    set(value) {
      if (![0, 15, 60, 360, 1440].includes(value)) return false
      db.prepare('INSERT OR REPLACE INTO scan_schedule VALUES(1,?)').run(value)
      minutes = value
      if (!running) state = 'idle'
      schedule(resume ? 3000 : minutes * 60000)
      return true
    },
    close() {
      stopped = true
      clearTimeout(handle)
    },
  }
}
