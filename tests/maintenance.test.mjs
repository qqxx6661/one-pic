import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm, rename, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as sleep } from 'node:timers/promises'
import { library } from '../server/library.mjs'
import { spaceGuard } from '../server/maintenance.mjs'

async function until(fn) {
  for (let i = 0; i < 500; i++) {
    if (fn()) return
    await sleep(20)
  }
  assert.fail('Unexpected delay')
}
const engine = {
  id: 'test.ocr',
  photos: true,
  bundled: true,
  adaptive: true,
  stepMs: 2000,
  async *run(_fd, _done, _signal, file, schedule) {
    const text = await schedule(async () => String(await file.handle.readFile()))
    yield { durationMs: 1 }
    yield { atMs: 0, text, confidence: 1, preview: '/9j/2Q==' }
  },
}
const ai = {
  status: async () => ({}),
  async run(kind, data) {
    const result = Array(768).fill(0)
    const score = data.toString() === 'weak' ? 0.04 : 1
    result[0] = score
    result[1] = Math.sqrt(1 - score ** 2)
    return result
  },
}
async function fixture(t, service = ai) {
  const root = await mkdtemp(join(tmpdir(), 'nas-maintenance-'))
  const folder = join(root, 'photos')
  const dest = join(folder, 'inside')
  await mkdir(dest, { recursive: true })
  await writeFile(join(dest, 'a.jpg'), 'dog')
  await writeFile(join(folder, 'b.jpg'), 'tree')
  const opts = {
    render: async ({ handle }) => ({ jpeg: await handle.readFile() }),
    sample: () => ({
      host: { cores: 4, cpu: 0.1, memory: { total: 8e9, used: 1e9 } },
      container: { isolated: true, cpu: 0.1, cores: 2, memory: { total: 768e6, used: 80e6 } },
    }),
  }
  let app, tick
  const disk = { free: 4096, time: 0 }
  const open = async () => {
    app = await library(folder, join(root, 'catalog.sqlite'), engine, 0, opts, true, service, {
      clock: () => disk.time,
      measure: () => ({ bsize: 1024 ** 2, bavail: disk.free }),
      timer(fn) {
        tick = fn
      },
    })
    return app
  }
  t.after(async () => {
    app.close()
    await rm(root, { recursive: true, force: true })
  })
  await open()
  await app.scan()
  assert(app.ocr.configure('install'))
  assert(app.vision.configure('install'))
  const id = app.folders().folders[0].id
  const scope = { mount: id, ...(await app.browse(id, { relative: 'inside' })).current }
  return {
    app,
    scope,
    folder,
    dest,
    disk,
    restart() {
      app.close()
      return open()
    },
    run: () => tick(),
  }
}

test('scan defaults to all bound folders, handles replacement, rename, removal and a persistent global opt-out', async (t) => {
  const fx = await fixture(t)
  let { app, scope, dest, folder } = fx
  assert.equal(app.schedule.status().minutes, 0)
  assert(!app.schedule.set('15'))
  assert(!app.schedule.set(1))
  assert(app.schedule.set(15))
  assert.equal(app.schedule.status().next, 900000)
  app.ocr.suspend(true)
  app.vision.configure('pause')
  assert.equal(app.queuePolicy().automatic, true)
  // Scoped submissions must not narrow the global scan policy.
  await app.batch({ action: 'start', kind: 'photo', scope })
  await app.visionBatch({ action: 'start', scope })
  app = await fx.restart()
  assert.equal(app.schedule.status().minutes, 15)
  await writeFile(join(dest, 'new.jpg'), 'new')
  await writeFile(join(folder, 'other.jpg'), 'outside the manual batch')
  await writeFile(join(dest, 'a.jpg'), 'changed')
  await fx.run()
  assert.equal(app.schedule.status().state, 'idle')
  const snapshot = app.backgroundRevision()
  assert.ok(snapshot > 0)
  await fx.run()
  assert.equal(app.backgroundRevision(), snapshot)
  assert.deepEqual(app.ocr.status([]).counts, { queued: 3 })
  assert.deepEqual(app.vision.status().counts, { queued: 3 })
  assert(app.vision.status().suspended && app.ocr.status().suspended)
  app.ocr.suspend(false)
  app.vision.configure('resume')
  await until(() => app.vision.status().counts.complete === 3 && app.ocr.status([]).counts.complete === 3)
  assert.equal((await app.ocr.search({ query: 'changed' })).hits.length, 1)
  await writeFile(join(dest, 'a.jpg'), 'updated')
  await rename(join(dest, 'new.jpg'), join(dest, 'renamed.jpg'))
  await fx.run()
  await until(() => app.vision.status().counts.complete === 3 && app.ocr.status([]).counts.complete === 3)
  assert.equal((await app.ocr.search({ query: 'updated' })).hits.length, 1)
  assert.equal((await app.ocr.search({ query: 'changed' })).hits.length, 0)
  assert.equal(app.pluginBytes().vision, 9216)
  await app.reorder({ action: 'automatic', enabled: false })
  app = await fx.restart()
  assert.equal(app.queuePolicy().automatic, false)
  await rm(join(dest, 'renamed.jpg'))
  await writeFile(join(dest, 'last.jpg'), 'last')
  await fx.run()
  assert.deepEqual(app.ocr.status([]).counts, { complete: 2 })
  assert.deepEqual(app.vision.status().counts, { complete: 2 })
  await rename(dest, dest + '-old')
  await mkdir(dest)
  await writeFile(join(dest, 'hidden.jpg'), 'hidden')
  await fx.run()
  await assert.rejects(app.batch({ action: 'start', kind: 'photo', scope }), { status: 409 })
  assert.equal(app.queuePolicy().automatic, false)
  await app.reorder({ action: 'automatic', enabled: true })
  await fx.run()
  assert.deepEqual(app.ocr.status([]).counts, { complete: 1 })
  await writeFile(join(dest, 'later.jpg'), 'later')
  await fx.run()
  await until(() => app.vision.status().counts.complete === 2 && app.ocr.status([]).counts.complete === 2)
  assert(app.schedule.set(0))
  assert.equal(app.schedule.status().next, null)
})

