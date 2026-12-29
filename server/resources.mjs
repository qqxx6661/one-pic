import { readFileSync, statSync } from 'node:fs'
import { statfs } from 'node:fs/promises'
import { dirname } from 'node:path'
import { availableParallelism, cpus, freemem, totalmem } from 'node:os'

let nativeUsage
// Host memory includes reclaimable pages on macOS. Report the local service
// separately from whole-machine totals and from the WebKit window.
export function macSampler(usage) {
  nativeUsage = usage
  let previous, last
  return () => {
    const now = performance.now()
    if (last && now - previous.now < 900) return last
    const cpu = cpus()
    let total = 0,
      idle = 0
    for (const { times } of cpu) {
      idle += times.idle
      total += Object.values(times).reduce((sum, v) => sum + v, 0)
    }
    const { user, system } = process.cpuUsage()
    const info = usage()
    let used = (user + system) / 1000 + (info.children ?? 0)
    for (const meter of workers.values()) for (const pid of meter.active.keys()) used += usage(pid).cpuMs ?? 0
    const cpuCores = previous ? Math.max(0, (used - previous.used) / (now - previous.now)) : null
    const hostCpu =
      previous && total > previous.total
        ? Math.max(0, Math.min(1, 1 - (idle - previous.idle) / (total - previous.total)))
        : null
    previous = { now, total, idle, used }
    last = {
      host: {
        cores: cpu.length,
        cpu: hostCpu,
        memory: memory(totalmem(), totalmem() - (info.available ?? freemem())),
      },
      container: {
        desktop: true,
        cores: null,
        cpuCores,
        cpu: null,
        memory: null,
        isolated: false,
        parallelism: availableParallelism(),
        unlimitedCpu: true,
        unlimitedMemory: true,
      },
    }
    return last
  }
}
function read(path) {
  try {
    return readFileSync(path, 'utf8').trim()
  } catch {
    return ''
  }
}
function field(text, name) {
  const value = text.match(new RegExp('^' + name + '\\s+(\\d+)', 'm'))
  return value ? Number(value[1]) : null
}
const ratio = (used, total) => (used !== null && total > 0 ? used / total : null)
function memory(total, used, cached = 0) {
  return total > 0 && total < 2 ** 60 && used !== null ? { total, used: Math.max(0, used - cached) } : null
}

// QTS releases use both cgroup versions. Do not substitute Node's own RSS
// or os.totalmem() when the container counters aren't exposed.
export function loadSampler(file = read, clock = performance.now.bind(performance)) {
  const group = (name) => file('/sys/fs/cgroup/' + name)
  const v2 = !!group('cgroup.controllers') || !!group('cpu.max')
  // Nested Docker may expose its parent's cgroup, including processes
  // outside the PID namespace (listed as 0). Do not bill them to One Pic.
  const members = group(v2 ? 'cgroup.procs' : 'cpu/cgroup.procs').split('\n')
  const isolated = members.includes(String(process.pid)) && !members.includes('0')
  let previous, last
  return () => {
    const time = clock()
    if (last && time - previous.time < 900) return last
    // A request after a long idle period needs a fresh CPU baseline.
    if (previous && time - previous.time > 45000) previous = undefined
    const system = file('/proc/stat')
    const coresVisible = system.match(/^cpu\d+ /gm)?.length
    const stat = system.split('\n')[0].split(/\s+/).slice(1, 9).map(Number)
    const total = stat.reduce((s, v) => s + v, 0)
    const idle = stat[3]
    const available = file('/proc/meminfo')
    const ram = field(available, 'MemTotal:')
    const free = field(available, 'MemAvailable:')
    const cpu = v2
      ? group('cpu.max').split(/\s+/)
      : [group('cpu/cpu.cfs_quota_us'), group('cpu/cpu.cfs_period_us')]
    const [quota, period] = cpu.map(Number)
    const cores = isolated && quota > 0 && period > 0 ? quota / period : null
    const usage = !isolated
      ? processTime()
      : v2
        ? field(group('cpu.stat'), 'usage_usec')
        : Number(group('cpuacct/cpuacct.usage') || NaN) / 1000
    const mem = (name) => group((v2 ? '' : 'memory/') + 'memory.' + name)
    const rawLimit = mem(v2 ? 'max' : 'limit_in_bytes')
    const limit = Number(rawLimit)
    const used = mem(v2 ? 'current' : 'usage_in_bytes')
    const cached = field(mem('stat'), v2 ? 'inactive_file' : 'total_inactive_file') ?? 0
    const hostCpu =
      previous && total > previous.total && idle >= previous.idle
        ? Math.max(0, 1 - (idle - previous.idle) / (total - previous.total))
        : null
    const cpuCores =
      previous && Number.isFinite(previous.usage) && usage >= previous.usage && Number.isFinite(usage)
        ? (usage - previous.usage) / 1000 / (time - previous.time)
        : null
    previous = { time, total, idle, usage }
    last = {
      host: {
        cores: coresVisible,
        cpu: hostCpu,
        memory: ram && free !== null ? memory(ram * 1024, (ram - free) * 1024) : null,
      },
      container: {
        cores,
        cpuCores,
        cpu: ratio(cpuCores, cores),
        memory: isolated ? memory(limit, used ? Number(used) : null, cached) : null,
        isolated,
        parallelism: availableParallelism(),
        unlimitedCpu: isolated && (v2 ? cpu[0] === 'max' : quota === -1),
        unlimitedMemory: isolated && (v2 ? rawLimit === 'max' : limit >= 2 ** 60),
      },
    }
    return last
  }
}

