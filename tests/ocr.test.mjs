import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, writeFile, readFile, rm, unlink, symlink, copyFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { library } from '../server/library.mjs'
import { createApp } from '../server/main.mjs'
import { rapidOCR } from '../server/rapidocr.mjs'

async function fixture(t) {
  const base = await mkdtemp(join(tmpdir(), 'onepic-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const directory = join(base, 'media')
  const path = join(directory, 'clip.mp4')
  await mkdir(directory)
  await writeFile(path, 'example')
  await writeFile(join(directory, 'cover.jpg'), 'picture')
  return { directory, path, database: join(base, 'catalog.db'), password: randomUUID() }
}
async function until(check, timeout = 3000) {
  const deadline = Date.now() + timeout
  while (!(await check())) {
    if (Date.now() > deadline) assert.fail('Timed out waiting for OCR state')
    await wait(12)
  }
}

const preview = Buffer.from([255, 216, 255, 217]).toString('base64')
const lines = ['单号 0042', '单号 0042', '', '单号 0042', 'A_B%']
const frame = (i) => ({ atMs: i * 2000, text: lines[i], confidence: 0.9, preview })
const engine = {
  id: 'fixture-v1',
  stepMs: 2000,
  async *run(fd, done) {
    yield { durationMs: 10000 }
    for (let i = done; i < lines.length; i++) yield frame(i)
  },
}

test('authenticated, paged, literal OCR search, thumbnail isolation and file revocation', async (t) => {
  const options = await fixture(t)
  const app = await createApp({ ...options, recognizer: engine })
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve))
  t.after(() => app.close())
  const url = 'http://127.0.0.1:' + app.address().port
  const base = '/api/v1/ocr'
  const query = '/api/v1/search/ocr'
  const login = await fetch(url + '/api/setup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'owner', code: options.password, password: crypto.randomUUID() }),
  })
  const cookie = login.headers.get('set-cookie').split(';')[0]
  const call = (path, method = 'GET', data) =>
    fetch(url + path, {
      method,
      headers: { cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    })
  const search = async (data) => (await call(query, 'POST', data)).json()
  assert.equal((await call('/api/v1/priority', 'POST', { action: 'automatic', enabled: false })).status, 200)
  const media = await (await call('/api/media')).json()
  const id = media.find((m) => m.video).id
  const task = base + '/' + id
  assert.equal((await fetch(url + base)).status, 401)
  assert.equal((await fetch(url + task, { method: 'POST' })).status, 401)
  assert.equal((await fetch(url + query, { method: 'POST' })).status, 401)
  assert.equal((await call(base + '/' + media.find((m) => !m.video).id, 'POST')).status, 404)
  assert.equal((await fetch(url + task, { method: 'POST', headers: { cookie } })).status, 415)
  const toggle = '/api/v1/plugins/ocr'
  assert.equal((await call(toggle, 'POST', { suspended: 'false' })).status, 400)
  assert.equal((await call(toggle, 'POST', { suspended: true })).status, 200)
  assert.equal((await call(task, 'POST')).status, 200)
  assert.equal((await (await call(base)).json()).jobs[0].state, 'queued')
  assert.equal((await call(toggle, 'POST', { suspended: false })).status, 200)
  await until(async () => (await (await call(base)).json()).jobs[0].state === 'complete')
  assert.equal((await call(task, 'POST')).status, 200)
  assert.equal((await call(query, 'POST', { query: '' })).status, 400)
  assert.equal((await call(query, 'POST', { query: '单号', limit: 1000 })).status, 400)
  assert.equal((await call(query, 'POST', { query: '单号', mediaId: '../private' })).status, 400)
  const first = await search({ query: '0042', limit: 1 })
  assert.equal(first.nextOffset, 1)
  assert.deepEqual(first.hits, [
    { mediaId: id, atMs: 0, lastMs: 2000, text: '单号 0042', confidence: 0.9, preview: task + '/0.jpg' },
  ])
  const withMedia = await search({ query: '0042', includeMedia: true })
  assert.deepEqual(
    withMedia.media,
    media.filter((item) => item.id === id),
  )
  const second = await search({ query: '0042', offset: first.nextOffset, limit: 1 })
  assert.equal(second.hits[0].atMs, 6000)
  assert.equal(second.nextOffset, null)
  assert.equal((await search({ query: 'a_b%' })).hits.length, 0)
  assert.equal((await search({ query: '%' })).hits.length, 1)
  assert.equal((await search({ query: '', mediaId: id })).hits.length, 3)
  const thumb = first.hits[0].preview
  assert.equal((await fetch(url + thumb)).status, 401)
  const jpg = await call(thumb)
  assert.equal(jpg.headers.get('content-type'), 'image/jpeg')
  assert.equal(jpg.headers.get('cache-control'), 'no-store')
  assert.equal(Buffer.from(await jpg.arrayBuffer()).toString('base64'), preview)
  await unlink(options.path)
  await symlink(options.database, options.path)
  assert.equal((await call(thumb)).status, 404)
  assert.deepEqual((await search({ query: '0042' })).hits, [])
  assert.deepEqual((await (await call(base)).json()).jobs, [])
})

