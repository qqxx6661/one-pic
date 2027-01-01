import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { library } from '../server/library.mjs'
import { createApp } from '../server/main.mjs'

const bytes = Buffer.from([255, 216, 1, 2, 3, 255, 217])
const fake = async () => ({ jpeg: bytes, seconds: 16 })
const signal = () => new AbortController().signal
const read = (store, row, token = signal()) => store.read(row.id, row.version, token)

async function setup(t, count = 1) {
  const root = await mkdtemp(join(tmpdir(), 'onepic-preview-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const directory = join(root, 'photos')
  await mkdir(directory)
  for (let i = 0; i < count; i++) await writeFile(join(directory, i + '.jpg'), 'sample')
  const database = join(root, 'library.sqlite')
  const cache = join(root, 'previews.sqlite')
  const open = (render = fake, extra) =>
    library(directory, database, null, 0, { render, delayMs: 0, ...extra })
  return { directory, database, open, cache, file: join(directory, '0.jpg') }
}

test('preview endpoints require a session, check stale paths even on hits, and explicitly confirm clearing', async (t) => {
  const { directory, database, file } = await setup(t)
  const password = randomUUID()
  const app = await createApp({ directory, database, password, previewOptions: { render: fake } })
  await new Promise((r) => app.listen(0, '127.0.0.1', r))
  t.after(() => app.close())
  const api = '/api/v1/previews'
  let cookie = ''
  const call = (url, data, headers) =>
    fetch('http://127.0.0.1:' + app.address().port + url, {
      method: data ? 'POST' : 'GET',
      headers: { cookie, 'Content-Type': 'application/json', ...headers },
      body: data ? JSON.stringify(data) : undefined,
    })
  assert.equal((await call(api)).status, 401)
  const login = await call('/api/setup', { username: 'owner', code: password, password: crypto.randomUUID() })
  cookie = login.headers.get('set-cookie').split(';')[0]
  const [row] = await (await call('/api/media')).json()
  assert.ok(row.poster.includes(row.version))
  assert.equal((await (await call(api)).json()).count, 0)
  assert.equal((await call(row.poster, null, { cookie: '' })).status, 401)
  assert.equal((await call(row.poster.replace(row.version, '0'.repeat(64)))).status, 404)
  assert.equal((await call(api, { action: 'pause' }, { origin: 'https://bad.invalid' })).status, 403)
  assert.equal((await call(api, { action: 'pause' }, { 'Content-Type': 'text/plain' })).status, 415)
  assert.equal((await call(api, { action: 'pause' })).status, 200)
  assert.equal((await call(row.poster)).status, 204)
  await call(api, { action: 'resume' })
  for (const result of ['miss', 'hit']) {
    const cover = await call(row.poster)
    assert.equal(cover.status, 200)
    assert.equal(cover.headers.get('X-OnePic-Cache'), result)
    assert.equal(cover.headers.get('X-OnePic-Duration'), '16')
    assert.equal(cover.headers.get('Cache-Control'), 'no-store')
    assert.equal(cover.headers.get('Content-Type'), 'image/jpeg')
    assert.deepEqual(Buffer.from(await cover.arrayBuffer()), bytes)
  }
  assert.equal((await call(api, { action: 'clear' })).status, 400)
  assert.equal((await call(api, { action: 'other' })).status, 400)
  assert.equal((await (await call(api)).json()).count, 1)
  await writeFile(file, 'changed')
  assert.equal((await call(row.poster)).status, 404)
  const [next] = await (await call('/api/media')).json()
  assert.notEqual(row.poster, next.poster)
  assert.equal((await (await call(api)).json()).count, 0)
  assert.equal((await call(next.poster)).status, 200)
  await unlink(file)
  await symlink(database, file)
  assert.equal((await call(next.poster)).status, 404)
  assert.equal((await (await call(api, { action: 'clear', confirm: true })).json()).count, 0)
  await call('/api/logout', {})
  assert.equal((await call(next.poster)).status, 401)
})

test('concurrent callers share work, cancellations drop queued work and no second decoder starts', async (t) => {
  const { open } = await setup(t, 4)
  let active = 0,
    peak = 0,
    calls = 0
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  const lib = await open(async () => {
    calls++
    peak = Math.max(++active, peak)
    started.resolve()
    await release.promise
    active--
    return fake()
  })
  t.after(() => lib.close())
  const items = await lib.scan()
  const store = lib.previews
  assert.equal(calls, 0)
  const a = new AbortController()
  const b = new AbortController()
  const first = read(store, items[0], a.signal)
  await started.promise
  const pending = [first, read(store, items[0]), read(store, items[1], b.signal), read(store, items[2])]
  for (let i = 0; store.status().queued < 2 && i < 100; i++) await sleep(5)
  assert.equal(store.status().queued, 2)
  a.abort()
  b.abort()
  assert.equal(store.status().queued, 1)
  release.resolve()
  const results = await Promise.all(pending)
  assert.equal(results[1].cache, 'miss')
  assert.equal(results[2].status, 204)
  assert.equal(results[3].cache, 'miss')
  assert.equal(calls, 2)
  assert.equal(peak, 1)
  assert.equal(store.status().count, 2)
})

test('a stale decoder cannot repopulate the cache after clearing or changing an original', async (t) => {
  const { open, file } = await setup(t)
  let started = Promise.withResolvers()
  let release = Promise.withResolvers()
  const lib = await open(async () => {
    started.resolve()
    await release.promise
    return fake()
  })
  t.after(() => lib.close())
  const [row] = await lib.scan()
  const store = lib.previews
  const pending = read(store, row)
  await started.promise
  store.control('clear')
  release.resolve()
  assert.equal((await pending).status, 204)
  started = Promise.withResolvers()
  release = Promise.withResolvers()
  const next = read(store, row)
  await started.promise
  await writeFile(file, 'different')
  release.resolve()
  assert.equal((await next).status, 404)
  assert.equal(store.status().count, 0)
})

test('pause and hits survive restart, cache evicts under pressure, clearing releases space', async (t) => {
  const { open, cache, file, directory } = await setup(t, 12)
  const big = async () => ({ jpeg: Buffer.alloc(160 * 1024), seconds: null })
  let lib = await open(big, { limitMiB: 1 })
  const rows = await lib.scan()
  const empty = (await stat(cache)).size
  for (const row of rows) {
    assert.equal((await read(lib.previews, row)).cache, 'miss')
    assert.ok((await stat(cache)).size <= 1048576)
  }
  assert.ok(lib.previews.status().count < 12)
  lib.previews.control('pause')
  lib.close()
  lib = await open(big, { limitMiB: 1 })
  t.after(() => lib.close())
  await lib.scan()
  assert.equal(lib.previews.status().paused, true)
  assert.equal((await read(lib.previews, rows.at(-1))).cache, 'hit')
  assert.equal((await read(lib.previews, rows[0])).status, 204)
  lib.previews.control('clear')
  assert.equal((await stat(cache)).size, empty)
  assert.equal((await readdir(directory)).length, 12)
  assert.equal(await readFile(file, 'utf8'), 'sample')
})

test('invalid settings and unsafe cache links are rejected, damaged inputs have a retry cooldown', async (t) => {
  const { open, file, cache } = await setup(t)
  await assert.rejects(open(fake, { limitMiB: 0 }), /CACHE_MB/)
  await assert.rejects(open(fake, { delayMs: -1 }), /DELAY_MS/)
  await symlink(file, cache)
  await assert.rejects(open(), /private state/)
  await unlink(cache)
  let calls = 0
  const lib = await open(async () => {
    calls++
    return null
  })
  t.after(() => lib.close())
  const [row] = await lib.scan()
  for (let i = 0; i < 3; i++) assert.equal((await read(lib.previews, row)).status, 422)
  assert.equal(calls, 1)
  assert.equal(lib.previews.status().count, 0)
})

test(
  'trashing a file and removing a configured directory revoke previously cached previews',
  { skip: process.platform !== 'linux' },
  async (t) => {
    const { directory, database } = await setup(t, 2)
    const second = join(directory, '..', 'more')
    await mkdir(second)
    await writeFile(join(second, 'video.mp4'), 'example')
    const config = [{ path: directory, allowWrite: true }, { path: second }]
    let lib = await library(config, database, null, 0, { render: fake, delayMs: 0 })
    const [a, b] = lib.folders().folders
    await lib.mount(a.id, { previous: null, mode: 'rw', confirmWrite: true })
    const rows = await lib.mount(b.id, { previous: null, mode: 'ro' })
    const photo = rows.find((r) => r.writable)
    const clip = rows.find((r) => r.video)
    for (const row of [photo, clip]) assert.equal((await read(lib.previews, row)).cache, 'miss')
    await lib.modify(photo.id, 'trash', { version: photo.version, confirm: 'trash' })
    assert.equal((await read(lib.previews, photo)).status, 404)
    assert.equal(lib.previews.status().count, 1)
    lib.close()
    lib = await library(config.slice(0, 1), database, null, 0, { render: fake })
    t.after(() => lib.close())
    assert.equal((await read(lib.previews, clip)).status, 404)
    await lib.scan()
    assert.equal(lib.previews.status().count, 0)
  },
)

test('idle mode gates work on load, only decodes misses, persists and never churns a full cache', async (t) => {
  const { open } = await setup(t, 10)
  let task,
    delay,
    calls = 0,
    cpu = 0.8
  const render = async () => {
    calls++
    return { jpeg: Buffer.alloc(200000), seconds: null }
  }
  const config = {
    limitMiB: 1,
    sample: () => ({ host: { cpu }, container: { cpu: 0.1 } }),
    schedule: (f, ms) => {
      task = f
      delay = ms
    },
  }
  let lib = await open(render, config)
  t.after(() => lib.close())
  const rows = await lib.scan()
  assert.equal(task, undefined)
  async function tick() {
    await sleep(3)
    const work = task
    task = undefined
    await work()
  }
  const store = lib.previews
  await read(store, rows[0])
  store.control('auto')
  await tick()
  assert.equal(store.status().auto.state, 'busy')
  assert.equal(calls, 1)
  assert.equal(delay, 30000)
  cpu = 0.4
  await tick()
  assert.equal(delay, 12000)
  assert.equal(calls, 2)
  assert.equal(store.status().auto.generated, 1)
  cpu = 0.1
  await tick()
  assert.equal(delay, 3000)
  store.control('pause')
  await tick() // stale timer
  assert.equal(calls, 3)
  lib.close()
  lib = await open(render, config)
  await lib.scan()
  assert.equal(lib.previews.status().auto.enabled, true)
  assert.equal(lib.previews.status().paused, true)
  lib.previews.control('resume')
  for (let i = 0; i < 10 && task; i++) await tick()
  assert.equal(lib.previews.status().auto.state, 'full')
  assert.equal((await read(lib.previews, rows[0])).cache, 'hit')
  assert.equal(lib.previews.status().count, 5)
  assert.ok(lib.previews.status().bytes <= 1024 ** 2)
  lib.previews.control('clear')
  assert.equal(lib.previews.status().auto.enabled, false)
  assert.equal(lib.previews.status().count, 0)
})

test('clearing during idle decode cancels it and prevents a late write', async (t) => {
  const { open } = await setup(t, 1)
  let tick
  const started = Promise.withResolvers(),
    release = Promise.withResolvers()
  const lib = await open(
    async (_, signal) => {
      started.resolve(signal)
      await release.promise
      return fake()
    },
    {
      sample: () => ({ host: { cpu: 0 }, container: { cpu: null } }),
      schedule: (fn) => {
        tick = fn
      },
    },
  )
  t.after(() => lib.close())
  await lib.scan()
  lib.previews.control('auto')
  const active = tick()
  const signal = await started.promise
  lib.previews.control('clear')
  assert.equal(signal.aborted, true)
  release.resolve()
  await active
  await sleep(20)
  assert.equal(lib.previews.status().count, 0)
})

test('uninstalling thumbnails preserves core browsing, video and HEIC conversion across restarts', async (t) => {
  const { directory, file, open } = await setup(t)
  await writeFile(join(directory, 'movie.mp4'), 'sample')
  await writeFile(join(directory, 'apple.heic'), 'sample')
  let renders = 0
  const render = async () => {
    renders++
    return fake()
  }
  let lib = await open(render)
  t.after(() => lib.close())
  const rows = await lib.scan()
  const jpg = rows.find((f) => f.title === '0.jpg')
  const heic = rows.find((f) => f.display)
  const movie = rows.find((f) => f.video)
  assert.equal((await read(lib.previews, jpg)).cache, 'miss')
  lib.previews.control('auto')
  lib.previews.control('uninstall')
  assert.equal(lib.previews.status().auto.enabled, false)
  assert.equal((await read(lib.previews, jpg)).status, 204)
  assert.equal(renders, 1)
  lib.close()
  lib = await open(render)
  await lib.scan()
  assert.equal(lib.previews.installed, false)
  assert.equal(lib.describe(jpg.id).poster, jpg.url)
  assert.equal(lib.describe(movie.id).poster, undefined)
  assert.equal(lib.describe(heic.id).poster, heic.display)
  assert.equal((await lib.previews.read(heic.id, heic.version, signal(), 'display')).cache, 'transient')
  assert.equal(lib.previews.control('auto'), null)
  lib.previews.control('install')
  assert.equal((await read(lib.previews, jpg)).cache, 'hit')
  lib.previews.control('uninstall', true)
  assert.equal(lib.previews.status().count, 0)
  assert.equal(await readFile(file, 'utf8'), 'sample')
})

test('only signed-in users can manage built-ins and see container paths, with confirmation before discarding', async (t) => {
  const { directory, database } = await setup(t)
  const password = randomUUID()
  const app = await createApp({
    directory,
    database,
    password,
    previewOptions: { render: fake },
    maintenanceOptions: { containerPaths: true },
  })
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve))
  t.after(() => app.close())
  const url = 'http://127.0.0.1:' + app.address().port
  const api = '/api/v1/utilities'
  const resources = '/api/v1/resources'
  let cookie = ''
  const call = (path, body, extra) =>
    fetch(url + path, {
      method: body ? 'POST' : 'GET',
      headers: { cookie, 'Content-Type': 'application/json', ...extra },
      body: JSON.stringify(body),
    })
  const remove = { action: 'uninstall', confirm: 'uninstall', plugin: 'thumbnails', discard: true }
  assert.equal((await call(api, remove)).status, 401)
  assert.equal((await call(resources)).status, 401)
  cookie = (
    await call('/api/setup', { username: 'owner', code: password, password: crypto.randomUUID() })
  ).headers
    .get('set-cookie')
    .split(';')[0]
  assert.deepEqual(await (await call(api)).json(), { thumbnails: true })
  const initial = await (await call(resources)).json()
  assert.ok(initial.history.length > 0)
  assert.equal(initial.dataPath, join(database, '..'))
  assert.equal(initial.libraryBytes, initial.databaseBytes + initial.journalBytes)
  assert.equal(initial.locations[0].containerPath, directory)
  assert.deepEqual(initial.locations[0].selected, [''])
  assert.equal((await call(api, remove, { origin: 'https://other.invalid' })).status, 403)
  assert.equal((await call('/api/v1/previews', remove)).status, 400)
  assert.equal((await call(api, remove)).status, 400)
  assert.equal((await call(api, { ...remove, confirmDiscard: true, discard: 'false' })).status, 400)
  assert.equal((await call(api, { ...remove, confirmDiscard: true, confirm: 'install' })).status, 400)
  assert.deepEqual(await (await call(api, { ...remove, confirmDiscard: true })).json(), {
    thumbnails: false,
  })
  const install = { action: 'install', plugin: 'trends', confirm: 'install' }
  assert.equal((await call(api, install)).status, 400)
  await sleep(50)
  const report = await (await call(resources, { mode: 'full' })).json()
  assert.ok(report.history.length >= 1)
  assert.ok(report.history[0].disk >= 0)
  assert.equal(report.workload.mode, 'full')
  assert.equal((await call(api, { ...remove, plugin: 'trends', discard: false })).status, 400)
  assert.ok((await (await call(resources)).json()).history.length > 0)
})

