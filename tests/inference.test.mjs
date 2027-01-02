import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { library } from '../server/library.mjs'
import { createApp } from '../server/main.mjs'
import { localInference } from '../server/inference.mjs'
import { resourceReport } from '../server/resources.mjs'

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'onepic-models-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const directory = join(root, 'photos')
  await mkdir(directory)
  await writeFile(join(directory, 'a.jpg'), 'dog')
  await writeFile(join(directory, 'b.jpg'), 'tree')
  await writeFile(join(directory, 'c.mp4'), 'video')
  return { directory, database: join(root, 'test.sqlite'), password: 'test-synthetic-only' }
}
async function until(check) {
  for (let n = 0; n < 180; n++) {
    if (await check()) return
    await sleep(20)
  }
  assert.fail('Worker did not finish')
}
const previewOptions = { render: async ({ handle }) => ({ jpeg: await handle.readFile() }) }
const ai = {
  status: async () => ({
    vision: {
      rss: 1024,
      peakRss: 8192,
      startedAt: 1,
      loaded: true,
      running: false,
      cpuMs: 12,
      busyMs: 60,
      calls: 1,
      failures: 0,
      tempBytes: 77,
      tempFiles: 2,
    },
  }),
  async run(kind, data) {
    assert.ok(['text', 'vision'].includes(kind))
    assert.ok(Buffer.isBuffer(data))
    const values = Array(768).fill(0)
    values[data.toString() === 'tree' ? 1 : 0] = 1
    return values
  },
}

test('independent photo search respects folder scope, pause, deduplication, replacement, restart and uninstall', async (t) => {
  const { directory, database } = await fixture(t)
  const create = () => library(directory, database, undefined, 0, previewOptions, true, ai)
  let lib = await create()
  t.after(() => lib.close())
  await lib.scan()
  const start = { action: 'start', scope: 'all' }
  await assert.rejects(lib.visionBatch(start), { status: 409 })
  assert.ok(lib.vision.configure('install'))
  assert.ok(lib.vision.configure('pause'))
  await assert.rejects(lib.visionBatch({ ...start, scope: { relative: '../outside' } }), { status: 400 })
  assert.equal((await lib.visionBatch({ ...start, action: 'plan' })).count, 2)
  assert.equal((await lib.visionBatch(start)).added, 2)
  assert.equal((await lib.visionBatch(start)).added, 0)
  assert.equal(lib.vision.status().counts.queued, 2)
  lib.vision.configure('resume')
  await until(() => lib.vision.status().counts.complete === 2)
  assert.equal(lib.pluginBytes().vision, 6144)
  lib.close()
  lib = await create()
  await lib.scan()
  const search = () => lib.vision.search('tree', new AbortController().signal)
  assert.equal(lib.describe((await search())[0].id).title, 'b.jpg')
  await writeFile(join(directory, 'b.jpg'), 'replacement')
  assert.equal((await search()).length, 0)
  await lib.scan()
  assert.equal(lib.pluginBytes().vision, 3072)
  lib.vision.configure('uninstall')
  await assert.rejects(search(), { status: 409 })
  lib.vision.configure('install')
  assert.equal((await search()).length, 0)
  assert.equal((await lib.vision.search('dog', new AbortController().signal)).length, 1)
})