test('checkpoints survive restart and pause, discard late frames and invalidate changed files', async (t) => {
  const options = await fixture(t)
  const starts = []
  const controlled = {
    ...engine,
    async *run(fd, done, signal) {
      starts.push(done)
      yield { durationMs: 10000 }
      yield frame(done)
      if (done < 2) {
        if (!signal.aborted)
          await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
        yield frame(done + 1)
      } else for (let i = done + 1; i < lines.length; i++) yield frame(i)
    },
  }
  let lib
  const start = async () => {
    lib = await library(options.directory, options.database, controlled)
    await lib.reorder({ action: 'automatic', enabled: false })
    return (await lib.scan()).find((m) => m.video).id
  }
  const id = await start()
  const job = () => lib.ocr.status().jobs[0]
  lib.ocr.change(id, 'start')
  lib.ocr.change(id, 'start')
  await until(() => job().done === 1)
  lib.ocr.change(id, 'pause')
  lib.close()
  await start()
  assert.equal(job().state, 'paused')
  assert.equal(job().done, 1)
  lib.ocr.change(id, 'start')
  await until(() => job().done === 2)
  lib.close()
  await start()
  await until(() => job().state === 'complete')
  assert.deepEqual(starts, [0, 1, 2])
  assert.equal(job().done, 5)
  assert.equal((await lib.ocr.search({ query: '0042' })).hits.length, 2)
  await writeFile(options.path, 'replaced media')
  await lib.scan()
  assert.equal(job(), undefined)
  assert.equal((await lib.ocr.search({ query: '0042' })).hits.length, 0)
  lib.ocr.change(id, 'start')
  await until(() => job().done === 1)
  lib.ocr.change(id, 'delete')
  await wait(25)
  assert.equal(job(), undefined)
  assert.equal((await lib.ocr.search({ query: '0042' })).hits.length, 0)
  assert.equal(await readFile(options.path, 'utf8'), 'replaced media')
  lib.close()
})

test('invalid plugin output fails closed and a disabled worker cannot launch jobs', async (t) => {
  const { directory, database } = await fixture(t)
  const bad = {
    ...engine,
    async *run() {
      yield { durationMs: 10000 }
      yield frame(4)
    },
  }
  const lib = await library(directory, database, bad)
  const id = (await lib.scan()).find((m) => m.video).id
  lib.ocr.change(id, 'start')
  await until(() => lib.ocr.status().jobs[0].state === 'failed')
  assert.equal(lib.ocr.status().jobs[0].done, 0)
  lib.close()
  const disabled = await library(directory, database)
  await disabled.scan()
  assert.equal(disabled.ocr.change(id, 'start'), false)
  assert.equal(disabled.ocr.status().engine, null)
  disabled.close()
})

const python = process.env.ONEPIC_OCR_PYTHON
test(
  'CPU integration reads Chinese text from the sample video without using its labels',
  { skip: !python },
  async (t) => {
    const { path, directory, database } = await fixture(t)
    await copyFile(new URL('../public/demo/2.mp4', import.meta.url), path)
    const lib = await library(directory, database, rapidOCR(python))
    t.after(() => lib.close())
    const id = (await lib.scan()).find((m) => m.video).id
    lib.ocr.change(id, 'start')
    const job = () => lib.ocr.status().jobs[0]
    await until(() => ['failed', 'complete'].includes(job().state), 60000)
    assert.equal(job().state, 'complete')
    assert.equal(job().done, 8)
    const { hits } = await lib.ocr.search({ query: '海边' })
    assert.equal(hits.length, 1)
    assert.equal(hits[0].atMs, 8000)
    assert.ok((await lib.ocr.preview(id, 8000)).length > 100)
  },
)

