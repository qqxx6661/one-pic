import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, rename, utimes, writeFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { library } from '../server/library.mjs'
import { createApp } from '../server/main.mjs'

async function fixture(t) {
  const base = await mkdtemp(join(tmpdir(), 'onepic-collections-'))
  const dir = join(base, 'photos')
  const database = join(base, 'private.sqlite')
  await mkdir(dir)
  for (const name of ['a.jpg', 'b.jpg', 'c.MOV', 'd.mp4']) await writeFile(join(dir, name), name)
  let lib
  async function start(roots = dir) {
    lib?.close()
    lib = await library(roots, database)
    await lib.prepare()
    return lib
  }
  t.after(async () => {
    lib?.close()
    await rm(base, { recursive: true, force: true })
  })
  return { dir, database, start, base }
}
const pick = (row, album = 'favorites', selected = true) => ({
  action: 'set',
  selected,
  album,
  media: row.id,
  version: row.version,
})

test('collections persist in a read-only library and targeted writes do not replace other clients’ changes', async (t) => {
  const { dir, start } = await fixture(t)
  let lib = await start()
  const [a, b, c] = lib.page({}).items
  assert.ok(!a.writable)
  const initial = lib.collections.update({
    action: 'create',
    name: '  海边 ',
    media: a.id,
    version: a.version,
  })
  const album = initial.albums[0].id
  assert.deepEqual(initial.item.collections, [album])
  assert.equal(initial.albums[0].name, '海边')
  const stale = { action: 'delete', album, confirm: 'delete', revision: initial.revision }
  const one = lib.collections.update(pick(a))
  const two = lib.collections.update(pick(b, album))
  assert.equal(two.revision, one.revision + 1)
  assert.equal(lib.collections.update(pick(b, album)).revision, two.revision)
  assert.throws(() => lib.collections.update(stale), { status: 409 })
  const page = lib.page({ collection: album, limit: 1 })
  assert.equal(page.total, 2)
  lib.collections.update(pick(c, album))
  assert.throws(() => lib.page({ collection: album, cursor: page.nextCursor }), { status: 409 })
  const renamed = lib.collections.update({
    action: 'rename',
    album,
    name: '201906-硕士毕业 - ' + '长相册名'.repeat(18),
    revision: lib.collections.current(),
  })
  assert.ok(renamed.albums[0].name.length > 50 && renamed.albums[0].name.length <= 100)
  assert.throws(
    () =>
      lib.collections.update({
        action: 'rename',
        album,
        name: 'x'.repeat(101),
        revision: renamed.revision,
      }),
    { status: 400 },
  )
  lib = await start()
  assert.deepEqual(lib.collections.list(), { revision: renamed.revision, albums: renamed.albums })
  assert.equal(lib.page({ collection: album }).total, 3)
  // SQLite orders by album ID. Random hex IDs such as "fe…" sort after "favorites".
  assert.deepEqual(lib.page({ collection: 'favorites' }).items[0].collections, [album, 'favorites'].sort())
  assert.throws(() => lib.collections.update({ action: 'delete', album, revision: renamed.revision }), {
    status: 400,
  })
  lib.collections.update({ ...stale, revision: renamed.revision })
  assert.equal(lib.page({ collection: album }).total, 0)
  assert.deepEqual(lib.page({ collection: 'favorites' }).items[0].collections, ['favorites'])
  assert.equal(await readFile(join(dir, a.title), 'utf8'), a.title)
  assert.equal(lib.page({}).total, 4)
})

test('legacy import requires confirmation, merges by normalized name, skips missing files and rolls back on invalid data', async (t) => {
  const { start } = await fixture(t)
  const lib = await start()
  const { update, list } = lib.collections
  const [a, b, c] = lib.page({}).items
  const album = update({ action: 'create', name: 'Été', media: c.id, version: c.version }).albums[0].id
  const base = list()
  const data = {
    action: 'merge',
    favorites: [a.id, b.id, a.id, 'f'.repeat(64)],
    albums: [
      { name: 'E\u0301té', ids: [a.id, c.id] },
      { name: '新相册', ids: [] },
    ],
  }
  assert.throws(() => update(data), { status: 400 })
  const confirmed = { ...data, confirm: 'merge' }
  assert.throws(
    () => update({ ...confirmed, albums: [...data.albums, { name: 'bad', ids: ['../../outside'] }] }),
    { status: 400 },
  )
  assert.deepEqual(list(), base)
  assert.equal(lib.page({ collection: 'favorites' }).total, 0)
  assert.deepEqual(update(confirmed).stats, { added: 3, skipped: 1, created: 1 })
  assert.equal(lib.page({ collection: album }).total, 2)
  assert.equal(lib.page({ collection: 'favorites' }).total, 2)
  const once = list()
  assert.deepEqual(update(confirmed).stats, { added: 0, skipped: 1, created: 0 })
  assert.deepEqual(list(), once)
  assert.throws(() => update({ ...confirmed, favorites: Array(16385).fill(a.id) }), { status: 413 })
  assert.deepEqual(list(), once)
})