test('concurrent vision search supersedes stale query instead of failing with 409, and surfaces timeout/offline errors', async (t) => {
  const { directory, database, password } = await fixture(t)
  let failMode = null
  const slowAi = {
    status: ai.status,
    async run(kind, data, signal) {
      if (kind === 'text') {
        if (failMode === 'timeout') {
          throw Object.assign(Error('Inference timeout'), { code: 'ETIMEDOUT' })
        }
        if (failMode === 'offline') {
          throw Error('Inference unavailable')
        }
        await sleep(90)
        signal?.throwIfAborted()
      }
      const values = Array(768).fill(0)
      values[data.toString() === '游泳' || data.toString() === 'tree' ? 1 : 0] = 1
      return values
    },
  }
  const app = await createApp({ directory, database, password, ai: slowAi, previewOptions })
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve))
  t.after(() => app.close())
  const url = 'http://127.0.0.1:' + app.address().port
  const post = (path, body, cookie = '') =>
    fetch(url + '/api/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}) },
      body: JSON.stringify(body),
    })
  const cookie = (
    await post('setup', { username: 'owner', code: password, password: 'AdminPassword123!' })
  ).headers
    .get('set-cookie')
    .split(';')[0]
  await app.warm()
  assert.equal((await post('v1/inference', { action: 'install' }, cookie)).status, 200)
  assert.equal((await post('v1/vision/batch', { action: 'start', scope: 'all' }, cookie)).status, 200)
  await until(async () => {
    const s = await (await fetch(url + '/api/v1/inference', { headers: { cookie } })).json()
    return s.counts?.complete === 2
  })

  // Fire query #1 ("游") and immediately fire query #2 ("游泳") while #1 is still in flight
  const firstPromise = post('v1/search/vision', { query: '游', broad: false }, cookie).catch(() => null)
  await sleep(20)
  const secondRes = await post('v1/search/vision', { query: '游泳', broad: false }, cookie)
  assert.equal(secondRes.status, 200)
  const secondData = await secondRes.json()
  assert.equal(secondData.media.length, 1)
  assert.equal(secondData.media[0].title, 'b.jpg')
  await firstPromise

  // Structured timeout & offline responses instead of opaque 500
  failMode = 'timeout'
  const timeoutRes = await post('v1/search/vision', { query: '游泳', broad: false }, cookie)
  assert.equal(timeoutRes.status, 504)
  assert.equal((await timeoutRes.json()).code, 'timeout')

  failMode = 'offline'
  const offlineRes = await post('v1/search/vision', { query: '游泳', broad: false }, cookie)
  assert.equal(offlineRes.status, 503)
  assert.equal((await offlineRes.json()).code, 'offline')
})

test('enhanced OCR can upgrade existing photos, preserves old text on empty output and counts logical bytes', async (t) => {
  const { directory, database } = await fixture(t)
  const engine = {
    id: 'basic',
    photos: true,
    bundled: true,
    adaptive: true,
    stepMs: 2000,
    async *run(fd, done, signal, file, schedule, high) {
      const input = (await file.handle.readFile()).toString()
      yield { durationMs: 1 }
      yield {
        atMs: 0,
        text: high ? (input === 'tree' ? '树木\nTree' : '') : 'old',
        confidence: 1,
        preview: '/9j/2Q==',
      }
    },
  }
  let lib = await library(directory, database, engine, 0, undefined, true, ai)
  t.after(() => lib.close())
  await lib.scan()
  lib.ocr.configure('install')
  const batch = { scope: 'all', kind: 'photo', action: 'start', auto: false }
  assert.equal((await lib.batch(batch)).added, 2)
  const complete = () => lib.ocr.status([]).counts.complete === 2
  await until(complete)
  const initial = lib.pluginBytes().ocr
  assert.equal(initial, 14)
  await assert.rejects(lib.batch({ ...batch, upgrade: true }), { status: 400 })
  assert.ok(lib.ocr.setEnhanced(true))
  await assert.rejects(lib.batch({ ...batch, upgrade: true, kind: 'video' }), { status: 400 })
  assert.equal((await lib.batch({ ...batch, upgrade: true })).added, 2)
  await until(complete)
  assert.equal((await lib.ocr.search({ query: '树木 Tree' })).hits.length, 1)
  assert.equal((await lib.ocr.search({ query: 'old' })).hits.length, 1)
  assert.equal(lib.pluginBytes().ocr, 22)
  assert.equal((await lib.batch({ ...batch, upgrade: true })).added, 0)
  lib.close()
  lib = await library(directory, database, engine)
  await lib.scan()
  assert.equal(lib.pluginBytes().ocr, 22)
  const [hit] = (await lib.ocr.search({ query: '树木' })).hits
  lib.ocr.change(hit.mediaId, 'delete')
  assert.equal(lib.pluginBytes().ocr, 7)
})