test('bundled OCR installs per library, does not auto-start and revokes access on uninstall', async (t) => {
  const { directory, database } = await fixture(t)
  let calls = 0
  const recognizer = {
    ...engine,
    bundled: true,
    photos: true,
    async *run(_fd, done, signal, file) {
      calls++
      assert.equal(file.type, 'image/jpeg')
      yield { durationMs: 1 }
      if (!done) yield frame(0)
    },
  }
  let lib = await library(directory, database, recognizer)
  t.after(() => lib.close())
  const { id } = (await lib.scan()).find((m) => !m.video)
  assert.equal(lib.ocr.status().bundled, engine.id)
  assert.equal(lib.ocr.status().engine, null)
  assert.equal(lib.ocr.change(id, 'start'), false)
  assert.equal(lib.ocr.configure('unknown'), false)
  assert.ok(lib.ocr.configure('install'))
  assert.equal(lib.ocr.status().photos, true)
  assert.equal(calls, 0)
  assert.ok(lib.ocr.change(id, 'start'))
  await until(() => lib.ocr.status().jobs[0]?.state === 'complete')
  const find = () => lib.ocr.search({ query: '0042' })
  assert.equal((await find()).hits[0].mediaId, id)
  lib.close()
  lib = await library(directory, database, recognizer)
  await lib.scan()
  assert.ok(lib.ocr.enabled)
  assert.equal((await find()).hits[0].atMs, 0)
  assert.ok(lib.ocr.configure('uninstall'))
  assert.equal(lib.ocr.enabled, false)
  assert.equal(await find(), null)
  assert.equal(await lib.ocr.preview(id, 0), undefined)
  lib.close()
  lib = await library(directory, database, recognizer)
  await lib.scan()
  assert.equal(lib.ocr.enabled, false)
  assert.ok(lib.ocr.configure('install'))
  assert.equal((await find()).hits.length, 1)
  assert.equal(calls, 1)
  await unlink(join(directory, 'cover.jpg'))
  await lib.scan()
  assert.equal((await find()).hits.length, 0)
})

test('uninstall interrupts an active OCR lease, ignores late results and can resume', async (t) => {
  const { directory, database } = await fixture(t)
  const signals = []
  const recognizer = {
    ...engine,
    bundled: true,
    async *run(_fd, done, signal) {
      signals.push(signal)
      yield { durationMs: 2000 }
      if (signals.length === 1) await wait(120)
      yield frame(0)
    },
  }
  const lib = await library(directory, database, recognizer)
  t.after(() => lib.close())
  const { id } = (await lib.scan()).find((m) => m.video)
  lib.ocr.configure('install')
  lib.ocr.change(id, 'start')
  await until(() => signals.length === 1)
  lib.ocr.configure('uninstall')
  assert.ok(signals[0].aborted)
  await wait(150)
  lib.ocr.configure('install')
  await until(() => lib.ocr.status().jobs[0]?.state === 'complete')
  assert.equal(signals.length, 2)
  assert.equal((await lib.ocr.search({ query: '0042' })).hits.length, 1)
})

