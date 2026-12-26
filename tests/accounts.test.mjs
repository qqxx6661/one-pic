import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, mkdir, writeFile, readFile, rm, rename, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../server/main.mjs'
import { issueRecovery } from '../server/recover.mjs'
import { library } from '../server/library.mjs'

const cookie = (r) => r.headers.get('set-cookie')?.split(';')[0]
async function fixture(t, options = {}) {
  const base = await mkdtemp(join(tmpdir(), 'onepic-accounts-'))
  const directory = join(base, 'photos'),
    database = join(base, 'library.sqlite')
  await mkdir(join(directory, '家人'), { recursive: true })
  await mkdir(join(directory, '家人2'))
  await writeFile(join(directory, '家人', 'holiday.jpg'), 'visible')
  await writeFile(join(directory, '家人', 'movie.mp4'), 'movie')
  await writeFile(join(directory, '家人2', 'holiday.jpg'), 'hidden')
  const setupFile = join(base, 'setup-code.txt')
  let app, url
  const start = async (config = options) => {
    app = await createApp({ directory, database, ...config })
    await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve))
    url = 'http://127.0.0.1:' + app.address().port
  }
  const close = async () => {
    if (app?.listening) await new Promise((r) => app.close(r))
  }
  t.after(async () => {
    await close()
    await rm(base, { recursive: true, force: true })
  })
  const call = (key, path, data, headers = {}, method = data ? 'POST' : 'GET') =>
    fetch(url + (path.startsWith('/') ? path : '/api/' + path), {
      method,
      body: JSON.stringify(data),
      headers: { cookie: key ?? '', 'Content-Type': 'application/json', ...headers },
    })
  async function json(...args) {
    const r = await call(...args)
    assert.equal(r.status, 200, args[1] + ' returned ' + r.status)
    return r.json()
  }
  const password = randomUUID()
  const setup = async (code) => {
    const r = await call(null, 'setup', {
      username: 'owner',
      password,
      code: code ?? (await readFile(setupFile, 'utf8')).trim(),
    })
    assert.equal(r.status, 204)
    return cookie(r)
  }
  async function reader(admin, grants, username = '小王') {
    const initial = randomUUID()
    const users = await json(admin, 'users', { action: 'create', username, password: initial, grants })
    const user = users.find((u) => u.username === username)
    const session = cookie(await call(null, 'login', { username, password: initial }))
    assert.equal((await call(session, 'v1/media/query', {})).status, 403)
    assert.equal((await call(session, 'pair', {})).status, 403)
    const pass = randomUUID()
    const key = cookie(await call(session, 'password', { current: initial, password: pass }))
    assert.ok(key)
    assert.equal((await call(session, 'v1/media/query', {})).status, 401)
    return { key, pass, user: (await json(admin, 'users')).find((next) => next.id === user.id) }
  }
  const grant = async (admin) => {
    const root = (await json(admin, 'v1/folders')).folders[0]
    const entry = await json(admin, 'v1/folders/' + root.id + '/browse', { relative: '家人' })
    return { mount: root.id, ...entry.current }
  }
  return { database, directory, setupFile, start, close, call, json, setup, reader, password, grant }
}
test('owner and reader passwords accept eight characters and reject seven across all password flows', async (t) => {
  const { start, call, json, database, setupFile } = await fixture(t)
  const password = () => randomUUID().slice(0, 8)
  const short = password().slice(1)
  await start()
  const code = (await readFile(setupFile, 'utf8')).trim()
  const owner = { username: 'owner', code }
  for (const invalid of [short, ' ' + short, '😀'.repeat(7)]) {
    assert.equal((await call(null, 'setup', { ...owner, password: invalid })).status, 400)
  }
  const admin = cookie(await call(null, 'setup', { ...owner, password: password() }))
  const create = { action: 'create', username: 'reader' }
  assert.equal((await call(admin, 'users', { ...create, password: short })).status, 400)
  const initial = password()
  await json(admin, 'users', { ...create, password: initial })
  const key = cookie(await call(null, 'login', { username: 'reader', password: initial }))
  assert.equal((await call(key, 'password', { current: initial, password: short })).status, 400)
  assert.equal((await call(key, 'password', { current: initial, password: password() })).status, 204)
  const { id, revision } = (await json(admin, 'users')).find((user) => user.role === 'reader')
  const reset = { action: 'reset', id, revision }
  assert.equal((await call(admin, 'users', { ...reset, password: short })).status, 400)
  await json(admin, 'users', { ...reset, password: password() })
  const recovery = issueRecovery(database)
  assert.equal((await call(null, 'recover', { code: recovery, password: short })).status, 400)
  assert.equal((await call(null, 'recover', { code: recovery, password: password() })).status, 204)
})
test('first owner requires local proof, is unique and persists. Device codes and recovery codes are single use', async (t) => {
  const { start, close, call, json, setupFile, setup, database, password } = await fixture(t)
  await start()
  assert.deepEqual(await json(null, 'auth'), { phase: 'setup', user: null })
  assert.equal((await stat(setupFile)).mode & 0o777, 0o600)
  const code = (await readFile(setupFile, 'utf8')).trim()
  const create = { username: 'owner', password, code }
  assert.equal((await call(null, 'setup', create, { origin: 'https://example.org' })).status, 403)
  assert.equal((await call(null, 'setup', { ...create, code: 'wrong' })).status, 401)
  const a = await setup()
  await assert.rejects(readFile(setupFile), { code: 'ENOENT' })
  assert.equal((await call(null, 'setup', create)).status, 409)
  assert.equal((await call(null, 'login', { password })).status, 401)
  const owner = (await json(a, 'users'))[0]
  assert.equal(owner.role, 'admin')
  assert.ok(!('hash' in owner))
  assert.equal((await call(a, 'users', { action: 'disable', id: owner.id, revision: 1 })).status, 403)
  const pair = { username: 'owner', ...(await json(a, 'pair', {})) }
  const device = cookie(await call(null, 'login', pair))
  assert.equal((await json(device, 'auth')).user.paired, true)
  assert.equal((await call(device, 'pair', {})).status, 403)
  assert.equal((await call(null, 'login', pair)).status, 401)
  const first = issueRecovery(database)
  const reset = { code: issueRecovery(database), password: randomUUID() }
  assert.equal((await call(null, 'recover', { ...reset, code: first })).status, 401)
  assert.equal((await call(null, 'recover', reset)).status, 204)
  assert.equal((await call(null, 'recover', reset)).status, 401)
  for (const key of [a, device]) assert.equal((await call(key, 'users')).status, 401)
  await close()
  const bytes = await readFile(database)
  for (const value of [password, reset.password, code, reset.code, pair.code])
    assert.ok(!bytes.includes(value))
  await start()
  assert.equal((await json(null, 'auth')).phase, 'login')
  assert.equal((await call(null, 'login', { username: 'owner', password })).status, 401)
  assert.equal((await call(null, 'login', { username: 'OWNER', password: reset.password })).status, 204)
})
test('concurrent registration only creates one owner, and an expired CLI code is rejected', async (t) => {
  const { database, start, setupFile, call, json } = await fixture(t)
  await start()
  const code = (await readFile(setupFile, 'utf8')).trim()
  const attempts = await Promise.all(
    ['first', 'second'].map((username) => call(null, 'setup', { username, password: randomUUID(), code })),
  )
  const success = attempts.filter((r) => r.status === 204)
  assert.equal(success.length, 1)
  assert.ok(attempts.some((r) => [409, 429].includes(r.status)))
  const key = cookie(success[0])
  assert.equal((await json(key, 'users')).length, 1)
  const expired = issueRecovery(database)
  const db = new DatabaseSync(database)
  try {
    db.exec('UPDATE recovery SET expires=0')
  } finally {
    db.close()
  }
  assert.equal((await call(null, 'recover', { code: expired, password: randomUUID() })).status, 401)
  assert.equal((await json(key, 'auth')).user.role, 'admin')
})
test('existing data cannot be claimed without old password or local recovery. No fallback after migration', async (t) => {
  const { database, directory, start, close, call, json, setup, setupFile } = await fixture(t)
  const old = await library(directory, database)
  await old.scan()
  old.collections.update({ action: 'create', name: 'old' })
  old.close()
  await start()
  assert.equal((await json(null, 'auth')).phase, 'claim')
  await assert.rejects(readFile(setupFile), { code: 'ENOENT' })
  await close()
  const legacy = randomUUID()
  await start({ password: legacy })
  assert.equal((await json(null, 'auth')).phase, 'migration')
  assert.equal((await call(null, 'login', { password: legacy })).status, 401)
  assert.equal((await call(null, 'setup', { username: 'owner', password: legacy, code: legacy })).status, 400)
  const admin = await setup(legacy)
  assert.equal((await json(admin, 'v1/collections')).albums[0].name, 'old')
  await close()
  await start({ password: legacy })
  assert.equal((await json(null, 'auth')).phase, 'login')
  assert.equal(
    (await call(null, 'setup', { username: 'other', code: legacy, password: randomUUID() })).status,
    409,
  )
  assert.equal((await call(null, 'login', { username: 'owner', password: legacy })).status, 401)
})
test('directory grants restrict search, albums, private favorites, previews and ranges. Revocation invalidates sessions', async (t) => {
  const previewOptions = { render: async () => ({ jpeg: Buffer.from('frame'), seconds: 1 }) }
  const { start, call, json, setup, reader, grant, directory } = await fixture(t, { previewOptions })
  await start()
  const owner = await setup()
  const scope = await grant(owner)
  const query = 'v1/media/query'
  const list = await json(owner, query, { timeline: true, limit: 2 })
  assert.equal(list.total, 3)
  const all = (await json(owner, query, {})).items
  const inside = all.find((i) => i.relativeName === '家人/holiday.jpg')
  const movie = all.find((i) => i.video)
  const outside = all.find((i) => i.relativeName === '家人2/holiday.jpg')
  const pick = (row, album) => ({ action: 'set', media: row.id, version: row.version, album, selected: true })
  const collections = 'v1/collections'
  await json(owner, collections, {
    action: 'merge',
    confirm: 'merge',
    favorites: [],
    albums: [
      { name: 'private', ids: [outside.id] },
      { name: 'mixed', ids: [inside.id] },
    ],
  })
  const { key, user, pass } = await reader(owner, [scope])
  const empty = await reader(owner, [], 'no-access')
  assert.equal((await json(empty.key, query, {})).total, 0)
  assert.deepEqual((await json(empty.key, collections)).albums, [])
  const page = await json(key, query, { timeline: true })
  assert.equal(page.total, 2)
  assert.equal(page.videos, 1)
  assert.equal(
    page.months.reduce((n, m) => n + m.count, 0),
    2,
  )
  assert.ok(page.items.every((i) => !i.writable && !i.relativeName))
  assert.equal((await json(key, query, { query: 'holiday' })).total, 1)
  assert.equal((await call(key, query, { timeline: true, limit: 2, cursor: list.nextCursor })).status, 409)
  const albums = (await json(key, collections)).albums
  assert.deepEqual(
    albums.map((a) => a.name),
    ['mixed'],
  )
  assert.equal((await json(key, query, { collection: albums[0].id })).total, 1)
  assert.equal((await call(key, collections, pick(outside, 'favorites'))).status, 404)
  assert.equal((await call(key, collections, pick(inside, albums[0].id))).status, 403)
  await json(key, collections, pick(inside, 'favorites'))
  assert.equal((await json(key, query, { collection: 'favorites' })).total, 1)
  assert.equal((await json(owner, query, { collection: 'favorites' })).total, 0)
  assert.ok(!(await json(owner, query, { ids: [inside.id] })).items[0].collections.includes('favorites'))
  for (const path of [
    'users',
    'media',
    'v1/resources',
    'v1/folders',
    'v1/ocr',
    'v1/previews',
    'v1/utilities',
  ])
    assert.equal((await call(key, path)).status, 403)
  for (const path of [
    'users',
    'v1/priority',
    'v1/tasks/failures',
    'v1/duplicates/groups',
    'v1/duplicates/batch',
    'v1/ocr/batch',
    'v1/inference',
    'v1/media/' + inside.id + '/trash',
  ])
    assert.equal((await call(key, path, {})).status, 403)
  assert.equal((await call(owner, outside.poster)).status, 200)
  for (const path of [outside.url, outside.poster]) assert.equal((await call(key, path)).status, 404)
  assert.equal((await call(key, inside.poster)).status, 200)
  assert.equal((await call(key, movie.url, undefined, { range: 'bytes=1-2' })).status, 206)
  await rename(join(directory, '家人'), join(directory, 'old'))
  await mkdir(join(directory, '家人'))
  assert.equal((await json(key, query, {})).total, 0)
  assert.equal((await call(key, inside.poster)).status, 404)
  const change = { action: 'access', id: user.id, revision: user.revision, grants: [] }
  const changed = (await json(owner, 'users', change)).find((u) => u.id === user.id)
  assert.equal((await call(key, movie.url)).status, 401)
  assert.equal((await call(owner, 'users', change)).status, 409)
  const auth = { username: user.username, password: pass }
  const again = cookie(await call(null, 'login', auth))
  assert.equal((await json(again, query, {})).total, 0)
  const initial = randomUUID()
  const reset = (
    await json(owner, 'users', { ...change, revision: changed.revision, action: 'reset', password: initial })
  ).find((u) => u.id === user.id)
  assert.equal((await call(again, query, {})).status, 401)
  assert.equal((await call(null, 'login', auth)).status, 401)
  const temporary = { username: user.username, password: initial }
  const temporaryKey = cookie(await call(null, 'login', temporary))
  assert.equal((await json(temporaryKey, 'auth')).user.temporary, true)
  assert.equal((await call(temporaryKey, query, {})).status, 403)
  await json(owner, 'users', { ...change, revision: reset.revision, action: 'disable' })
  assert.equal(
    (await call(temporaryKey, 'password', { current: initial, password: randomUUID() })).status,
    401,
  )
  assert.equal((await call(null, 'login', temporary)).status, 401)
})
test('a Live Photo split across two grants needs access to both halves', async (t) => {
  const { database, start, call, json, setup, reader, grant } = await fixture(t)
  await start()
  const owner = await setup()
  const query = 'v1/media/query'
  const media = (await json(owner, query, {})).items
  const image = media.find((m) => m.relativeName === '家人2/holiday.jpg')
  const video = media.find((m) => m.video)
  // Simulate the persisted result of pairing two files from different folders.
  const db = new DatabaseSync(database)
  try {
    db.prepare('UPDATE media SET motion=? WHERE id=?').run(video.id, image.id)
    db.prepare('UPDATE media SET parent=? WHERE id=?').run(image.id, video.id)
  } finally {
    db.close()
  }
  const movies = await grant(owner)
  const photos = {
    mount: movies.mount,
    ...(await json(owner, 'v1/folders/' + movies.mount + '/browse', { relative: '家人2' })).current,
  }
  for (const g of [movies, photos]) {
    const { key } = await reader(owner, [g], g.relative)
    assert.equal((await json(key, query, { kind: 'live' })).total, 0)
    for (const part of [video, image]) assert.equal((await call(key, part.url)).status, 404)
  }
  const { key } = await reader(owner, [movies, photos], 'both')
  assert.equal((await json(key, query, { kind: 'live' })).items[0].live.id, video.id)
  for (const part of [video, image]) assert.equal((await call(key, part.url)).status, 200)
})
test('OCR offsets and semantic top 24 are applied after authorization, with no hidden previews or counts', async (t) => {
  const engine = {
    id: 'test',
    photos: true,
    stepMs: 2000,
    async *run() {
      yield { durationMs: 1 }
      yield { atMs: 0, text: 'common', confidence: 1, preview: '/9j/2Q==' }
    },
  }
  const previewOptions = { render: async ({ handle }) => ({ jpeg: await handle.readFile(), seconds: 1 }) }
  const ai = {
    status: async () => true,
    run: async (kind, data) => {
      const v = Array(768).fill(0)
      if (kind === 'vision' && data.toString() !== 'hidden') {
        v[0] = 0.6
        v[1] = 0.8
      } else v[0] = 1
      return v
    },
  }
  const { start, call, json, setup, reader, grant, directory, database } = await fixture(t, {
    recognizer: engine,
    previewOptions,
    ai,
  })
  for (let i = 0; i < 26; i++) await writeFile(join(directory, '家人2', i + '.jpg'), 'hidden')
  const lib = await library(directory, database, engine, 0, previewOptions, true, ai)
  const items = await lib.scan()
  const hidden = items.find((i) => i.relativeName.startsWith('家人2/'))
  const photo = items.find((i) => i.relativeName === '家人/holiday.jpg')
  const movie = items.find((i) => i.video)
  lib.vision.configure('install')
  lib.vision.video.configure('install')
  const startBatch = { scope: 'all', action: 'start' }
  await lib.batch({ ...startBatch, kind: 'all', auto: false })
  await lib.visionBatch(startBatch)
  await lib.visionBatch({ ...startBatch, target: 'video' })
  try {
    for (let i = 0; i < 500; i++) {
      if (
        lib.ocr.status([]).counts.complete === items.length &&
        lib.vision.status().counts.complete === items.length - 1 &&
        lib.vision.video.status().counts.complete === 1
      )
        break
      await new Promise((r) => setTimeout(r, 50))
    }
    assert.equal(lib.vision.status().counts.complete, items.length - 1)
    assert.equal(lib.ocr.status([]).counts.complete, items.length)
  } finally {
    lib.close()
  }
  await start()
  const owner = await setup(issueRecovery(database))
  await json(owner, 'v1/media/query', {})
  const { key } = await reader(owner, [await grant(owner)])
  const insights = 'v1/media/insights'
  const info = ({ id, version }) => ({ id, version })
  assert.equal((await call(null, insights, info(photo))).status, 401)
  assert.equal((await call(key, insights, info(hidden))).status, 404)
  assert.equal((await call(key, insights, { ...info(photo), version: '0'.repeat(64) })).status, 404)
  assert.equal((await call(key, insights, { ...info(photo), frameAfter: -1 })).status, 400)
  for (const asset of [photo, movie]) {
    const details = await json(key, insights, info(asset))
    assert.equal(details.text.state, 'complete')
    assert.equal(details.text.entries[0].text, 'common')
    assert.equal(details.vision.state, 'complete')
    assert.equal(details.vision.entries[0].atMs, 0)
    assert.ok(!('embedding' in details.vision.entries[0]))
    assert.ok(!details.related)
    assert.ok(!JSON.stringify(details).includes(hidden.id))
    if (asset.video) assert.equal((await call(key, details.text.entries[0].preview)).status, 200)
  }
  const picture = 'v1/search/vision',
    query = { query: 'common', broad: true }
  const adminHits = await json(owner, picture, query)
  assert.equal(adminHits.media.length, 24)
  assert.ok(adminHits.media.every((m) => m.id !== photo.id && m.id !== movie.id))
  const visible = await json(key, picture, query)
  assert.deepEqual(visible.media.map((m) => m.id).sort(), [photo.id, movie.id].sort())
  const frame = visible.media.find((i) => i.video).poster
  assert.equal((await call(key, frame)).status, 200)
  const ocr = await json(key, 'v1/search/ocr', { query: 'common', limit: 2, includeMedia: true })
  assert.deepEqual(ocr.hits.map((h) => h.mediaId).sort(), [photo.id, movie.id].sort())
  assert.equal(ocr.nextOffset, null)
  assert.equal((await call(key, 'v1/ocr/' + hidden.id + '/0.jpg')).status, 404)
  assert.equal((await call(key, ocr.hits[0].preview)).status, 200)
  const status = await json(key, 'v1/ocr/status', { ids: [hidden.id, photo.id] })
  assert.deepEqual(
    status.jobs.map((j) => j.id),
    [photo.id],
  )
  for (const prop of ['automatic', 'policy', 'priority', 'counts', 'current', 'sync'])
    assert.ok(!(prop in status))
  assert.deepEqual((await json(key, 'v1/inference')).counts, {})
})

