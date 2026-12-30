import { loadSampler } from './resources.mjs'

const MiB = 1024 ** 2
const free = (memory) => (memory ? (memory.total - memory.used) / MiB : null)

// Docker remains the hard ceiling. Leave room for the JS heap, SQLite, and
// file buffers, then budget a full decoder working set per parallel job.
export function workloadPlan({ host, container }, mode = 'auto', scanMs = 50, previewMs = 120) {
  const available = free(host.memory)
  const remaining = free(container.memory)
  const reserve = Math.min(1024, Math.max(384, ((host.memory?.total ?? 0) / MiB) * 0.1))
  const memory = (available !== null && available < reserve) || (remaining !== null && remaining < 96)
  const measured = host.cpu != null || container.cpu != null
  // A busy worker may use its full quota on an otherwise idle NAS. Subtract
  // its CPU share only from host load, never from the quota check.
  const ours = host.cores && container.cpuCores != null ? container.cpuCores / host.cores : 0
  const outside = Math.max(0, (host.cpu ?? 0) - ours)
  const busy = outside >= 0.75 || (host.cpu ?? 0) >= 0.9
  const tight = (available !== null && available < reserve + 384) || (remaining !== null && remaining < 160)
  // Explicitly unlimited cgroups can use host headroom. Missing
  // counters and shared parent cgroups are not equivalent to unlimited.
  const quota = container.unlimitedCpu ? host.cores : container.cores
  const ram = container.unlimitedMemory ? host.memory : container.memory
  const trusted =
    (container.isolated || container.desktop) &&
    quota &&
    ram &&
    host.cores &&
    host.memory &&
    host.cpu != null &&
    (container.unlimitedCpu ? container.cpuCores != null : container.cpu != null)
  const capacity = trusted
    ? Math.max(
        1,
        Math.floor(
          Math.min(
            3,
            quota,
            container.parallelism ?? host.cores,
            host.cores * (1 - outside) - (mode === 'full' ? 0 : 1),
            (ram.total / MiB - 128) / 192,
            (available - reserve) / 192,
            (remaining ?? available) / 160,
          ),
        ),
      )
    : 1
  let state = 'normal'
  if (memory) state = 'memory'
  else if (mode === 'full' && trusted && !tight && outside < 0.75) state = 'full'
  else if (busy) state = 'busy'
  else if (mode === 'eco') state = 'eco'
  else if (!measured) state = 'waiting'
  else if (tight || outside >= 0.5) state = 'limited'
  else if (!trusted) state = 'fallback'
  else if (capacity > 1) state = 'fast'
  const slots = state === 'fast' || state === 'full' ? capacity : 1
  const factor = {
    full: 0,
    memory: 4,
    busy: 3,
    eco: 1,
    waiting: 1,
    limited: 1.5,
    fallback: 0.75,
    normal: 0.5,
    fast: 0.1,
  }[state]
  const delay = (ms) => Math.min(5000, Math.round(ms * factor))
  // Background covers remain opt-in. They yield first under contention.
  const load = Math.max(host.cpu ?? 0, container.cpu ?? 0)
  let warm
  if (memory) warm = ['memory', 30000]
  else if (!measured) warm = ['waiting', 15000]
  else if (state === 'full') warm = ['idle', 100]
  else if (load >= 0.65 || tight) warm = ['busy', 30000]
  else if (load >= 0.3) warm = ['slow', state === 'fast' ? 600 : 12000]
  else warm = ['idle', state === 'fast' ? 300 : state === 'normal' ? 1200 : 3000]
  return {
    mode,
    state,
    slots,
    scanMs: delay(scanMs),
    previewMs: delay(previewMs),
    // Leave a short gap for the next item of a running model batch.
    ocrMs: state === 'full' ? 25 : Math.round(350 * factor),
    warm,
  }
}

