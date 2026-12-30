import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { createWorkload, workloadPlan } from '../server/workload.mjs'
import { createApp } from '../server/main.mjs'
import { library } from '../server/library.mjs'

const memory = (total, used) => ({ total: total * 1024 ** 2, used: used * 1024 ** 2 })
function nas() {
  return {
    host: { cores: 4, cpu: 0.12, memory: memory(8192, 5300) },
    container: { isolated: true, cores: 2, cpu: 0.02, cpuCores: 0.04, memory: memory(768, 80) },
  }
}

test('auto adjusts concurrency and pacing to hardware, container limits and current pressure', () => {
  const stats = nas()
  const fast = workloadPlan(stats)
  assert.equal(fast.slots, 2)
  assert.equal(fast.warm[1], 300)
  const eco = workloadPlan(stats, 'eco')
  assert.equal(eco.slots, 1)
  for (const key of ['scanMs', 'previewMs', 'ocrMs']) assert.ok(fast[key] < eco[key])
  // The decoder's two cores are already included in the host sample.
  stats.host.cpu = 0.62
  Object.assign(stats.container, { cpu: 1, cpuCores: 2 })
  assert.equal(workloadPlan(stats).slots, 2)
  assert.equal(workloadPlan(stats).warm[0], 'busy')
  stats.host.cpu = 0.95
  const busy = workloadPlan(stats)
  assert.equal(busy.state, 'busy')
  assert.equal(busy.slots, 1)
  assert.ok(busy.scanMs > eco.scanMs)
  stats.host.cpu = 0.1
  stats.host.memory = memory(8192, 7800)
  assert.equal(workloadPlan(stats).state, 'memory')
  stats.host.memory = memory(8192, 5000)
  stats.container.memory = memory(768, 700)
  assert.equal(workloadPlan(stats).state, 'memory')
  Object.assign(stats.container, { cores: 0.5, memory: memory(256, 60) })
  assert.equal(workloadPlan(stats).slots, 1)
  assert.equal(workloadPlan(stats, 'auto', 0, 0).previewMs, 0)
  Object.assign(stats.host, { cores: 16, memory: memory(32768, 4096) })
  Object.assign(stats.container, { cores: 6, memory: memory(2048, 120) })
  assert.equal(workloadPlan(stats).slots, 3)
  stats.container.parallelism = 1
  assert.equal(workloadPlan(stats).slots, 1)
})

test('missing counters do not authorize parallelism, unlimited and shared cgroups differ', () => {
  const stats = nas()
  Object.assign(stats.container, { cores: null, cpu: null, memory: null })
  assert.equal(workloadPlan(stats).slots, 1)
  Object.assign(stats.container, { unlimitedCpu: true, unlimitedMemory: true })
  assert.equal(workloadPlan(stats).slots, 2)
  stats.container.isolated = false
  assert.equal(workloadPlan(stats).slots, 1)
  stats.host.cpu = null
  assert.equal(workloadPlan(stats).warm[0], 'waiting')
})

function fixture(t) {
  const db = new DatabaseSync(':memory:')
  const data = nas()
  let now = 0
  const workload = createWorkload(db, { sample: () => data, previewMs: 0, clock: () => now })
  t.after(() => {
    workload.close()
    db.close()
  })
  return {
    workload,
    data,
    advance: (ms) => {
      now += ms
    },
  }
}

test('ramp up gradually and shrink without cancelling active work, detail requests take priority', async (t) => {
  const { workload, data, advance } = fixture(t)
  assert.equal(workload.plan().slots, 1)
  advance(1600)
  assert.equal(workload.plan().slots, 2)
  const order = []
  const run = (kind, name, gate) =>
    workload.run(kind, new AbortController().signal, async () => {
      order.push(name)
      if (gate) await gate.promise
    })
  const gate1 = Promise.withResolvers(),
    gate2 = Promise.withResolvers()
  const first = run('ocr', 1, gate1)
  const second = run('preview', 2, gate2)
  assert.equal(workload.status().active, 2)
  data.host.cpu = 0.97
  const third = run('preview', 3)
  const fourth = run('detail', 4)
  assert.equal(workload.status().slots, 1)
  assert.equal(workload.status().waiting, 2)
  gate1.resolve()
  await first
  assert.deepEqual(order, [1, 2])
  gate2.resolve()
  await Promise.all([second, third, fourth])
  assert.deepEqual(order, [1, 2, 4, 3])
  data.host.cpu = 0.05
  advance(2000)
  assert.equal(workload.plan().slots, 1)
  advance(1200)
  assert.equal(workload.plan().slots, 2)
  assert.equal(workload.status().peak, 2)
})