test('folder batch honors scope, selection tokens, paused jobs, new scans and restart', async (t) => {
  const { directory, database } = await fixture(t)
  const name = 'a_%',
    dir = join(directory, name)
  await mkdir(join(dir, 'sub'), { recursive: true })
  await mkdir(dir + '2')
  for (const file of ['photo.png', 'movie.mp4', 'sub/b.jpg']) await writeFile(join(dir, file), 'test')
  await writeFile(join(dir + '2', 'other.png'), 'other')
  const start = () => library(directory, database, { ...engine, photos: true })
  let lib = await start()
  t.after(() => lib.close())
  await lib.reorder({ action: 'automatic', enabled: false })
  const items = await lib.scan()
  const root = lib.folders().folders[0]
  const scope = { mount: root.id, ...(await lib.browse(root.id, { relative: name })).current }
  const rule = { scope, kind: 'photo' }
  lib.ocr.suspend(true)
  assert.equal((await lib.batch({ ...rule, action: 'plan' })).count, 2)
  await assert.rejects(lib.batch({ ...rule, scope: { ...scope, token: '0'.repeat(64) }, action: 'plan' }), {
    status: 409,
  })
  await assert.rejects(lib.batch({ ...rule, scope: { ...scope, relative: '../' }, action: 'start' }), {
    status: 400,
  })
  assert.equal((await lib.batch({ ...rule, action: 'start' })).added, 2)
  const id = items.find((m) => m.title === 'photo.png').id
  assert.ok(lib.ocr.change(id, 'pause'))
  assert.equal((await lib.batch({ ...rule, action: 'start', auto: false })).added, 0)
  assert.equal(lib.ocr.status([id]).jobs.length, 1)
  assert.deepEqual(lib.ocr.status([]).counts, { paused: 1, queued: 1 })
  await lib.reorder({ action: 'automatic', enabled: true })
  lib.close()
  lib = await start()
  await writeFile(join(dir, 'more.jpg'), 'extra')
  await writeFile(join(dir, 'other.mp4'), 'extra')
  await lib.scan()
  assert.deepEqual(lib.ocr.status([]).counts, { paused: 1, queued: 3 })
  assert.equal(lib.ocr.status([]).jobs.length, 0)
  assert.equal(lib.page({ ocr: 'complete' }).total, 0)
  lib.ocr.suspend(false)
  await until(() => lib.ocr.status([]).counts.complete === 3)
  assert.equal(lib.page({ ocr: 'complete' }).total, 3)
  assert.equal(lib.page({ ocr: 'unfinished' }).total, items.length - 1)
  lib.ocr.change(id, 'delete')
  await lib.scan()
  assert.equal(lib.ocr.status([id]).jobs.length, 0)
  await lib.reorder({ action: 'automatic', enabled: false })
  await writeFile(join(dir, 'skip.png'), 'later')
  await lib.scan()
  assert.deepEqual(lib.ocr.status([]).counts, { complete: 3 })
  assert.equal((await lib.batch({ action: 'plan', scope: 'all', kind: 'all' })).count, items.length)
})

test('resource and batch routes require authentication and compact status is bounded', async (t) => {
  const options = await fixture(t)
  const app = await createApp({ ...options, recognizer: engine })
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve))
  t.after(() => app.close())
  const url = 'http://127.0.0.1:' + app.address().port
  let cookie = ''
  function request(path, body, extra) {
    return fetch(url + '/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { cookie, 'Content-Type': 'application/json', ...extra },
      body: JSON.stringify(body),
    })
  }
  const batch = 'v1/ocr/batch',
    status = 'v1/ocr/status'
  const rule = { action: 'start', scope: 'all', kind: 'video', auto: false }
  assert.equal((await request('v1/resources')).status, 401)
  assert.equal((await request(batch, rule)).status, 401)
  const login = await request('setup', {
    username: 'owner',
    code: options.password,
    password: crypto.randomUUID(),
  })
  cookie = login.headers.get('set-cookie').split(';')[0]
  assert.equal((await request('v1/priority', { action: 'automatic', enabled: 'true' })).status, 400)
  assert.equal((await request('v1/priority', { action: 'automatic', enabled: false })).status, 200)
  await request('media')
  assert.equal((await request(batch, { ...rule, auto: true })).status, 400)
  assert.equal((await request(batch, rule, { origin: 'https://wrong.invalid' })).status, 403)
  assert.equal((await request(batch, { ...rule, kind: 'photo' })).status, 400)
  assert.equal((await request(batch, { ...rule, scope: null })).status, 400)
  assert.equal((await request(status, { ids: Array(257).fill('0'.repeat(64)) })).status, 400)
  assert.equal((await (await request(batch, rule)).json()).added, 1)
  const result = await (await request(status, { ids: [] })).json()
  assert.equal(result.policy.automatic, false)
  assert.deepEqual(result.jobs, [])
  assert.ok(result.counts.running || result.counts.complete)
  const report = await (await request('v1/resources')).json()
  assert.ok(report.disk.total > 0 && report.startedAt > 0)
  assert.ok(!JSON.stringify(report).includes(options.directory))
})

