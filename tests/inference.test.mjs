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
  cookie = (await post('login', { password: config.password })).headers.get('set-cookie').split(';')[0]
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