test('renderFrame decodes trailing zero-padded JPEGs and scales worker data limits cleanly', async (t) => {
  const { renderFrame, workerDataLimitKb } = await import('../server/preview-worker.mjs')
  const { open: fsOpen } = await import('node:fs/promises')
  const { execFileSync } = await import('node:child_process')
  assert.ok(Number(workerDataLimitKb('video')) >= Number(workerDataLimitKb('default')))
  assert.ok(Number(workerDataLimitKb('enhanced')) >= Number(workerDataLimitKb('default')))
  const dir = await mkdtemp(join(tmpdir(), 'onepic-padjpg-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const clean = join(dir, 'clean.jpg')
  const padded = join(dir, 'padded.jpg')
  try {
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=c=blue:s=64x64:d=1',
      '-frames:v',
      '1',
      clean,
    ])
  } catch {
    t.skip('ffmpeg not available')
    return
  }
  const orig = await readFile(clean)
  await writeFile(padded, Buffer.concat([orig, Buffer.alloc(64, 0)]))
  const fh = await fsOpen(padded, 'r')
  t.after(() => fh.close())
  const frame = await renderFrame(
    { handle: fh, size: orig.length + 64, type: 'image/jpeg', paired: false },
    signal(),
    'enhanced',
  )
  assert.ok(frame && frame.jpeg && frame.jpeg.length > 100)
  assert.equal(frame.jpeg[0], 0xff)
  assert.equal(frame.jpeg[1], 0xd8)
  assert.equal(frame.jpeg.at(-2), 0xff)
  assert.equal(frame.jpeg.at(-1), 0xd9)
})

