import { readFileSync, statSync } from 'node:fs'
import { statfs } from 'node:fs/promises'
import { dirname } from 'node:path'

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
  const v2 = file('/proc/self/cgroup').includes('0::') || !!group('cgroup.controllers')
  // Nested Docker may expose its parent's cgroup, including processes
  // outside the PID namespace (listed as 0). Do not bill them to One Pic.
  const members = group(v2 ? 'cgroup.procs' : 'cpu/cgroup.procs').split('\n')
  const isolated = members.includes(String(process.pid)) && !members.includes('0')
  let previous, last
  return () => {
    const time = clock()
    if (last && time - previous.time < 900) return last
    const system = file('/proc/stat')
    const coresVisible = system.match(/^cpu\d+ /gm)?.length
    const stat = system.split('\n')[0].split(/\s+/).slice(1, 9).map(Number)
    const total = stat.reduce((s, v) => s + v, 0)
    const idle = stat[3]
    const available = file('/proc/meminfo')
    const ram = field(available, 'MemTotal:')
    const free = field(available, 'MemAvailable:')
    const [quota, period] = (
      v2 ? group('cpu.max').split(' ') : [group('cpu/cpu.cfs_quota_us'), group('cpu/cpu.cfs_period_us')]
    ).map(Number)
    const cores = isolated && quota > 0 && period > 0 ? quota / period : null
    const usage = !isolated
      ? processTime()
      : v2
        ? field(group('cpu.stat'), 'usage_usec')
        : Number(group('cpuacct/cpuacct.usage') || NaN) / 1000
    const mem = (name) => group((v2 ? '' : 'memory/') + 'memory.' + name)
    const limit = Number(mem(v2 ? 'max' : 'limit_in_bytes'))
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
      },
    }
    return last
  }
}

// Measure the actual worker processes, including the decoder used for OCR.
// Short jobs often finish between UI polls. Accumulate their elapsed time
// on exit instead of inferring utilization from the queue length.
// On Linux/amd64 the exported /proc clock uses 100 USER_HZ. Count
// reaped child CPU only when a single worker owned the whole interval.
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
  if (process.platform !== 'linux' || process.arch !== 'x64') return null
  const line = read('/proc/self/stat')
  const fields = line.slice(line.lastIndexOf(')') + 2).split(' ')
  const ticks = Number(fields[13]) + Number(fields[14])
  return Number.isFinite(ticks) ? ticks * 10 : null
}
const workers = new Map()
let concurrent = 0,
  serial = 0
export function trackWorker(child, kind) {
  if (!child.pid) return
  const meter = workers.get(kind) ?? { elapsed: 0, active: new Map(), cpuMs: 0 }
  workers.set(kind, meter)
  const begin = childCpu(),
    id = ++serial
  concurrent++
  if (concurrent > 1) for (const other of workers.values()) if (other.active.size) other.cpuMs = null
  const time = performance.now()
  meter.startedAt = Date.now()
  meter.active.set(child.pid, time)
  child.once('exit', () => {
    concurrent--
    const end = childCpu()
    if (concurrent || serial !== id || begin === null || end === null) meter.cpuMs = null
    else if (meter.cpuMs !== null) meter.cpuMs += Math.max(0, end - begin)
    meter.elapsed += performance.now() - time
    meter.active.delete(child.pid)
  })
}
function snapshot(kind) {
  const meter = workers.get(kind)
  if (!meter) return { startedAt: null, cpuMs: null, busyMs: 0, running: false, rss: null }
  let busyMs = meter.elapsed,
    rss = null
  for (const [pid, start] of meter.active) {
    busyMs += performance.now() - start
    const kb = field(read('/proc/' + pid + '/status'), 'VmRSS:')
    if (kb !== null) rss = (rss ?? 0) + kb * 1024
  }
  return {
    startedAt: meter.startedAt,
    cpuMs: meter.cpuMs,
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
export function resourceReport(database) {
  const sample = loadSampler()
  sample()
  let cached,
    expires = 0
  return () => {
    if (performance.now() < expires) return cached
    expires = performance.now() + 1000
    cached = (async () => {
      const persistent = database && database !== ':memory:'
      const volume = persistent && (await statfs(dirname(database)).catch(() => null))
      const workers = { previews: snapshot('previews'), ocr: snapshot('ocr') }
      return {
        ...sample(),
        processRss: process.memoryUsage.rss() + (workers.previews.rss ?? 0) + (workers.ocr.rss ?? 0),
        startedAt: Date.now() - Math.round(process.uptime() * 1000),
        uptime: Math.floor(process.uptime()),
        disk: volume
          ? {
              total: volume.blocks * volume.bsize,
              used: (volume.blocks - volume.bfree) * volume.bsize,
              available: volume.bavail * volume.bsize,
            }
          : null,
        libraryBytes: persistent ? size(database) + size(database + '-wal') + size(database + '-shm') : null,
        workers,
      }
    })()
    return cached
  }
}