test('a disconnected selected root never replaces a good catalog during background refresh', async (t) => {
  const { app, folder, run } = await fixture(t)
  app.schedule.set(60)
  await rename(folder, folder + '-offline')
  await run()
  assert.equal(app.schedule.status().state, 'failed')
  await rename(folder + '-offline', folder)
  await run()
  assert.equal(app.schedule.status().state, 'idle')
  assert.equal(app.scanStats().reused, 2)
})

test('low disk space holds indexing and timed scans without blocking display or overwriting pauses', async (t) => {
  const { app, disk, run } = await fixture(t)
  app.schedule.set(15)
  disk.free = 512
  disk.time += 6000
  await run()
  assert.equal(app.schedule.status().state, 'disk')
  assert.equal(app.workload.plan().warm[0], 'disk')
  await app.visionBatch({ scope: 'all', action: 'start' })
  await app.batch({ scope: 'all', action: 'start', kind: 'photo', auto: false })
  await sleep(60)
  assert.equal(app.workload.status().waiting, 2)
  const entry = app.page({}).items[0]
  const thumb = await app.previews.read(entry.id, entry.version, new AbortController().signal)
  assert.equal(thumb.cache, 'bypass')
  assert.equal(app.previews.status().count, 0)
  app.vision.configure('pause')
  disk.free = 2048
  disk.time += 6000
  await run()
  app.workload.set('auto')
  await until(() => app.ocr.status([]).counts.complete === 2)
  assert.equal(app.schedule.status().state, 'idle')
  assert.deepEqual(app.vision.status().counts, { queued: 2 })
  assert(app.vision.status().suspended)
  assert.throws(() => spaceGuard('file', { reserveMiB: 0 }))
  assert(
    spaceGuard('file', {
      measure: () => {
        throw Error()
      },
    }).diskLow(),
  )
})