test('related photos paginate only visible copies and never publish cluster keys or paths', async (t) => {
  const { directory, database, start, reader, grant, setup, json, call } = await fixture(t)
  for (let i = 0; i < 8; i++) await writeFile(join(directory, '家人2', 'hidden-' + i + '.jpg'), 'hidden')
  await writeFile(join(directory, '家人', 'visible-copy.jpg'), 'copy')
  const lib = await library(directory, database)
  let items
  try {
    items = await lib.scan()
    assert.ok(lib.duplicates.configure('install'))
    lib.duplicates.configure('pause')
    await lib.duplicateBatch({ scope: 'all', action: 'start' })
  } finally {
    lib.close()
  }
  // Pre-index a single cluster without relying on a particular FFmpeg build.
  const db = new DatabaseSync(database)
  try {
    db.prepare('INSERT INTO fingerprints(digest,cluster,leader,a,b,c,d,rgb) VALUES(?,?,1,0,0,0,0,?)').run(
      'digest',
      'cluster',
      Buffer.alloc(216),
    )
    db.exec(
      "UPDATE duplicate_jobs SET digest='digest';UPDATE tasks SET state='complete' WHERE plugin='onepic.duplicates'",
    )
  } finally {
    db.close()
  }
  const photo = items.find((i) => i.relativeName === '家人/holiday.jpg')
  const body = { id: photo.id, version: photo.version }
  const route = 'v1/media/insights'
  await start()
  const admin = await setup(issueRecovery(database))
  const page = (await json(admin, route, body)).related
  assert.equal(page.entries.length, 6)
  assert.equal(page.next, 6)
  const end = (await json(admin, route, { ...body, offset: page.next })).related
  assert.equal(end.entries.length, 4)
  assert.equal(new Set(page.entries.concat(end.entries).map((e) => e.item.id)).size, 10)
  const { key } = await reader(admin, [await grant(admin)])
  const details = await json(key, route, body)
  assert.equal(details.related.next, null)
  assert.deepEqual(
    details.related.entries.map((e) => e.item.title),
    ['visible-copy.jpg'],
  )
  assert.doesNotMatch(JSON.stringify(details), /hidden|cluster|digest|relativeName|家人2/)
  assert.equal((await call(key, 'v1/duplicates/groups', { kind: 'exact' })).status, 403)
  await writeFile(join(directory, '家人', 'holiday.jpg'), 'replacement')
  assert.equal((await call(key, route, body)).status, 404)
})

