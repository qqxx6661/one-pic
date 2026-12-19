import { loadSampler } from './resources.mjs'

const MiB = 1024 ** 2
export function pacing({ host, container }) {
  const low = (memory, min) => memory && memory.total - memory.used < min * MiB
  if (low(host.memory, 384) || low(container.memory, 96)) return ['memory', 30000]
  if (host.cpu === null && container.cpu === null) return ['waiting', 15000]
  const cpu = Math.max(host.cpu ?? 0, container.cpu ?? 0)
  if (cpu >= 0.65) return ['busy', 30000]
  return cpu >= 0.3 ? ['slow', 12000] : ['idle', 3000]
}

// Scan a bounded slice of the time index per tick. Never enqueue a library's
// worth of work, and never move a cache hit to the front of the user's LRU.
export function prewarm(db, { busy, generate, sample = loadSampler(), schedule = setTimeout }) {
  db.exec('CREATE TABLE IF NOT EXISTS preview_auto(id INTEGER PRIMARY KEY)')
  let enabled = !!db.prepare('SELECT id FROM preview_auto WHERE id=1').get()
  const select = `SELECT id, version,-sortTime AS stamp,name,
    EXISTS(SELECT 1 FROM previews.frames f WHERE f.id=media.id AND f.version=media.version) AS cached
    FROM media WHERE parent IS NULL`
  const order = ' ORDER BY -sortTime,name,id LIMIT 64'
  const first = db.prepare(select + order)
  const next = db.prepare(select + ' AND -sortTime>=? AND (-sortTime,name,id)>(?,?,?)' + order)
  let timer,
    controller,
    state = 'off',
    ready = false
  let skipped = 0,
    generated = 0
  function cancel() {
    clearTimeout(timer)
    controller?.abort()
    state = 'off'
  }
  function reset(paused) {
    cancel()
    if (!enabled || paused || !ready) return
    controller = new AbortController()
    const { signal } = controller
    let cursor,
      rows = []
    skipped = generated = 0
    function later(reason, ms) {
      if (signal.aborted) return
      state = reason
      timer = schedule(() => tick().catch(() => later('waiting', 30000)), ms)
      timer?.unref?.()
    }
    async function tick() {
      if (signal.aborted) return
      const [mode, delay] = pacing(sample())
      if (!['idle', 'slow'].includes(mode)) return later(mode, delay)
      if (busy()) return later('foreground', delay)
      if (!rows.length) {
        const chunk = cursor ? next.all(cursor.stamp, cursor.stamp, cursor.name, cursor.id) : first.all()
        if (!chunk.length) {
          state = 'done'
          return
        }
        cursor = chunk.at(-1)
        rows = chunk.filter((row) => !row.cached)
        if (!rows.length) return later('checking', 250)
      }
      state = mode
      const row = rows[0]
      const result = await generate(row, signal)
      if (signal.aborted) return
      if (result.cache === 'bypass') {
        state = 'full'
        return
      }
      if (result.status === 503) return later('foreground', delay)
      if (result.cache === 'miss') generated++
      else if (!result.cache) skipped++
      rows.shift()
      later(mode, delay)
    }
    sample()
    later('waiting', 3000)
  }
  return {
    status: () => ({ enabled, state, skipped, generated }),
    set(value) {
      db.exec(value ? 'INSERT OR IGNORE INTO preview_auto VALUES(1)' : 'DELETE FROM preview_auto')
      enabled = value
    },
    reconcile(paused) {
      ready = true
      reset(paused)
    },
    reset,
    cancel,
  }
}
