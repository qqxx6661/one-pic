import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../server/main.mjs'
import { library } from '../server/library.mjs'

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'onepic-pick-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, '图库')
  for (const sub of [
    '手机/今年',
    '手机/去年',
    '旅行',
    '旅行2',
    '.private',
    '@Recycle',
    '@Recently-Snapshot',
    '@eaDir',
  ]) {
    await mkdir(join(path, sub), { recursive: true })
    await writeFile(join(path, sub, 'clip.mp4'), 'abc')
  }
  await writeFile(join(path, 'root.jpg'), 'root')
  await symlink(dir, join(path, 'link'))
  return { database: join(dir, 'library.sqlite'), path, mounts: [{ path }] }
}
const state = (lib) => lib.folders().folders[0]
const choose = (root, selection) => ({
  previous: root.mode,
  mode: selection.length ? 'ro' : null,
  revision: root.revision,
  selection,
})

test('authenticated picker lists one level only and revokes original and cached preview URLs after narrowing', async (t) => {
  const { database, mounts, path } = await fixture(t)
  const password = randomUUID()
  const app = await createApp({
    database,
    mounts,
    password,
    previewOptions: {
      delayMs: 0,
      render: async () => ({ jpeg: Buffer.from([255, 216, 1, 255, 217]), seconds: 1 }),
    },
  })
  await new Promise((r) => app.listen(0, '127.0.0.1', r))
  t.after(() => app.close())
  let cookie = ''
  const call = (url, data, headers) =>
    fetch('http://127.0.0.1:' + app.address().port + url, {
      method: data ? 'POST' : 'GET',
      headers: { cookie, 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(data),
    })
  const login = await call('/api/setup', { username: 'owner', code: password, password: crypto.randomUUID() })
  cookie = login.headers.get('set-cookie').split(';')[0]
  const root = async () => (await (await call('/api/v1/folders')).json()).folders[0]
  const start = await root()
  const save = '/api/v1/folders/' + start.id
  const browse = save + '/browse'
  assert.equal((await call(browse, {}, { cookie: '' })).status, 401)
  assert.equal((await call(browse, {}, { origin: 'https://invalid.example' })).status, 403)
  assert.equal((await call(browse, {}, { 'content-type': 'text/plain' })).status, 415)
  assert.equal((await call(browse)).status, 405)
  const listing = await (await call(browse, {})).json()
  assert.deepEqual(
    listing.entries.map((e) => e.relative),
    ['手机', '旅行', '旅行2'],
  )
  assert.ok(!JSON.stringify(listing).includes(path))
  for (const relative of [
    '../',
    '/',
    '手机/../旅行',
    '手机//今年',
    '手机\\去年',
    '.private',
    '@Recycle',
    '@eaDir',
    'link',
    'root.jpg',
    42,
  ]) {
    assert.ok([400, 403, 404].includes((await call(browse, { relative })).status), relative)
  }
  const phone = await (await call(browse, { relative: '手机' })).json()
  const year = phone.entries.find((c) => c.relative === '手机/今年')
  const trip = listing.entries[1]
  assert.deepEqual(await (await call('/api/media')).json(), [])
  for (const invalid of [
    [trip, trip],
    [phone.current, year],
    [listing.current, trip],
    Array(129).fill(trip),
  ]) {
    assert.equal((await call(save, choose(start, invalid))).status, 400)
  }
  assert.equal((await call(save, choose(start, [{ ...trip, token: 'stale' }]))).status, 409)
  assert.equal((await call(save, { ...choose(start, [trip]), mode: 'rw', confirmWrite: true })).status, 403)
  assert.equal((await call(save, choose(start, [year, trip]))).status, 204)
  const rows = await (await call('/api/media')).json()
  assert.deepEqual(rows.map((r) => r.relativeName).sort(), ['手机/今年/clip.mp4', '旅行/clip.mp4'])
  const old = rows.find((r) => r.relativeName.startsWith('旅行/'))
  assert.equal((await call(old.url)).status, 200)
  assert.equal((await call(old.poster)).status, 200)
  assert.equal((await call(old.poster)).headers.get('X-OnePic-Cache'), 'hit')
  const current = await root()
  const narrow = choose(current, [year])
  assert.equal((await call(save, narrow)).status, 400)
  assert.equal((await call(save, { ...narrow, confirmRemove: true })).status, 204)
  assert.equal((await call(save, choose(current, [trip, year]))).status, 409)
  assert.equal((await call(old.url)).status, 404)
  assert.equal((await call(old.poster)).status, 404)
  assert.equal((await (await call('/api/v1/previews')).json()).count, 0)
  assert.equal(await readFile(join(path, '旅行', 'clip.mp4'), 'utf8'), 'abc')
})

test('saved scope survives restart, replacement requires reselection and clearing never enables the legacy root', async (t) => {
  const { database, path } = await fixture(t)
  let lib = await library(path, database)
  t.after(() => lib.close())
  assert.equal((await lib.scan()).length, 5)
  const root = state(lib)
  const trip = (await lib.browse(root.id, { relative: '旅行' })).current
  const [row] = await lib.mount(root.id, { ...choose(root, [trip]), confirmRemove: true })
  assert.equal(row.relativeName, '旅行/clip.mp4')
  lib.close()
  lib = await library(path, database)
  assert.deepEqual(await lib.scan(), [row])
  await rename(join(path, '旅行'), join(path, 'renamed'))
  await mkdir(join(path, '旅行'))
  await writeFile(join(path, '旅行', 'replacement.jpg'), 'new content')
  assert.equal(await lib.open(row.id), null)
  assert.equal(state(lib).selection[0].unavailable, true)
  assert.deepEqual(await lib.scan(), [])
  await assert.rejects(lib.mount(root.id, choose(state(lib), [trip])), { status: 409 })
  const replacement = (await lib.browse(root.id, { relative: '旅行' })).current
  assert.equal((await lib.mount(root.id, choose(state(lib), [replacement])))[0].title, 'replacement.jpg')
  assert.deepEqual(await lib.mount(root.id, { ...choose(state(lib), []), confirmRemove: true }), [])
  lib.close()
  lib = await library(path, database)
  assert.equal(state(lib).mode, null)
  assert.deepEqual(await lib.scan(), [])
})

test('directory listing paginates without duplicates, independent of filesystem order', async (t) => {
  const { database, mounts, path } = await fixture(t)
  const lib = await library(mounts, database)
  t.after(() => lib.close())
  for (let i = 201; i >= 0; i--) await mkdir(join(path, '旅行', 'folder' + i))
  const names = []
  let after = ''
  do {
    const page = await lib.browse(state(lib).id, { relative: '旅行', after })
    assert.ok(page.entries.length <= 100)
    names.push(...page.entries.map((c) => c.relative))
    after = page.after
  } while (after)
  assert.deepEqual(names, Array.from({ length: 202 }, (_, i) => '旅行/folder' + i).sort())
})

test(
  'write permission applies to the selected scope only, including trash restoration',
  { skip: process.platform !== 'linux' },
  async (t) => {
    const { database, path } = await fixture(t)
    const lib = await library([{ path, allowWrite: true }], database)
    t.after(() => lib.close())
    const { id } = state(lib)
    const [, trip, other] = (await lib.browse(id, {})).entries
    const write = (choice) => ({
      ...choose(state(lib), [choice]),
      confirmRemove: true,
      mode: 'rw',
      confirmWrite: true,
    })
    const [row] = await lib.mount(id, write(trip))
    await lib.modify(row.id, 'trash', { confirm: 'trash', version: row.version })
    const [bin] = lib.folders().trash
    const stale = state(lib)
    await lib.mount(id, write(other))
    assert.deepEqual(lib.folders().trash, [])
    await assert.rejects(lib.modify(bin.id, 'restore', { confirm: 'restore' }), { status: 403 })
    await assert.rejects(lib.mount(id, { mode: 'ro', previous: 'rw', revision: stale.revision }), {
      status: 409,
    })
    await lib.mount(id, write(trip))
    await lib.modify(bin.id, 'restore', { confirm: 'restore' })
    assert.equal(await readFile(join(path, '旅行', 'clip.mp4'), 'utf8'), 'abc')
  },
)
