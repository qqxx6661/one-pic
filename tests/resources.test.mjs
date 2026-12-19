import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadSampler } from '../server/resources.mjs'
import { workloadPlan } from '../server/workload.mjs'

for (const v2 of [false, true])
  test('CPU and memory distinguish host and container (cgroup ' + (v2 ? 'v2' : 'v1') + ')', () => {
    let time = 0
    const sample = loadSampler(
      (path) => {
        if (path.endsWith('cgroup.procs')) return String(process.pid)
        if (path === '/proc/stat')
          return 'cpu  ' + time / 100 + ' 0 0 ' + time / 25 + ' 0 0 0 0\ncpu0 0\ncpu1 0'
        if (path === '/proc/meminfo') return 'MemTotal: 8192000 kB\nMemAvailable: 4096000 kB'
        const files = v2
          ? {
              'cgroup.controllers': 'cpu memory',
              'cpu.max': '50000 100000',
              'cpu.stat': 'usage_usec ' + time * 400,
              'memory.current': '104857600',
              'memory.max': '268435456',
              'memory.stat': 'inactive_file 4194304',
            }
          : {
              'cpu/cpu.cfs_quota_us': '50000',
              'cpu/cpu.cfs_period_us': '100000',
              'cpuacct/cpuacct.usage': String(time * 400000),
              'memory/memory.usage_in_bytes': '104857600',
              'memory/memory.limit_in_bytes': '268435456',
              'memory/memory.stat': 'total_inactive_file 4194304',
            }
        return files[path.slice('/sys/fs/cgroup/'.length)] ?? ''
      },
      () => time,
    )
    assert.equal(sample().host.cpu, null)
    time = 1000
    const stats = sample()
    assert.equal(stats.host.cores, 2)
    assert.ok(Math.abs(stats.host.cpu - 0.2) < 1e-6)
    assert.equal(stats.host.memory.used, 4194304000)
    assert.equal(stats.container.cpu, 0.8)
    assert.equal(stats.container.cores, 0.5)
    assert.equal(stats.container.memory.used, 96 * 1024 ** 2)
    assert.equal(workloadPlan(stats).warm[0], 'busy')
    stats.container.memory.used = 200 * 1024 ** 2
    assert.equal(workloadPlan(stats).warm[0], 'memory')
    time += 60000
    assert.equal(sample().host.cpu, null)
    assert.equal(sample().container.cpu, null)
    time += 1000
    assert.equal(sample().container.cpu, 0.8)
  })
test('unavailable sensors do not report a fictitious idle CPU', () => {
  let time = 0
  const sample = loadSampler(
    () => '',
    () => time,
  )
  sample()
  time += 2000
  const result = sample()
  assert.equal(result.host.cpu, null)
  assert.equal(result.container.cpu, null)
  assert.equal(result.container.memory, null)
  assert.equal(workloadPlan(result).warm[0], 'waiting')
})

test('a shared parent cgroup is never attributed to the container', () => {
  const stats = loadSampler(
    (path) =>
      ({
        '/sys/fs/cgroup/cgroup.controllers': 'cpu memory',
        '/sys/fs/cgroup/cgroup.procs': '0\n' + process.pid,
        '/sys/fs/cgroup/cpu.max': '400000 100000',
        '/sys/fs/cgroup/memory.max': '34359738368',
        '/sys/fs/cgroup/memory.current': '6000000000',
      })[path] ?? '',
  )()
  assert.equal(stats.container.isolated, false)
  assert.equal(stats.container.cores, null)
  assert.equal(stats.container.memory, null)
})