test('memory backpressure renews a waiting lease, permits browsing, supports cancellation and recovery', async (t) => {
  const { workload, data, advance } = fixture(t)
  data.host.memory = memory(8192, 8000)
  const stop = new AbortController()
  let renewals = 0
  const held = workload.run(
    'ocr',
    stop.signal,
    () => assert.fail(),
    () => renewals++,
  )
  advance(21000)
  const signal = new AbortController().signal
  assert.equal(await workload.run('detail', signal, () => true), true)
  assert.equal(renewals, 1)
  stop.abort()
  await assert.rejects(held, { name: 'AbortError' })
  assert.equal(workload.status().waiting, 0)
  const recovered = workload.run('ocr', signal, () => 42)
  assert.equal(workload.status().waiting, 1)
  data.host.memory = memory(8192, 5100)
  workload.set('auto')
  assert.equal(await recovered, 42)
})

test('a failed heartbeat cancels queued work without blocking the next job', async (t) => {
  const { workload, data, advance } = fixture(t)
  data.host.memory = memory(8192, 8000)
  const signal = new AbortController().signal
  const held = workload.run(
    'ocr',
    signal,
    () => assert.fail(),
    () => false,
  )
  advance(21000)
  data.host.memory = memory(8192, 4200)
  const next = workload.run('ocr', signal, () => 12)
  await assert.rejects(held, /Lease expired/)
  assert.equal(await next, 12)
  assert.equal(workload.status().waiting, 0)
})

async function files(t) {
  const root = await mkdtemp(join(tmpdir(), 'onepic-load-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const directory = join(root, 'photos')
  await mkdir(directory)
  for (let i = 0; i < 4; i++) await writeFile(join(directory, i + '.jpg'), 'test')
  return { directory, database: join(root, 'catalog.sqlite') }
}

test('resource preference is authenticated, origin-checked, validated and persisted across restart', async (t) => {
  const config = await files(t)
  const password = 'test-workload-only'
  const app = await createApp({ ...config, password })
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve))
  let cookie = ''
  const post = (body, extra, path = '/api/v1/resources') =>
    fetch('http://127.0.0.1:' + app.address().port + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie, ...extra },
      body: JSON.stringify(body),
    })
  try {
    assert.equal((await post({ mode: 'eco' })).status, 401)
    cookie = (
      await post({ username: 'owner', code: password, password: crypto.randomUUID() }, {}, '/api/setup')
    ).headers
      .get('set-cookie')
      .split(';')[0]
    assert.equal((await post({ mode: 'eco' }, { origin: 'https://other.invalid' })).status, 403)
    assert.equal((await post({ mode: 'eco' }, { 'Content-Type': 'text/plain' })).status, 415)
    for (const mode of [null, [], 5, 'turbo', '']) assert.equal((await post({ mode })).status, 400)
    const state = await (await post({ mode: 'eco' })).json()
    assert.equal(state.workload.mode, 'eco')
    assert.equal(state.workload.slots, 1)
  } finally {
    await new Promise((resolve) => app.close(resolve))
  }
  const lib = await library(config.directory, config.database)
  t.after(() => lib.close())
  assert.equal(lib.workload.plan().mode, 'eco')
  assert.ok(lib.workload.set('auto'))
  assert.equal(lib.workload.plan().mode, 'auto')
})

