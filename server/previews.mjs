import { builtin } from './utilities.mjs'
import { prewarm } from './prewarm.mjs'
import { renderFrame } from './preview-worker.mjs'

const MiB = 1024 * 1024
const maxJobs = 24

// The attached cache is disposable. Auto-vacuum returns space on eviction and
// clearing never rewrites library.sqlite or touches an original.
export function createPreviews(
  db,
  path,
  open,
  { limitMiB = 256, delayMs = 120, render = renderFrame, schedule },
  workload,
) {
  if (!Number.isInteger(limitMiB) || limitMiB < 1 || limitMiB > 4096)
    throw Error('Invalid ONEPIC_PREVIEW_CACHE_MB (1–4096)')
  if (!Number.isInteger(delayMs) || delayMs < 0 || delayMs > 5000)
    throw Error('Invalid ONEPIC_PREVIEW_DELAY_MS (0–5000)')
  db.prepare('ATTACH DATABASE ? AS previews').run(path)
  db.exec(`PRAGMA previews.auto_vacuum=FULL;
    PRAGMA previews.cache_size=-1024;
    PRAGMA previews.journal_mode=TRUNCATE;
    PRAGMA previews.synchronous=NORMAL;
    CREATE TABLE IF NOT EXISTS previews.frames(
      id TEXT NOT NULL, version TEXT NOT NULL, touched INTEGER NOT NULL,
      seconds REAL, jpeg BLOB NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS previews.by_file ON frames(id,version);
    CREATE INDEX IF NOT EXISTS previews.by_age ON frames(touched);
    CREATE TABLE IF NOT EXISTS preview_settings(id INTEGER PRIMARY KEY, paused INTEGER NOT NULL)`)
  const pageSize = db.prepare('PRAGMA previews.page_size').get().page_size
  const pages = db.prepare('PRAGMA previews.page_count')
  const bytes = () => pages.get().page_count * pageSize
  const limit = limitMiB * MiB
  const count = db.prepare('SELECT count(*) AS n FROM previews.frames')
  const oldest = db.prepare(`DELETE FROM previews.frames WHERE rowid IN
    (SELECT rowid FROM previews.frames ORDER BY touched LIMIT ?)`)
  function reserve(amount) {
    while (bytes() + amount > limit) {
      const excess = bytes() + amount - limit
      const batch = excess > MiB ? Math.max(8, Math.ceil((count.get().n * excess) / bytes())) : 8
      if (!oldest.run(batch).changes) break
    }
  }
  reserve(0)
  db.exec('PRAGMA previews.max_page_count=' + Math.floor(limit / pageSize))
  const lookup = db.prepare('SELECT jpeg,seconds,touched FROM previews.frames WHERE id=? AND version=?')
  const touch = db.prepare('UPDATE previews.frames SET touched=? WHERE id=? AND version=?')
  const insert = db.prepare('INSERT OR REPLACE INTO previews.frames VALUES(?,?,?,?,?)')
  const prune = db.prepare(`DELETE FROM previews.frames WHERE rowid IN (
    SELECT f.rowid FROM previews.frames AS f INDEXED BY by_file
    WHERE NOT EXISTS (SELECT 1 FROM media m WHERE m.id=f.id AND m.version=f.version))`)
  const forget = db.prepare('DELETE FROM previews.frames WHERE id=?')
  const failed = new Map()
  const jobs = new Map()
  let paused = !!db.prepare('SELECT paused FROM preview_settings WHERE id=1').get()?.paused
  let running = 0
  let closed = false

  const plugin = builtin(db, 'onepic.thumbnails', true)
  const warmer = prewarm(db, {
    workload,
    schedule,
    // Yield only to foreground browsing/detail activity, never to background AI queues.
    busy: () => !!running || jobs.size > 0 || !!workload.foregroundBusy?.(),
    generate: ({ id, version }, signal) => read(id, version, signal, 'thumb', true),
  })
  function status() {
    return {
      installed: plugin.installed,
      paused,
      auto: warmer.status(),
      limit,
      bytes: bytes(),
      count: count.get().n,
      running: !!running,
      queued: [...jobs.values()].filter((job) => !job.started).length,
    }
  }

  // A cache hit still needs the current mount, path, inode and version.
  const source = (id, version) => open(id, version).catch(() => null)
  function accepts(file, kind) {
    if (kind === 'videoVision' || kind === 'scene') return !file.paired && file.type.startsWith('video/')
    if (kind === 'motion') return file.paired && file.type.startsWith('video/')
    if (kind === 'display') return file.type === 'image/heic' || file.type === 'image/heif'
    return kind === 'thumb'
  }
  async function generate(job) {
    const {
      id,
      version,
      key,
      controller: { signal },
    } = job
    const file = await source(id, version)
    if (!file) return { status: 404 }
    let frame
    try {
      if (signal.aborted) return { status: 204 }
      if (!accepts(file, job.kind)) return { status: 404 }
      frame = await render(file, signal, job.kind, job.atMs).catch(() => null)
    } finally {
      await file.handle.close()
    }
    if (signal.aborted) return { status: 204 }
    if (!frame || frame.eof) {
      // Broken or exceptionally large inputs shouldn't loop on every scroll.
      if (failed.size >= 256) failed.delete(failed.keys().next().value)
      failed.set(key, Date.now() + 10 * 60_000)
      return { status: 422 }
    }
    const current = await source(id, version)
    if (!current) return { status: 404 }
    await current.handle.close()
    if (!accepts(current, job.kind)) return { status: 404 }
    if (job.kind !== 'thumb') return { ...frame, cache: 'transient' }
    if (signal.aborted) return { status: 204 }
    try {
      if (workload.plan().diskLow) return { ...frame, cache: 'bypass' }
      const space = frame.jpeg.length + 6 * pageSize
      if (job.background && bytes() + space > limit) return { cache: 'bypass' }
      reserve(space)
      insert.run(id, version, Date.now(), frame.seconds, frame.jpeg)
    } catch {
      // A full cache volume must not prevent viewing a successfully decoded frame.
      return { ...frame, cache: 'bypass' }
    }
    return { ...frame, cache: 'miss' }
  }

  function dispatch(job) {
    const kind = job.kind === 'thumb' ? (job.background ? 'prewarm' : 'preview') : 'detail'
    workload
      .run(kind, job.controller.signal, async () => {
        job.started = true
        running++
        try {
          return await generate(job)
        } finally {
          running--
        }
      })
      .catch(() => ({ status: 503 }))
      .then((result) => {
        if (jobs.get(job.key) === job) jobs.delete(job.key)
        job.resolve(result)
      })
  }

  function cancel(job) {
    jobs.delete(job.key)
    job.controller.abort()
    job.resolve({ status: 204 })
  }

  async function read(id, version, signal, kind = 'thumb', background = false, atMs = 0) {
    const file = await source(id, version)
    if (!file) return { status: 404 }
    await file.handle.close()
    if (closed || signal.aborted || (kind === 'thumb' && !plugin.installed)) return { status: 204 }
    if (!accepts(file, kind)) return { status: 404 }
    const hit = kind === 'thumb' && lookup.get(id, version)
    if (hit) {
      // Avoid a database write on every view.
      if (!background && !workload.plan().diskLow && Date.now() - hit.touched > 3600_000) {
        try {
          touch.run(Date.now(), id, version)
        } catch {
          // Old entries may be evicted sooner when the volume is full.
        }
      }
      return { ...hit, cache: 'hit' }
    }
    if (paused && kind === 'thumb') return { status: 204 }
    const key = kind + id + version + '/' + atMs
    if (failed.get(key) > Date.now()) return { status: 422 }
    failed.delete(key)
    let job = jobs.get(key)
    if (background && (running || jobs.size)) return { status: 503 }
    if (!job) {
      if (jobs.size >= maxJobs + (kind === 'thumb' ? 0 : 1)) return { status: 503 }
      job = {
        key,
        id,
        version,
        kind,
        background,
        atMs,
        users: 0,
        controller: new AbortController(),
        ...Promise.withResolvers(),
      }
      jobs.set(key, job)
      dispatch(job)
    }
    if (!background) job.background = false
    job.users++
    const release = () => {
      if (--job.users === 0 && jobs.get(key) === job) cancel(job)
    }
    signal.addEventListener('abort', release, { once: true })
    try {
      return await job.promise
    } finally {
      signal.removeEventListener('abort', release)
    }
  }

  return {
    read,
    status,
    get mode() {
      return !plugin.installed ? 'off' : paused ? 'paused' : warmer.status().enabled ? 'idle' : 'demand'
    },
    get installed() {
      return plugin.installed
    },
    control(action, discard = false) {
      if (action === 'install' || action === 'uninstall') {
        plugin.set(action === 'install')
        if (!plugin.installed) {
          warmer.set(false)
          for (const job of jobs.values()) if (job.kind === 'thumb') cancel(job)
          if (discard === true) {
            failed.clear()
            db.exec('DELETE FROM previews.frames')
          }
        }
        warmer.reset(!plugin.installed || paused)
        return status()
      }
      if (!plugin.installed && action !== 'clear') return null
      if (action === 'pause' || action === 'resume') {
        const value = action === 'pause'
        db.prepare('INSERT OR REPLACE INTO preview_settings VALUES (1,?)').run(Number(value))
        paused = value
      } else if (action === 'auto' || action === 'demand' || action === 'clear') {
        warmer.set(action === 'auto')
      } else return null
      warmer.reset(paused)
      if (paused || action === 'clear') {
        for (const job of jobs.values()) if (job.kind === 'thumb') cancel(job)
      }
      if (action === 'clear') {
        failed.clear()
        db.exec('DELETE FROM previews.frames')
      }
      return status()
    },
    reconcile() {
      prune.run()
      warmer.reconcile(!plugin.installed || paused)
    },
    remove(id) {
      forget.run(id)
      for (const job of jobs.values()) if (job.id === id) cancel(job)
    },
    close() {
      closed = true
      warmer.cancel()
      for (const job of jobs.values()) cancel(job)
    },
  }
}