test('model API enforces sign-in and origin, reports temporary storage without divulging paths', async (t) => {
  const config = await fixture(t)
  const app = await createApp({ ...config, ai, previewOptions })
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve))
  t.after(() => app.close())
  const url = 'http://127.0.0.1:' + app.address().port
  let cookie = ''
  const post = (path, body, headers = {}) =>
    fetch(url + '/api/' + path, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', cookie, ...headers },
    })
  assert.equal((await post('v1/inference', { action: 'install' })).status, 401)
  cookie = (
    await post('setup', { username: 'owner', code: config.password, password: crypto.randomUUID() })
  ).headers
    .get('set-cookie')
    .split(';')[0]
  assert.equal(
    (await post('v1/inference', { action: 'install' }, { origin: 'https://invalid.example' })).status,
    403,
  )
  assert.equal(
    (await post('v1/inference', { action: 'install' }, { 'Content-Type': 'text/plain' })).status,
    415,
  )
  assert.equal((await post('v1/inference', { action: 'install' })).status, 200)
  assert.equal((await post('v1/search/vision', { query: '' })).status, 400)
  assert.equal((await post('v1/search/vision', { query: 'a'.repeat(257) })).status, 400)
  const info = await (await fetch(url + '/api/v1/resources', { headers: { cookie } })).json()
  assert.equal(info.workers.vision.tempFiles, 2)
  assert.equal(info.workers.vision.tempBytes, 77)
  assert.equal(info.workers.vision.peakRss, 8192)
  assert.ok(!JSON.stringify(info).includes(config.directory))
  const offline = localInference(join(config.directory, 'not-running.sock'))
  assert.equal(await offline.status(), null)
  const report = await resourceReport(config.database, undefined, offline)()
  assert.equal(report.workers.vision.tempBytes, null)
})

test('semantic ranking discounts high generic similarity even above the raw cutoff', async (t) => {
  const { directory, database } = await fixture(t)
  const fake = {
    ...ai,
    async run(kind, data) {
      const v = Array(768).fill(0)
      if (kind === 'text') v[data.toString() === '一张图片' ? 1 : 0] = 1
      else {
        // The generic card has higher raw similarity. Low-specificity
        // candidates should not displace a better match in the normal mode.
        const [raw, neutral] = data.toString() === 'dog' ? [0.065, 0.035] : [0.082, 0.078]
        v[0] = raw
        v[1] = neutral
        v[2] = Math.sqrt(1 - raw ** 2 - neutral ** 2)
      }
      return v
    },
  }
  const app = await library(directory, database, undefined, 0, previewOptions, true, fake)
  t.after(() => app.close())
  await app.scan()
  app.vision.configure('install')
  await app.visionBatch({ scope: 'all', action: 'start' })
  await until(() => app.vision.status().counts.complete === 2)
  const search = async (broad) =>
    (await app.vision.search('小狗', new AbortController().signal, broad)).map(
      (hit) => app.describe(hit.id).title,
    )
  assert.deepEqual(await search(false), ['a.jpg'])
  assert.deepEqual(await search(true), ['b.jpg', 'a.jpg'])
})