test('primary JPEG boundary skips nested thumbnails, stuffed bytes, restarts and additional scans', async () => {
  const { primaryJpegEnd } = await import('../server/preview-worker.mjs')
  const image = Buffer.from('ffd8ffe10006ffd8ffd9ffda000200ff00d9ffd011ffda000201ffd9', 'hex')
  assert.equal(primaryJpegEnd(Buffer.concat([image, image])), image.length)
  assert.equal(primaryJpegEnd(image), image.length)
  for (let i = 0; i < image.length; i++) assert.equal(primaryJpegEnd(image.subarray(0, i)), 0)
  for (const input of ['ffd8ffd9', 'ffd8ffe10000ffd9', 'ffd8ffda0002aa', 'ffd8ffda0002ffd8ffd9'])
    assert.equal(primaryJpegEnd(Buffer.from(input, 'hex')), 0)
})

test('fingerprints keep the first complete JPEG and ignore trailing camera data without editing the original', async (t) => {
  const { renderFrame } = await import('../server/preview-worker.mjs')
  const { execFileSync } = await import('node:child_process')
  const { open } = await import('node:fs/promises')
  const dir = await mkdtemp(join(tmpdir(), 'onepic-fingerprint-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'test.jpg')
  try {
    execFileSync('ffmpeg', ['-v','error','-f','lavfi','-i','color=c=blue:s=64x64:d=1','-frames:v','1',path])
  } catch {
    t.skip('ffmpeg not available')
    return
  }
  const jpeg = await readFile(path)
  const frame = async (bytes) => {
    await writeFile(path, bytes)
    const handle = await open(path, 'r')
    try {
      return await renderFrame({ handle, size: bytes.length, type: 'image/jpeg' }, signal(), 'duplicates')
    } finally {
      await handle.close()
    }
  }
  const clean = await frame(jpeg)
  assert.equal(clean?.pixels.length, 216)
  const padded = Buffer.concat([jpeg, Buffer.alloc(22000, Buffer.from('ffd8ffda000200ffd9', 'hex'))])
  assert.deepEqual(await frame(padded), clean)
  assert.deepEqual(await readFile(path), padded)
  assert.equal(await frame(Buffer.from('ffd8ffe10000ffd9', 'hex')), null)
})
