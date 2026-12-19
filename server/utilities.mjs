// The code ships with the NAS image. Installation enables one capability in
// this library. Removing it must also stop timers and active work.
export function builtin(db, id, initial = false) {
  db.exec('CREATE TABLE IF NOT EXISTS builtin_plugins(id TEXT PRIMARY KEY, installed INTEGER NOT NULL)')
  let installed = !!(
    db.prepare('SELECT installed FROM builtin_plugins WHERE id=?').get(id)?.installed ?? initial
  )
  return {
    get installed() {
      return installed
    },
    set(value) {
      db.prepare('INSERT OR REPLACE INTO builtin_plugins VALUES(?,?)').run(id, Number(value))
      installed = value
    },
  }
}

const ratio = (meter) => (meter?.total ? meter.used / meter.total : null)
const capacity = 120
export function trendRecorder(plugin, report, timer = setTimeout) {
  const history = []
  let timeout,
    generation = 0
  async function record(id) {
    try {
      const { host, container, processRss, disk } = await report()
      if (id !== generation) return
      const cpu = container.cores
        ? container.cpu
        : container.cpuCores != null && host.cores
          ? container.cpuCores / host.cores
          : null
      const memory = container.memory
        ? ratio(container.memory)
        : host.memory?.total
          ? processRss / host.memory.total
          : null
      history.push({
        time: Date.now(),
        cpu,
        memory,
        hostCpu: host.cpu,
        hostMemory: ratio(host.memory),
        disk: ratio(disk),
      })
      if (history.length > capacity) history.shift()
    } catch {
      // Drop a failed reading instead of plotting fictitious zeroes.
    }
    if (id === generation) timeout = timer(() => record(id), 5000)?.unref?.()
  }
  function stop() {
    generation++
    clearTimeout(timeout)
    history.length = 0
  }
  if (plugin.installed) void record(generation)
  return {
    set(enabled) {
      if (plugin.installed === enabled) return
      plugin.set(enabled)
      stop()
      if (enabled) void record(generation)
    },
    samples: () => (plugin.installed ? history.slice() : undefined),
    close: stop,
  }
}