test('priorities persist for selected jobs only, including previously queued work and excluding manual pauses', async (t) => {
  const { directory, database } = await fixture(t)
  await mkdir(join(directory, 'trip'))
  await writeFile(join(directory, 'trip', 'a.mp4'), 'trip')
  const engine = { id: 'basic', photos: true, stepMs: 2000 }
  const make = () => library(directory, database, engine, 0, previewOptions, true, ai)
  let lib = await make()
  t.after(() => lib.close())
  await lib.reorder({ action: 'automatic', enabled: false })
  const items = await lib.scan()
  await lib.reorder({ action: 'automatic', enabled: true })
  const plugins = [
    'onepic.video',
    'onepic.ocr',
    'onepic.vision',
    'onepic.duplicates',
    'onepic.scenes',
    'onepic.faces',
  ]
  for (const order of [
    null,
    [],
    plugins.slice(1),
    [plugins[0], plugins[1], plugins[1]],
    [...plugins.slice(1), 'bad'],
  ]) {
    await assert.rejects(lib.reorder({ action: 'order', order }), { status: 400 })
  }
  await lib.reorder({ action: 'order', order: plugins })
  const mount = lib.folders().folders[0].id
  const scope = { mount, ...(await lib.browse(mount, { relative: 'trip' })).current }
  for (const target of [lib.vision, lib.vision.video]) {
    target.configure('install')
    target.configure('pause')
  }
  lib.ocr.suspend(true)
  const start = { action: 'start', scope: 'all', auto: false }
  const text = { ...start, kind: 'photo' }
  await assert.rejects(lib.batch({ ...text, priority: 2 }), { status: 400 })
  assert.equal((await lib.batch(text)).added, 2)
  assert.ok(lib.ocr.change(items.find((m) => m.title === 'a.jpg').id, 'pause'))
  assert.deepEqual(await lib.batch({ ...text, priority: true }), { added: 0, prioritized: 1 })
  assert.deepEqual(await lib.visionBatch({ ...start, priority: true }), {
    added: 2,
    prioritized: 2,
  })
  assert.equal((await lib.visionBatch({ ...start, target: 'video' })).added, 2)
  assert.equal((await lib.visionBatch({ action: 'plan', scope, target: 'video' })).pending, 1)
  assert.deepEqual(await lib.visionBatch({ ...start, target: 'video', scope, priority: true }), {
    added: 0,
    prioritized: 1,
  })
  const order = () => lib.priorities().map((b) => [b.plugin, b.remaining])
  assert.deepEqual(order(), [
    ['onepic.video', 1],
    ['onepic.vision', 2],
    ['onepic.ocr', 1],
  ])
  const [clip, picture, ocr] = lib.priorities()
  assert.deepEqual(clip.scope, { mount, relative: 'trip' })
  await lib.reorder({ action: 'top', id: ocr.id })
  await assert.rejects(lib.reorder({ action: 'top', id: ocr.id }), { status: 409 })
  await lib.reorder({ action: 'normal', id: picture.id })
  lib.close()
  lib = await make()
  assert.deepEqual(lib.queuePolicy(), { automatic: true, order: plugins })
  await writeFile(join(directory, 'trip', 'new.mp4'), 'video')
  await writeFile(join(directory, 'other.mp4'), 'outside')
  await writeFile(join(directory, 'new.jpg'), 'new photo')
  await lib.scan()
  assert.deepEqual(lib.ocr.status([]).counts, { queued: 4, paused: 1 })
  assert.deepEqual(lib.vision.video.status().counts, { queued: 4 })
  assert.deepEqual(lib.vision.status().counts, { queued: 3 })
  assert.deepEqual(order(), [
    ['onepic.ocr', 1],
    ['onepic.video', 1],
  ])
  await writeFile(join(directory, 'trip', 'a.mp4'), 'replaced')
  await lib.scan()
  assert.deepEqual(order(), [['onepic.ocr', 1]])
  assert.equal(lib.vision.video.status().counts.queued, 4)
  await lib.reorder({ action: 'normal', id: lib.priorities()[0].id })
  assert.deepEqual(order(), [])
  assert.equal(lib.ocr.status([]).suspended, true)
  await lib.visionBatch({ ...start, target: 'video', priority: true })
  lib.vision.video.configure('uninstall')
  assert.deepEqual(order(), [])
})