test('a private managed space stays private under a broader parent grant, including pending and moves', async (t) => {
  const { start, setup, directory, reader, json, call } = await fixture(t)
  await start({ directory: [{ path: directory, legacy: true, allowWrite: true }] })
  const admin = await setup()
  const root = (await json(admin, 'v1/folders')).folders[0]
  assert.equal(
    (await call(admin, 'v1/folders/' + root.id, { mode: 'rw', previous: 'ro', confirmWrite: true })).status,
    204,
  )
  const parent = { mount: root.id, ...root.selection[0] }
  const owner = await reader(admin, [], 'owner2'),
    neighbor = await reader(admin, [parent], 'neighbor')
  const api = 'v1/filing'
  const {
    folders: [{ id: base }],
  } = await json(admin, api, { action: 'state' })
  const { id: space } = await json(admin, api, {
    action: 'space',
    owner: owner.user.id,
    base,
    name: 'private',
  })
  await writeFile(join(directory, 'private', 'test.png'), 'a')
  await call(admin, '/api/media', undefined, {}, 'HEAD')
  const query = 'v1/media/query'
  const page = await json(owner.key, query, {})
  assert.equal(page.total, 1)
  const item = page.items[0]
  assert.equal(item.title, 'test.png')
  assert.equal(item.canFile, true)
  assert.equal((await json(neighbor.key, query, {})).total, 3)
  assert.equal((await json(admin, query, {})).total, 4)
  assert.equal((await call(neighbor.key, item.url)).status, 404)
  assert.equal((await call(neighbor.key, api, { action: 'album', name: 'no', base: space })).status, 403)
  const { id: album } = await json(owner.key, api, { action: 'album', base: space, name: '家庭' })
  assert.equal((await json(owner.key, api, { action: 'queue', base: space })).added, 1)
  assert.equal((await json(owner.key, api, { action: 'pending' })).items.length, 1)
  assert.equal((await json(neighbor.key, api, { action: 'state' })).count, 0)
  const cmd = { action: 'move', media: item.id, location: item.placement, album }
  assert.equal((await call(neighbor.key, api, cmd)).status, 404)
  await json(owner.key, api, cmd)
  assert.equal((await json(owner.key, query, { collection: album })).total, 1)
  assert.equal((await json(neighbor.key, 'v1/collections')).albums.length, 0)
  assert.equal(
    (
      await call(neighbor.key, 'v1/upload', {
        action: 'start',
        name: 'hello.png',
        space,
        bytes: 12,
        client: 'test',
      })
    ).status,
    403,
  )
})