test('real library shares its worker budget between previews and adaptive OCR, draining safely on a mode change', async (t) => {
  const config = await files(t)
  const first = Promise.withResolvers(),
    release = Promise.withResolvers()
  const entered = []
  const engine = {
    id: 'budget-test',
    photos: true,
    stepMs: 2000,
    adaptive: true,
    async *run(fd, done, signal, file, schedule) {
      await schedule(async () => {
        entered.push('ocr')
        first.resolve()
        await release.promise
      })
      yield { durationMs: 1 }
      yield { atMs: 0, text: '' }
    },
  }
  const lib = await library(config.directory, config.database, engine, 0, {
    sample: nas,
    delayMs: 0,
    render: async () => {
      entered.push('preview')
      return { jpeg: Buffer.from('jpg'), seconds: null }
    },
  })
  t.after(() => {
    release.resolve()
    lib.close()
  })
  await lib.reorder({ action: 'automatic', enabled: false })
  const rows = await lib.scan()
  await sleep(1550)
  lib.ocr.change(rows[0].id, 'start')
  await first.promise
  const preview = await lib.previews.read(rows[1].id, rows[1].version, new AbortController().signal)
  assert.equal(preview.cache, 'miss')
  assert.deepEqual(entered, ['ocr', 'preview'])
  assert.equal(lib.workload.status().peak, 2)
  lib.workload.set('eco')
  const pending = lib.previews.read(rows[2].id, rows[2].version, new AbortController().signal)
  await sleep(30)
  assert.deepEqual(entered, ['ocr', 'preview'])
  release.resolve()
  assert.equal((await pending).cache, 'miss')
  for (let i = 0; i < 100 && !lib.ocr.status([]).counts.complete; i++) await sleep(10)
  assert.equal(lib.ocr.status([]).counts.complete, 1)
})

test('model turns are bounded and serial, and a foreground search takes the next available turn', async (t) => {
  const { workload, advance } = fixture(t)
  const gate = Promise.withResolvers()
  const order = []
  let inFlight = false
  const enqueue = (kind, wait) =>
    workload.run(kind, new AbortController().signal, async () => {
      assert.equal(inFlight, false)
      inFlight = true
      order.push(kind)
      if (wait) await wait
      inFlight = false
    })
  advance(2000)
  const first = enqueue('enhanced', gate.promise)
  const vision = enqueue('vision')
  const backlog = Array.from({ length: 12 }, () => enqueue('enhanced'))
  const foreground = enqueue('query')
  assert.deepEqual(order, ['enhanced'])
  gate.resolve()
  await first
  await foreground
  for (let i = 0; i < 13; i++) {
    advance(100)
    workload.set('auto')
    await sleep(0)
  }
  await Promise.all([vision, ...backlog])
  assert.deepEqual(order, ['enhanced', 'query', ...Array(11).fill('enhanced'), 'vision', 'enhanced'])
})

test('full speed releases spare capacity without overriding hard limits or missing counters', () => {
  const stats = nas()
  Object.assign(stats.container, { cores: 3 })
  const auto = workloadPlan(stats)
  const full = workloadPlan(stats, 'full')
  assert.equal(full.state, 'full')
  assert.equal(full.slots, 3)
  assert.ok(full.slots > auto.slots)
  assert.equal(full.previewMs, 0)
  assert.equal(full.scanMs, 0)
  assert.ok(full.ocrMs < auto.ocrMs)
  assert.ok(full.warm[1] < auto.warm[1])
  stats.container.cores = 0.5
  assert.equal(workloadPlan(stats, 'full').slots, 1)
  stats.host.cpu = 0.98
  assert.equal(workloadPlan(stats, 'full').state, 'busy')
  stats.host.cpu = 0.2
  stats.container.memory = memory(768, 710)
  assert.equal(workloadPlan(stats, 'full').state, 'memory')
  stats.container.memory = null
  assert.equal(workloadPlan(stats, 'full').state, 'fallback')
})