test('bulk clear and rebuild require confirmation and a current plan, preserve originals and other plugins', async (t) => {
  const { app, scope, dest, run } = await fixture(t)
  app.schedule.set(15)
  const start = { scope: 'all', kind: 'photo', action: 'start' }
  await app.batch(start)
  await app.visionBatch(start)
  await until(() => app.vision.status().counts.complete === 2 && app.ocr.status([]).counts.complete === 2)
  const original = app.pluginBytes()
  for (const [name, batch] of [
    ['ocr', app.batch],
    ['vision', app.visionBatch],
  ]) {
    const range = { scope, kind: 'photo' }
    const plan = await batch({ ...range, action: 'plan' })
    assert.equal(plan.stored, 1)
    assert.equal(plan.count, 0)
    const op = { ...range, stored: 1, total: 1, action: 'clear' }
    await assert.rejects(batch(op), { status: 409 })
    await assert.rejects(batch({ ...op, confirm: 'clear', stored: 2 }), { status: 409 })
    await assert.rejects(batch({ ...op, confirm: 'clear', scope: { ...scope, token: '0'.repeat(64) } }), {
      status: 409,
    })
    assert.equal((await batch({ ...op, confirm: 'clear' })).removed, 1)
    assert.ok(app.pluginBytes()[name] < original[name] && app.pluginBytes()[name] > 0)
    const other = name === 'ocr' ? 'vision' : 'ocr'
    assert.equal(app.pluginBytes()[other], original[other])
    await run()
    const missing = await batch({ ...range, action: 'plan' })
    assert.equal(missing.count, 1)
    assert.equal(missing.estimateBytes, name === 'ocr' ? 24576 : 3072)
    assert.equal(
      (await batch({ ...range, action: 'rebuild', confirm: 'rebuild', scope: 'all', total: 2, stored: 1 }))
        .added,
      2,
    )
    await until(() => app.pluginBytes()[name] === original[name])
  }
  assert.equal(String(await readFile(join(dest, 'a.jpg'))), 'dog')
  assert(app.vision.configure('uninstall'))
  assert.deepEqual(app.pluginBytes(), original)
  assert(app.vision.configure('install'))
  assert(app.vision.configure('uninstall', true))
  assert.equal(app.pluginBytes().vision, 0)
  assert(app.ocr.configure('uninstall', true))
  assert.equal(app.pluginBytes().ocr, 0)
  assert(app.ocr.configure('install'))
  assert.equal(app.queuePolicy().automatic, true)
  assert.equal(String(await readFile(join(dest, 'a.jpg'))), 'dog')
})

test('restart resumes queued analysis without opening a browser, broad search remains opt-in', async (t) => {
  const fx = await fixture(t)
  fx.disk.free = 100
  fx.disk.time = 7000
  await fx.app.visionBatch({ scope: 'all', action: 'start' })
  await until(() => fx.app.workload.status().waiting === 1)
  fx.disk.free = 1024
  const app = await fx.restart()
  assert.equal(app.schedule.status().minutes, 0)
  assert.equal(app.schedule.status().next, 10000)
  await fx.run()
  await until(() => app.vision.status().counts.complete === 2)
  assert.equal(app.schedule.status().next, null)
  const signal = new AbortController().signal
  assert.equal((await app.vision.search('weak', signal)).length, 0)
  assert.equal((await app.vision.search('weak', signal, true)).length, 2)
  await assert.rejects(app.vision.search('dog', signal, 1), { status: 400 })
})

test(
  'a failed model connection restores unpaused tasks without operator intervention',
  { timeout: 16000 },
  async (t) => {
    let online = false
    const fx = await fixture(t, {
      status: async () => (online ? {} : null),
      run: async (...args) => {
        if (!online) throw Error('offline')
        return ai.run(...args)
      },
    })
    const { app } = fx
    await app.visionBatch({ scope: 'all', action: 'start' })
    await until(() => app.vision.status().waiting)
    assert.deepEqual(app.vision.status().counts, { queued: 2 })
    assert(!app.vision.status().suspended)
    online = true
    await until(() => app.vision.status().counts.complete === 2)
    assert(!app.vision.status().waiting)
  },
)

test('redeploy resumes interrupted OCR, preserves manual pauses and queues new media across folders', async (t) => {
  const fx = await fixture(t)
  const { app, scope, dest, folder } = fx
  fx.disk.free = 100
  fx.disk.time = 7000
  app.vision.configure('pause')
  await app.visionBatch({ action: 'start', scope: 'all' })
  await app.batch({ action: 'start', kind: 'photo', scope })
  await until(() => app.workload.status().waiting > 0)
  assert.deepEqual(app.ocr.status([]).counts, { running: 1 })
  assert.equal(app.workload.backgroundHold(), 'disk')
  await writeFile(join(dest, 'after.jpg'), 'added')
  await writeFile(join(folder, 'outside.jpg'), 'added')
  fx.disk.free = 1024
  const reopened = await fx.restart()
  assert.equal(reopened.schedule.status().next, 10000)
  await fx.run()
  await until(() => reopened.ocr.status([]).counts.complete === 3)
  assert.equal(reopened.workload.backgroundHold(), null)
  assert.ok(reopened.queuePolicy().automatic)
  assert.deepEqual(reopened.vision.status().counts, { queued: 4 })
  assert.ok(reopened.vision.status().suspended)
  reopened.vision.configure('resume')
  await until(() => reopened.vision.status().counts.complete === 4)
})