// Measure the actual worker processes, including the decoder used for OCR.
// Short jobs often finish between UI polls. Accumulate their elapsed time
// on exit instead of inferring utilization from the queue length.
// On Linux/amd64 the exported /proc clock uses 100 USER_HZ. Count
// CPU time in 10 ms ticks.
function processTime() {
  if (process.platform !== 'linux' || process.arch !== 'x64') return null
  const ticks = (id, count) => {
    const line = read('/proc/' + id + '/stat')
    if (!line) return 0
    const fields = line.slice(line.lastIndexOf(')') + 2).split(' ')
    return fields.slice(11, 11 + count).reduce((sum, n) => sum + Number(n), 0)
  }
  let total = ticks('self', 4)
  if (!total) return null
  for (const meter of workers.values()) for (const pid of meter.active.keys()) total += ticks(pid, 2)
  return total * 10000
}
function childCpu() {
  if (nativeUsage) return nativeUsage().children ?? null
  if (process.platform !== 'linux' || process.arch !== 'x64') return null
  const line = read('/proc/self/stat')
  const fields = line.slice(line.lastIndexOf(')') + 2).split(' ')
  const ticks = Number(fields[13]) + Number(fields[14])
  return Number.isFinite(ticks) ? ticks * 10 : null
}
const workers = new Map()
// /proc/self/stat reports all reaped helpers together. A whole group
// of overlapping processes can be attributed only if they share one kind.
let group
export function trackWorker(child, kind) {
  if (!child.pid) return
  const meter = workers.get(kind) ?? {
    elapsed: 0,
    active: new Map(),
    cpuMs: 0,
    partial: false,
    peakRss: 0,
    calls: 0,
  }
  meter.calls++
  workers.set(kind, meter)
  group ??= { begin: childCpu(), active: 0, meters: new Set() }
  group.active++
  group.meters.add(meter)
  const time = performance.now()
  meter.startedAt = Date.now()
  meter.active.set(child.pid, time)
  // Most decodes finish between two UI polls. Sample only live helpers.
  function measurePeak() {
    const kb = nativeUsage
      ? (nativeUsage(child.pid).rss ?? 0) / 1024
      : field(read('/proc/' + child.pid + '/status'), 'VmHWM:')
    if (kb !== null) meter.peakRss = Math.max(meter.peakRss, kb * 1024)
    probe = setTimeout(measurePeak, 500)
    probe.unref()
  }
  let probe = setTimeout(measurePeak, 45)
  probe.unref()
  child.once('exit', () => {
    clearTimeout(probe)
    meter.elapsed += performance.now() - time
    meter.active.delete(child.pid)
    if (--group.active > 0) return
    const end = childCpu()
    if (group.meters.size > 1) {
      for (const m of group.meters) m.partial = true
    } else if (group.begin === null || end === null) meter.cpuMs = null
    else if (meter.cpuMs !== null) meter.cpuMs += Math.max(0, end - group.begin)
    group = undefined
  })
}
function workersStarted(kind) {
  return workers.has(kind)
}
function snapshot(kind) {
  const meter = workers.get(kind)
  if (!meter) return { startedAt: null, cpuMs: null, busyMs: 0, running: false, rss: null }
  let currentCpu = 0
  let busyMs = meter.elapsed,
    rss = null
  for (const [pid, start] of meter.active) {
    busyMs += performance.now() - start
    if (nativeUsage) {
      const current = nativeUsage(pid)
      currentCpu += current.cpuMs ?? 0
      if (current.rss) {
        rss = (rss ?? 0) + current.rss
        meter.peakRss = Math.max(meter.peakRss, current.rss)
      }
      continue
    }
    const status = read('/proc/' + pid + '/status')
    const kb = field(status, 'VmRSS:')
    meter.peakRss = Math.max(meter.peakRss, (field(status, 'VmHWM:') ?? 0) * 1024)
    const ticks = read('/proc/' + pid + '/stat')
      .split(') ')
      .at(-1)
      .split(' ')
    if (process.arch === 'x64' && ticks.length > 12)
      currentCpu += (Number(ticks[11]) + Number(ticks[12])) * 10
    if (kb !== null) rss = (rss ?? 0) + kb * 1024
  }
  return {
    currentCpu,
    peakRss: meter.peakRss || null,
    calls: meter.calls,
    startedAt: meter.startedAt,
    cpuMs: meter.cpuMs,
    partial: meter.partial,
    busyMs: Math.round(busyMs),
    running: !!meter.active.size,
    rss,
  }
}
function size(path) {
  try {
    return statSync(path).size
  } catch {
    return 0
  }
}
async function diskUsage(database) {
  if (!database || database === ':memory:') return null
  const volume = await statfs(dirname(database)).catch(() => null)
  return volume
    ? {
        total: volume.blocks * volume.bsize,
        used: (volume.blocks - volume.bfree) * volume.bsize,
        available: volume.bavail * volume.bsize,
      }
    : null
}