test('aged background AI queue never starves interactive browsing previews', async (t) => {
  const { workload, data, advance } = fixture(t)
  // Force single slot so contention between preview and aged background AI is strict.
  workload.set('eco')
  assert.equal(workload.plan().slots, 1)
  const order = []
  const gate = Promise.withResolvers()
  const running = workload.run('ocr', new AbortController().signal, async () => {
    order.push('ocr-initial')
    await gate.promise
  })
  // Queue a background job and age it past 2 seconds.
  const bg = workload.run('ocr', new AbortController().signal, () => {
    order.push('ocr-aged')
  })
  advance(3000)
  // Interactive browsing preview arrives while aged background job is waiting.
  const preview = workload.run('preview', new AbortController().signal, () => {
    order.push('preview')
  })
  gate.resolve()
  await running
  advance(500)
  workload.set('eco')
  await Promise.all([preview, bg])
  assert.deepEqual(order, ['ocr-initial', 'preview', 'ocr-aged'])
})

test('fresh ranks beat model affinity, respect pressure, and let waiting ordinary work through', async (t) => {
  const { workload, data, advance } = fixture(t)
  data.host.memory = memory(8192, 7970)
  advance(2000)
  const order = []
  const submit = (kind, label, rank) =>
    workload.run(kind, new AbortController().signal, async () => order.push(label), undefined, rank)
  let urgent = 1
  const all = [submit('enhanced', 'regular'), submit('vision', 'photo', () => 2)]
  for (let n = 0; n < 13; n++) all.push(submit('vision', 'video', () => urgent))
  assert.deepEqual(order, [])
  urgent = 3
  data.host.memory = memory(8192, 5000)
  all.push(submit('query', 'interactive'))
  await sleep(0)
  for (let n = 0; n < 15; n++) {
    advance(100)
    workload.set('auto')
    await sleep(0)
  }
  await Promise.all(all)
  assert.deepEqual(order, ['interactive', ...Array(12).fill('video'), 'regular', 'video', 'photo'])
})

test('a thumbnail gets a turn and the oldest lower-ranked plugin is admitted after twelve preferred slots', async (t) => {
  const { workload, data, advance } = fixture(t)
  data.host.memory = memory(8192, 7970)
  advance(2000)
  const order = []
  const submit = (kind, label, rank) =>
    workload.run(
      kind,
      new AbortController().signal,
      async () => order.push(label),
      undefined,
      () => rank,
    )
  const all = [submit('vision', 'low', 1), submit('vision', 'mid', 2)]
  for (let i = 0; i < 13; i++) all.push(submit('vision', 'high', 3))
  data.host.memory = memory(8192, 5000)
  all.push(submit('preview', 'thumb', 0))
  for (let i = 0; i < 16; i++) {
    await sleep(0)
    advance(100)
    workload.set('auto')
  }
  await Promise.all(all)
  assert.deepEqual(order, ['thumb', ...Array(12).fill('high'), 'low', 'high', 'mid'])
})

test('background thumbnail prewarm always beats queued AI plugins and yields only to foreground browsing', async (t) => {
  const { workload, data, advance } = fixture(t)
  workload.set('eco') // 1 slot
  const gate = Promise.withResolvers()
  const order = []
  const sig = new AbortController().signal
  // Running AI task occupies the single slot, but foregroundBusy() stays false so prewarm is not starved.
  const first = workload.run('ocr', sig, async () => {
    order.push('ocr-active')
    await gate.promise
  })
  assert.equal(workload.occupied(), true)
  assert.equal(workload.foregroundBusy(), false)
  // Queue aged AI jobs and a background thumbnail prewarm job
  const ai1 = workload.run('vision', sig, async () => order.push('vision-queued'))
  const ai2 = workload.run('duplicates', sig, async () => order.push('dup-queued'))
  advance(5000)
  const warm = workload.run('prewarm', sig, async () => order.push('prewarm'))
  const fg = workload.run('preview', sig, async () => order.push('preview'))
  assert.equal(workload.foregroundBusy(), true)
  gate.resolve()
  await first
  for (let i = 0; i < 6; i++) {
    await sleep(0)
    advance(500)
    workload.set('eco')
  }
  await Promise.all([ai1, ai2, warm, fg])
  assert.equal(workload.foregroundBusy(), false)
  // Order: active ocr finishes -> foreground preview -> background prewarm -> queued AI plugins
  assert.deepEqual(order.slice(0, 3), ['ocr-active', 'preview', 'prewarm'])
})