test('slimmed video OCR hits store zero preview bytes and render frames on demand via previews', async (t) => {
  const options = await fixture(t)
  const fatPreview = Buffer.concat([Buffer.from([255, 216]), Buffer.alloc(300, 1), Buffer.from([255, 217])]).toString(
    'base64',
  )
  const onDemandJpeg = Buffer.from([255, 216, 1, 2, 3, 255, 217])
  const calls = []
  const recognizer = {
    ...engine,
    async *run(_fd, done) {
      yield { durationMs: 6000 }
      for (let i = done; i < 3; i++)
        yield { atMs: i * 2000, text: i === 2 ? '字幕命中' : '', confidence: 0.95, preview: i === 2 ? fatPreview : '' }
    },
  }
  const previewOptions = {
    render: async (_file, _signal, kind, atMs) => {
      calls.push({ kind, atMs })
      return { jpeg: onDemandJpeg, seconds: 6 }
    },
  }
  let app = await createApp({ ...options, recognizer, previewOptions })
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve))
  const callOn = (srv, cookie) => (path, body) =>
    fetch('http://127.0.0.1:' + srv.address().port + path, {
      method: body ? 'POST' : 'GET',
      headers: { cookie, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body && JSON.stringify(body),
    })
  let clip
  try {
    const setup = await callOn(app, '')('/api/setup', {
      username: 'owner',
      code: options.password,
      password: crypto.randomUUID(),
    })
    const cookie = setup.headers.get('set-cookie').split(';')[0]
    const call = callOn(app, cookie)
    const media = (await (await call('/api/v1/media/query', {})).json()).items
    clip = media.find((m) => m.video)
    await call('/api/v1/ocr/' + clip.id, {})
    await until(async () => (await (await call('/api/v1/ocr')).json()).jobs[0]?.state === 'complete')
  } finally {
    await new Promise((resolve) => app.close(resolve))
  }
  // Restart triggers reconcile(), which slims legacy >256B video OCR preview blobs to 0 bytes.
  const lib = await library(options.directory, options.database, recognizer, 0, previewOptions)
  t.after(() => lib.close())
  await lib.scan()
  const raw = await lib.ocr.preview(clip.id, 4000)
  assert.equal(raw.length, 0)
  // And serving /api/v1/ocr/:id/:atMs.jpg extracts the video frame on demand when preview is empty
  const pw = crypto.randomUUID()
  const opt2 = await fixture(t)
  const slimRecognizer = {
    ...engine,
    async *run(_fd, done) {
      yield { durationMs: 6000 }
      for (let i = done; i < 3; i++)
        yield { atMs: i * 2000, text: i === 2 ? '字幕命中' : '', confidence: 0.95, preview: '' }
    },
  }
  const app2 = await createApp({ ...opt2, recognizer: slimRecognizer, previewOptions })
  await new Promise((resolve) => app2.listen(0, '127.0.0.1', resolve))
  t.after(() => app2.close())
  const s2 = await callOn(app2, '')('/api/setup', { username: 'owner', code: opt2.password, password: pw })
  const c2 = s2.headers.get('set-cookie').split(';')[0]
  const req2 = callOn(app2, c2)
  const clip2 = (await (await req2('/api/v1/media/query', {})).json()).items.find((m) => m.video)
  await req2('/api/v1/ocr/' + clip2.id, {})
  await until(async () => (await (await req2('/api/v1/ocr')).json()).jobs[0]?.state === 'complete')
  const { hits } = await (await req2('/api/v1/search/ocr', { query: '字幕' })).json()
  assert.equal(hits.length, 1)
  const img = await req2(hits[0].preview)
  assert.equal(img.status, 200)
  assert.equal(img.headers.get('content-type'), 'image/jpeg')
  assert.deepEqual(Buffer.from(await img.arrayBuffer()), onDemandJpeg)
  assert.deepEqual(calls, [{ kind: 'scene', atMs: 4000 }])
})