// One admission queue per library, shared by OCR and all preview kinds.
// A reduction affects the next admission, never interrupts a media write.
export function createWorkload(
  db,
  { diskLow = () => false, sample = loadSampler(), scanMs, previewMs, clock = () => performance.now() } = {},
) {
  db.exec('CREATE TABLE IF NOT EXISTS resource_settings(id INTEGER PRIMARY KEY, mode TEXT NOT NULL)')
  let mode = db.prepare('SELECT mode FROM resource_settings WHERE id=1').get()?.mode ?? 'auto'
  let slots = 1,
    increaseAfter = clock() + 1500
  let active = 0,
    foregroundActive = 0,
    peak = 0,
    timer,
    closed = false
  const pending = []
  let hold = null
  const last = { preview: -Infinity, ocr: -Infinity }
  sample()
  // One CPU model fits in the companion. Keep it resident for a small batch,
  // but yield to lookups immediately and to the other queue after a bounded turn.
  const grouped = (kind) => kind === 'enhanced' || kind === 'vision'
  const localTask = (kind) => kind === 'ocr' || kind === 'duplicates' || kind === 'scenes'
  const usesModel = (kind) => grouped(kind) || kind === 'query'
  const isForeground = (kind) => kind === 'detail' || kind === 'query' || kind === 'preview'
  let preferredRun = 0
  let previewStreak = 0
  let modelBusy = false,
    recent,
    streak = 0,
    since = 0
  function plan() {
    const next = workloadPlan(sample(), mode, scanMs, previewMs)
    const now = clock()
    if (next.slots < slots) {
      slots = next.slots
      increaseAfter = now + 3000
    } else if (next.slots > slots && now >= increaseAfter) {
      slots++
      increaseAfter = now + 1500
    }
    const low = diskLow()
    return { ...next, slots, diskLow: low, warm: low ? ['disk', 30000] : next.warm }
  }
  function pump() {
    clearTimeout(timer)
    if (closed || !pending.length) return
    const target = plan()
    hold = target.diskLow ? 'disk' : target.state === 'memory' ? 'memory' : null
    const now = clock()
    let wait = 2000
    // A waiting video must still renew its lease under memory pressure.
    for (const item of [...pending]) {
      if (item.renew && now - item.beat >= 20000) {
        item.beat = now
        try {
          if (item.renew() === false) throw Error('Lease expired')
        } catch (error) {
          // Expiration can also synchronously abort and remove this item.
          const index = pending.indexOf(item)
          if (index >= 0) {
            pending.splice(index, 1)
            item.detach()
            item.reject(error)
          }
        }
      }
    }
    while (active < target.slots && pending.length) {
      // Re-read priorities when a slot opens: users can reorder work that
      // is already waiting. Periodically give regular work a turn.
      const ranks = pending.map((item) => item.rank?.() ?? 0)
      // Age the background class as a whole against thumbnails. Aging one
      // plugin alone would silently override an explicit change in rank.
      const aged = pending.some(
        ({ kind, since }) => (localTask(kind) || (grouped(kind) && !modelBusy)) && now - since > 2000,
      )
      let best = -1,
        priority = Infinity
      for (const [i, item] of pending.entries()) {
        const { kind } = item
        if (usesModel(kind) && modelBusy) continue
        const background = localTask(kind) || grouped(kind)
        if ((background || kind === 'prewarm' || kind === 'query') && target.state === 'memory') continue
        if ((background || kind === 'prewarm') && target.diskLow) continue
        const delay = background
          ? last.ocr + target.ocrMs - now
          : kind === 'preview' || kind === 'prewarm'
            ? last.preview + Math.min(target.previewMs, 60) - now
            : 0
        if (delay > 0) {
          wait = Math.min(wait, delay)
          continue
        }
        // Always prioritize interactive detail views and searches (0), then
        // browsing thumbnails (1), then background thumbnail prewarm (2) ahead
        // of all background AI plugin queues (3). Only yield one fair-share turn
        // from foreground previews to aged background jobs after 6 consecutive
        // interactive thumbnails; prewarm always stays strictly ahead of AI so
        // tens of thousands of queued AI tasks never starve album covers.
        const rank = ranks[i]
        const fairTurn = aged && previewStreak >= 6
        const score =
          kind === 'detail' || kind === 'query'
            ? 0
            : kind === 'preview'
              ? fairTurn
                ? 2
                : 1
              : kind === 'prewarm'
                ? 2
                : background
                  ? fairTurn
                    ? 1
                    : 3
                  : 2
        if (grouped(kind) && recent) {
          const rotate = streak >= 12 || now - since >= 15000
          const other = pending.some((p, j) => ranks[j] === rank && grouped(p.kind) && p.kind !== kind)
          if (other && (kind === recent) === rotate) continue
        }
        if (score < priority || (score === priority && preferredRun < 12 && rank > ranks[best])) {
          best = i
          priority = score
        }
      }
      if (best === -1) break
      const [item] = pending.splice(best, 1)
      item.detach()
      // After twelve preferred slots give the oldest eligible waiter a turn,
      // even when all three plugins have a positive rank.
      if (grouped(item.kind) || localTask(item.kind)) {
        preferredRun = ranks[best] > 0 && preferredRun < 12 ? preferredRun + 1 : 0
        previewStreak = 0
      } else if (item.kind === 'preview') {
        previewStreak = aged ? previewStreak + 1 : 0
      }
      if (usesModel(item.kind)) modelBusy = true
      if (grouped(item.kind)) {
        if (item.kind !== recent || streak >= 12 || now - since >= 15000) {
          recent = item.kind
          since = now
          streak = 0
        }
        streak++
      }
      active++
      if (isForeground(item.kind)) foregroundActive++
      peak = Math.max(peak, active)
      void execute(item)
    }
    if (pending.length) timer = setTimeout(pump, Math.max(1, wait))
  }
  async function execute(item) {
    try {
      item.resolve(await item.work())
    } catch (error) {
      item.reject(error)
    } finally {
      active--
      if (isForeground(item.kind)) foregroundActive--
      if (usesModel(item.kind)) modelBusy = false
      if (item.kind === 'preview' || item.kind === 'prewarm') last.preview = clock()
      if (grouped(item.kind) || localTask(item.kind)) last.ocr = clock()
      pump()
    }
  }
  function run(kind, signal, work, renew, rank) {
    if (closed || signal.aborted) return Promise.reject(signal.reason ?? Error('Library closed'))
    const since = clock()
    const item = {
      kind,
      work,
      since,
      renew,
      rank,
      beat: since,
      ...Promise.withResolvers(),
      detach: () => signal.removeEventListener('abort', cancel),
    }
    function cancel() {
      const index = pending.indexOf(item)
      if (index < 0) return
      pending.splice(index, 1)
      item.reject(signal.reason)
      pump()
    }
    pending.push(item)
    signal.addEventListener('abort', cancel, { once: true })
    pump()
    return item.promise
  }
  return {
    sample,
    plan,
    run,
    status: () => ({ ...plan(), active, peak, waiting: pending.length }),
    backgroundHold() {
      return hold && pending.some(({ kind }) => localTask(kind) || grouped(kind)) ? hold : null
    },
    occupied: () => active >= plan().slots || pending.length > 0,
    foregroundBusy: () =>
      foregroundActive > 0 || pending.some(({ kind }) => isForeground(kind)),
    set(value) {
      if (!['eco', 'auto', 'full'].includes(value)) return false
      db.prepare('INSERT OR REPLACE INTO resource_settings VALUES(1,?)').run(value)
      mode = value
      pump()
      return true
    },
    close() {
      closed = true
      clearTimeout(timer)
      for (const item of pending.splice(0)) {
        item.detach()
        item.reject(Error('Library closed'))
      }
    },
  }
}