test('a video gives way at a committed frame, resumes, and returns one best timestamp per clip', async (t) => {
  const { directory, database } = await fixture(t)
  const entered = Promise.withResolvers(),
    gate = Promise.withResolvers()
  const order = []
  const render = async ({ handle }, signal, kind, atMs) => {
    assert.equal(kind, 'videoVision')
    const name = (await handle.readFile()).toString()
    order.push([name, atMs])
    if (!atMs && name === 'video') {
      entered.resolve()
      await gate.promise
    }
    return { seconds: name === 'video' ? 11 : 1, jpeg: Buffer.from(atMs === 10000 ? 'tree' : 'dog') }
  }
  const lib = await library(directory, database, undefined, 0, { render }, true, ai)
  t.after(() => {
    gate.resolve()
    lib.close()
  })
  await lib.scan()
  lib.vision.video.configure('install')
  const start = { target: 'video', action: 'start', scope: 'all' }
  await lib.visionBatch(start)
  await entered.promise
  await mkdir(join(directory, 'trip'))
  await writeFile(join(directory, 'trip', 'next.mov'), 'priority')
  await lib.scan()
  const mount = lib.folders().folders[0].id
  const scope = { mount, ...(await lib.browse(mount, { relative: 'trip' })).current }
  assert.equal((await lib.visionBatch({ ...start, priority: true, scope })).prioritized, 1)
  gate.resolve()
  await until(() => lib.vision.video.status().counts.complete === 2)
  assert.deepEqual(order, [
    ['video', 0],
    ['priority', 0],
    ['video', 5000],
    ['video', 10000],
  ])
  assert.deepEqual(lib.priorities(), [])
  assert.equal(lib.pluginBytes().video, 4 * 3072)
  assert.equal(lib.pluginBytes().vision, 0)
  const search = (q) => lib.vision.search(q, new AbortController().signal, true)
  const [hit] = await search('tree')
  assert.equal(hit.atMs, 10000)
  assert.equal(lib.vision.hasFrame(hit.id, hit.version, 5001), false)
  assert.equal((await search('dog')).length, 2)
  lib.vision.video.configure('uninstall')
  await assert.rejects(search('tree'), { status: 409 })
  lib.vision.video.configure('install')
  assert.equal((await search('tree')).length, 1)
  await writeFile(join(directory, 'c.mp4'), 'replacement')
  assert.equal((await search('tree')).length, 0)
  await lib.scan()
  assert.equal(lib.pluginBytes().video, 3072)
  lib.vision.video.configure('uninstall', true)
  assert.equal(lib.pluginBytes().video, 0)
})

test('video-only API authenticates reordering and serves only indexed timestamps of the current file', async (t) => {
  const config = await fixture(t)
  const render = async (_file, _signal, kind, ms) => {
    assert.equal(kind, 'videoVision')
    return { jpeg: Buffer.from(ms === 5000 ? 'tree' : 'dog'), seconds: 7 }
  }
  const app = await createApp({ ...config, ai, previewOptions: { render } })
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve))
  t.after(() => app.close())
  const base = 'http://127.0.0.1:' + app.address().port
  let cookie = ''
  const post = (path, body, headers = {}) =>
    fetch(base + '/api/' + path, {
      method: 'POST',
      headers: { cookie, 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    })
  assert.equal((await post('v1/priority', {})).status, 401)
  cookie = (
    await post('setup', { username: 'owner', code: config.password, password: crypto.randomUUID() })
  ).headers
    .get('set-cookie')
    .split(';')[0]
  const target = 'video'
  const configure = (action) => post('v1/inference', { action, target })
  assert.equal((await configure('install')).status, 200)
  await configure('pause')
  const start = { target, scope: 'all', action: 'start', priority: true }
  assert.deepEqual(await (await post('v1/vision/batch', start)).json(), { added: 1, prioritized: 1 })
  const state = await (await post('v1/ocr/status', { ids: [] })).json()
  const id = state.priority[0].id
  const top = { action: 'top', id }
  assert.equal((await post('v1/priority', top, { origin: 'https://example.invalid' })).status, 403)
  assert.equal((await post('v1/priority', { ...top, id: -1 })).status, 400)
  assert.equal((await post('v1/priority', top)).status, 200)
  assert.equal((await post('v1/priority', top)).status, 409)
  await configure('resume')
  await until(
    async () =>
      (await (await fetch(base + '/api/v1/inference', { headers: { cookie } })).json()).video.counts
        .complete === 1,
  )
  const hit = (await (await post('v1/search/vision', { query: 'tree' })).json()).media[0]
  assert.equal(hit.atMs, 5000)
  assert.ok(hit.poster.endsWith('/5000.jpg'))
  const image = (url) => fetch(base + url, { headers: { cookie } })
  assert.equal((await fetch(base + hit.poster)).status, 401)
  assert.equal((await image(hit.poster.replace('/5000.jpg', '/4999.jpg'))).status, 404)
  assert.equal(await (await image(hit.poster)).text(), 'tree')
  await writeFile(join(config.directory, 'c.mp4'), 'changed')
  assert.equal((await image(hit.poster)).status, 404)
  await configure('uninstall')
  assert.equal((await image(hit.poster)).status, 404)
})