test('a replacement mount does not inherit favorites and unavailable roots reveal no members', async (t) => {
  const { dir, base, start } = await fixture(t)
  let lib = await start()
  const [item] = lib.page({}).items
  lib.collections.update(pick(item))
  lib = await start([{ path: dir }])
  assert.equal(lib.page({ collection: 'favorites' }).total, 0)
  assert.throws(() => lib.collections.update(pick(item)), { status: 404 })
  await rename(dir, join(base, 'detached'))
  await mkdir(dir)
  await writeFile(join(dir, item.title), 'new file')
  lib = await start()
  assert.equal(lib.page({}).total, 1)
  assert.equal(lib.page({ collection: 'favorites' }).total, 0)
})

test('combined filters apply before pagination and the inclusive range uses calendar days in the camera', async (t) => {
  const { dir, base, start } = await fixture(t)
  const other = join(base, 'second')
  await mkdir(other)
  const sample = await readFile(new URL('./fixtures/phone.heic', import.meta.url))
  for (const path of [join(other, 'outside.heic'), join(dir, 'one.heic'), join(dir, 'two.heic')]) {
    await writeFile(path, sample)
    await utimes(path, 1, 1)
  }
  const lib = await start([dir, other].map((path) => ({ path, legacy: true })))
  const mount = lib.folders().folders[0].id
  const range = { from: '2024-02-29', to: '2024-02-29', kind: 'photo', mount }
  const page = lib.page({ ...range, limit: 1 })
  assert.equal(page.total, 2)
  assert.equal(page.videos, 0)
  assert.equal(lib.page({ ...range, cursor: page.nextCursor }).items[0].title, 'two.heic')
  assert.equal(lib.page({ ...range, query: 'two' }).total, 1)
  assert.equal(lib.page({ kind: 'video', mount }).total, 2)
  assert.equal(lib.page({ kind: 'live' }).total, 0)
  for (const change of [
    { to: '2024-03-01' },
    { kind: 'live' },
    { mount: lib.folders().folders[1].id },
    { collection: 'favorites' },
  ])
    assert.throws(() => lib.page({ ...range, ...change, cursor: page.nextCursor }), { status: 409 })
  for (const bad of [
    { to: '2023-02-29' },
    { from: '2024-3-1' },
    { from: '2024-01-02', to: '2024-01-01' },
    { mount: '/' },
    { kind: 'all' },
    { video: true, kind: 'photo' },
    { collection: 'bad' },
    { ids: [], collection: 'favorites' },
  ])
    assert.throws(() => lib.page(bad), { status: 400 })
})

test('collection API enforces login, JSON, origin, versions and deletion confirmation across sessions', async (t) => {
  const { dir, database } = await fixture(t)
  const password = randomUUID()
  const code = randomUUID()
  const app = await createApp({ directory: dir, database, password: code })
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve))
  t.after(() => app.close())
  const base = 'http://127.0.0.1:' + app.address().port
  const path = base + '/api/v1/collections'
  const post = (url, cookie, data, extra = {}) =>
    fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, ...extra },
      body: JSON.stringify(data),
    })
  const login = async () =>
    (await post(base + '/api/login', '', { username: 'owner', password })).headers
      .get('set-cookie')
      .split(';')[0]
  await post(base + '/api/setup', '', { username: 'owner', password, code })
  const a = await login(),
    b = await login()
  const [photo] = (await (await post(base + '/api/v1/media/query', a, {})).json()).items
  assert.equal((await fetch(path)).status, 401)
  assert.equal((await post(path, '', pick(photo))).status, 401)
  assert.equal((await post(path, a, pick(photo), { origin: 'https://outside.invalid' })).status, 403)
  assert.equal((await post(path, a, pick(photo), { 'content-type': 'text/plain' })).status, 415)
  assert.equal((await post(path, a, { ...pick(photo), version: 'old' })).status, 409)
  assert.equal((await post(path, a, pick(photo))).status, 200)
  assert.equal(
    (await (await post(base + '/api/v1/media/query', b, { collection: 'favorites' })).json()).items[0].id,
    photo.id,
  )
  const state = await (await fetch(path, { headers: { cookie: b } })).json()
  assert.deepEqual(state, { revision: 1, albums: [] })
  assert.equal(
    (await post(path, b, { action: 'delete', confirm: 'delete', revision: 1, album: 'favorites' })).status,
    400,
  )
  assert.equal(
    (await post(path, a, { action: 'create', name: '旅行', media: photo.id, version: 'stale' })).status,
    409,
  )
  assert.deepEqual(await (await fetch(path, { headers: { cookie: b } })).json(), state)
})