const meterRatio = (meter) => (meter?.total ? meter.used / meter.total : null)
const capacity = 120
export function trendRecorder(report, timer = setTimeout) {
  const history = []
  let timeout,
    closed = false
  async function record() {
    try {
      const { host, container, processRss, disk } = await report()
      if (closed) return
      const cpu = container.cores
        ? container.cpu
        : container.cpuCores != null && host.cores
          ? container.cpuCores / host.cores
          : null
      const memory = container.memory
        ? meterRatio(container.memory)
        : host.memory?.total
          ? processRss / host.memory.total
          : null
      history.push({
        time: Date.now(),
        cpu,
        memory,
        hostCpu: host.cpu,
        hostMemory: meterRatio(host.memory),
        disk: meterRatio(disk),
      })
      if (history.length > capacity) history.shift()
    } catch {
      // Drop a failed reading instead of plotting fictitious zeroes.
    }
    if (!closed) {
      timeout = timer(record, 5000)
      timeout?.unref?.()
    }
  }
  void record()
  return {
    samples: () => history.slice(),
    close() {
      closed = true
      clearTimeout(timeout)
      history.length = 0
    },
  }
}

// Trend sampling must not wake the AI companion or reset per-plugin CPU rates.
export async function trendReading(database, sample) {
  const disk = await diskUsage(database)
  const { host, container } = sample()
  let processRss = process.memoryUsage.rss()
  if (!container.memory) {
    for (const kind of workers.keys()) processRss += snapshot(kind).rss ?? 0
  }
  return { host, container, processRss, disk }
}

// In-flight CPU time is used for the rate, but only completed helpers count
// toward the cumulative core CPU counter. Keep client polling independent.
export function resourceReport(database, sample = loadSampler(), ai) {
  const readings = new Map()
  function combine(kind, remote) {
    const local = snapshot(kind)
    const meter = remote ?? {}
    const ticks = (local.cpuMs ?? 0) + (local.currentCpu ?? 0) + (meter.cpuMs ?? 0)
    const now = performance.now()
    const prev = readings.get(kind)
    readings.set(kind, { ticks, now })
    const rate =
      prev && now - prev.now <= 15000 && prev.ticks <= ticks ? (ticks - prev.ticks) / (now - prev.now) : null
    const startedAt = Math.max(local.startedAt ?? 0, meter.startedAt ?? 0) || null
    return {
      ...local,
      startedAt,
      rate,
      loaded: meter.loaded ?? false,
      running: local.running || !!meter.running,
      rss: local.rss || meter.rss ? (local.rss ?? 0) + (meter.rss ?? 0) : null,
      peakRss: Math.max(local.peakRss ?? 0, meter.peakRss ?? 0) || null,
      busyMs: local.busyMs + (meter.busyMs ?? 0),
      cpuMs: local.cpuMs === null && !meter.startedAt ? null : (local.cpuMs ?? 0) + (meter.cpuMs ?? 0),
      tempBytes:
        ai && !remote && kind !== 'previews' && kind !== 'duplicates' && kind !== 'scenes'
          ? null
          : (meter.tempBytes ?? 0),
      tempFiles: meter.tempFiles ?? 0,
      localRss: local.rss,
      modelCalls: meter.calls,
      modelFailures: meter.failures,
    }
  }
  sample()
  let cached,
    expires = 0
  return () => {
    if (performance.now() < expires) return cached
    expires = performance.now() + 1000
    cached = (async () => {
      const persistent = database && database !== ':memory:'
      const disk = await diskUsage(database)
      const remote = await ai?.status()
      const workers = { previews: combine('previews'), ocr: combine('ocr', remote?.enhanced) }
      if (ai) {
        workers.vision = combine('vision', remote?.vision)
        workers.video = combine('video', remote?.video)
        workers.faces = combine('faces', remote?.faces)
      }
      if (workersStarted('scenes')) workers.scenes = combine('scenes')
      if (workersStarted('duplicates')) workers.duplicates = combine('duplicates')
      const databaseBytes = persistent ? size(database) : null
      const journalBytes = persistent
        ? size(database + '-wal') + size(database + '-shm') + size(database + '-journal')
        : null
      return {
        databaseBytes,
        journalBytes,
        ...sample(),
        aiOnline: !!remote,
        splitVideo: !!remote?.video,
        processRss:
          process.memoryUsage.rss() + Object.values(workers).reduce((n, w) => n + (w.localRss ?? 0), 0),
        startedAt: Date.now() - Math.round(process.uptime() * 1000),
        uptime: Math.floor(process.uptime()),
        disk,
        libraryBytes: persistent ? databaseBytes + journalBytes : null,
        workers,
      }
    })()
    return cached
  }
}