test('plugin rank wins across queues even when the lower plugin has a newer boosted folder', async (t) => {
  const { directory, database } = await fixture(t)
  await mkdir(join(directory, 'trip'))
  await writeFile(join(directory, 'trip', 'first.jpg'), 'first')
  const order = []
  const lib = await library(
    directory,
    database,
    undefined,
    0,
    {
      render: async ({ handle }) => {
        const jpeg = await handle.readFile()
        order.push(jpeg.toString())
        return { jpeg, seconds: 1 }
      },
    },
    true,
    ai,
  )
  t.after(() => lib.close())
  await lib.scan()
  const mount = lib.folders().folders[0].id
  const scope = { mount, ...(await lib.browse(mount, { relative: 'trip' })).current }
  for (const control of [lib.vision, lib.vision.video]) assert(control.configure('install'))
  // Hold both leases at the resource gate. Reordering must affect already waiting work.
  const stop = Promise.withResolvers()
  t.after(() => stop.resolve())
  const blocker = lib.workload.run('query', new AbortController().signal, () => stop.promise)
  const start = { action: 'start', scope: 'all' }
  await lib.visionBatch(start)
  await lib.visionBatch({ ...start, target: 'video' })
  await until(() => lib.workload.status().waiting === 2)
  await lib.reorder({
    action: 'order',
    order: [
      'onepic.video',
      'onepic.vision',
      'onepic.ocr',
      'onepic.duplicates',
      'onepic.scenes',
      'onepic.faces',
    ],
  })
  assert.equal((await lib.visionBatch({ ...start, scope, priority: true })).prioritized, 1)
  stop.resolve()
  await blocker
  await until(
    () => lib.vision.status().counts.complete === 3 && lib.vision.video.status().counts.complete === 1,
  )
  assert.deepEqual(order.slice(0, 2), ['video', 'first'])
  assert.deepEqual(lib.priorities(), [])
})

test('detail pagination is independent for OCR and video frames, with no new model work', async (t) => {
  const { directory, database } = await fixture(t)
  const engine = {
    id: 'sample',
    stepMs: 2000,
    async *run() {
      yield { durationMs: 45000 }
      for (let n = 0; n < 23; n++)
        yield { atMs: n * 2000, text: '片段 ' + n, confidence: 1, preview: '/9j/2Q==' }
    },
  }
  let calls = 0
  const lib = await library(
    directory,
    database,
    engine,
    0,
    {
      // Pin available capacity so a busy CI host cannot throttle nine mock frames
      // past the worker deadline. Adaptive throttling has its own workload tests.
      sample: () => ({
        host: { cores: 4, cpu: 0.1, memory: { total: 8 * 1024 ** 3, used: 4 * 1024 ** 3 } },
        container: {
          isolated: true,
          cores: 2,
          cpu: 0.1,
          memory: { total: 768 * 1024 ** 2, used: 80 * 1024 ** 2 },
        },
      }),
      render: async () => ({ jpeg: Buffer.from('tree'), seconds: 45 }),
    },
    true,
    {
      ...ai,
      async run(...args) {
        calls++
        return ai.run(...args)
      },
    },
  )
  t.after(() => lib.close())
  const movie = (await lib.scan()).find((m) => m.video)
  assert.equal((await lib.insights(movie)).vision, undefined)
  lib.vision.video.configure('install')
  assert.equal((await lib.insights(movie)).vision.state, 'pending')
  const action = { scope: 'all', action: 'start' }
  await lib.batch({ ...action, kind: 'video' })
  await lib.visionBatch({ ...action, target: 'video' })
  await until(() => lib.vision.video.status().counts.complete && lib.ocr.status([]).counts.complete)
  const before = calls
  const first = await lib.insights(movie)
  assert.equal(first.vision.next, 35000)
  assert.equal(first.text.next, 14000)
  const second = await lib.insights({ ...movie, frameAfter: first.vision.next })
  assert.deepEqual(second.text, first.text)
  assert.equal(second.vision.next, null)
  assert.equal(second.vision.entries[0].atMs, 40000)
  const more = await lib.insights({ ...movie, textAfter: first.text.next })
  assert.equal(more.text.entries[0].text, '片段 8')
  assert.deepEqual(more.vision, first.vision)
  assert.equal(calls, before)
  lib.vision.video.configure('uninstall')
  assert.equal((await lib.insights(movie)).vision, undefined)
})
