import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { library } from '../server/library.mjs'
import { createApp } from '../server/main.mjs'

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'onepic-pages-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const directory = join(root, 'photos')
  for (let i = 0; i < 3; i++) {
    const dir = join(directory, String(i))
    await mkdir(dir, { recursive: true })
    for (let j = 0; j < 86; j++) {
      const name = j === 0 ? '海边 École_100%.MP4' : j + (j % 2 ? '.jpg' : '.mp4')
      const file = join(dir, name)
      await writeFile(file, 'test')
      await utimes(file, 1000000000 + (j % 3), 1000000000 + (j % 3))
    }
  }
  return { directory, database: join(root, 'private.sqlite'), password: randomUUID() }
}

test('paging handles timestamp/name ties, reverse order, whole-library search and local selections', async (t) => {
  const { directory, database } = await fixture(t)
  const lib = await library(directory, database)
  t.after(() => lib.close())
  const all = await lib.scan()
  assert.equal(all.length, 258)
  const collect = (options, expected) => {
    const rows = []
    let cursor
    do {
      const page = lib.page({ ...options, cursor })
      assert.equal(page.total, expected.length)
      assert.equal(page.videos, expected.filter((m) => m.video).length)
      assert.ok(page.items.length <= (options.limit ?? 120))
      rows.push(...page.items)
      assert.ok(rows.length <= expected.length)
      cursor = page.nextCursor
    } while (cursor)
    assert.deepEqual(rows, expected)
  }
  collect({}, all)
  collect({ oldest: true, limit: 7 }, all.toReversed())
  collect(
    { video: true, limit: 11 },
    all.filter((m) => m.video),
  )
  collect(
    { query: '  éCOLE   海边 _100%   ' },
    all.filter((m) => m.title.startsWith('海边')),
  )
  collect({ query: '%_' }, [])
  collect({ ids: [] }, [])
  const selected = all.filter((_, i) => i % 2 === 0)
  const ids = [...selected.map((m) => m.id), selected[0].id, '0'.repeat(64)]
  collect({ ids, limit: 30 }, selected)
  collect(
    { ids, exclude: true, video: true },
    all.filter((m) => m.video && !selected.includes(m)),
  )
})

test('cursors reject a different selection, sort order, invalid data, or a changed catalog', async (t) => {
  const { directory, database } = await fixture(t)
  const lib = await library(directory, database)
  t.after(() => lib.close())
  await lib.prepare(true)
  const { nextCursor: cursor } = lib.page({})
  for (const data of [
    null,
    [],
    { limit: 0 },
    { limit: 121 },
    { limit: 1.3 },
    { cursor: 'oops' },
    { ids: ['../outside'] },
    { oldest: 'yes' },
    { video: 1 },
    { query: 'a'.repeat(257) },
    { query: '\0' },
    { exclude: true },
    { path: '/' },
  ])
    assert.throws(() => lib.page(data), { status: 400 })
  for (const filter of [{ query: '海边' }, { oldest: true }, { video: true }, { ids: [] }]) {
    assert.throws(() => lib.page({ ...filter, cursor }), { status: 409 })
  }
  await lib.prepare(true)
  assert.equal(lib.page({ cursor }).items.length, 120)
  await writeFile(join(directory, 'new.webp'), 'photo')
  await lib.prepare(false)
  assert.throws(() => lib.page({ cursor }), { status: 409 })
  assert.equal(lib.page({}).total, 259)
})

test('authenticated page API scans once, supports explicit refresh and keeps filenames out of cursors', async (t) => {
  const config = await fixture(t)
  const app = await createApp(config)
  await new Promise((r) => app.listen(0, '127.0.0.1', r))
  t.after(() => app.close())
  const base = 'http://127.0.0.1:' + app.address().port
  const path = '/api/v1/media/query'
  let cookie = ''
  const post = (data, extra = {}) =>
    fetch(base + path, {
      method: 'POST',
      body: JSON.stringify(data),
      headers: { cookie, 'Content-Type': 'application/json', ...extra },
    })
  assert.equal((await post({})).status, 401)
  const login = await fetch(base + '/api/setup', {
    method: 'POST',
    body: JSON.stringify({ username: 'owner', code: config.password, password: crypto.randomUUID() }),
    headers: { 'Content-Type': 'application/json' },
  })
  cookie = login.headers.get('set-cookie').split(';')[0]
  assert.equal((await post({}, { origin: 'https://wrong.invalid' })).status, 403)
  assert.equal((await post({}, { 'content-type': 'text/plain' })).status, 415)
  assert.equal((await post({ id: 'bad' })).status, 400)
  const first = await (await post({})).json()
  assert.equal(first.total, 258)
  assert.equal(first.items.length, 120)
  assert.match(first.nextCursor, /^[a-f0-9]{64}\.[a-f0-9]{64}$/)
  assert.ok(!JSON.stringify(first).includes(config.directory))
  const ids = first.items.map((m) => m.id)
  assert.equal((await (await post({ ids })).json()).total, 120)
  await writeFile(join(config.directory, 'later.png'), 'later')
  const next = await (await post({ cursor: first.nextCursor })).json()
  assert.equal(next.total, 258)
  assert.ok(next.items.every((m) => !ids.includes(m.id)))
  const head = await fetch(base + '/api/media', { method: 'HEAD', headers: { cookie } })
  assert.equal(Number(head.headers.get('X-OnePic-Videos')), 129)
  assert.equal((await head.text()).length, 0)
  const sync = JSON.parse(head.headers.get('X-OnePic-Sync'))
  assert.equal(sync.stats.added, 1)
  assert.equal(sync.stats.reused, 258)
  assert.ok(sync.retryAt > sync.serverTime)
  const repeat = await fetch(base + '/api/media', { method: 'HEAD', headers: { cookie } })
  assert.equal(repeat.status, 429)
  assert.ok(Number(repeat.headers.get('retry-after')) > 0)
  const cached = await fetch(base + '/api/media', {
    method: 'HEAD',
    headers: { cookie, 'X-OnePic-Catalog': 'cached' },
  })
  assert.equal(cached.status, 200)
  assert.equal(JSON.parse(cached.headers.get('X-OnePic-Sync')).at, sync.at)
  assert.equal((await post({ cursor: next.nextCursor })).status, 409)
  assert.equal((await (await post({ query: 'later' })).json()).items[0].title, 'later.png')
})

test('month jumps cover unloaded pages and keep the filtered timeline and total in both directions', async (t) => {
  const { directory, database } = await fixture(t)
  const lib = await library(directory, database)
  t.after(() => lib.close())
  for (const day of ['1999-12-10', '2024-02-29', '2024-03-06']) {
    const file = join(directory, day + '.jpg')
    await writeFile(file, 'sample')
    const time = new Date(day + 'T12:00:00')
    await utimes(file, time, time)
  }
  await lib.scan()
  const base = { timeline: true, kind: 'photo' }
  const page = lib.page(base)
  assert.equal(page.items.length, 120)
  assert.deepEqual(
    page.months.map((m) => [m.month, m.count]),
    [
      ['2024-03', 1],
      ['2024-02', 1],
      ['2001-09', 129],
      ['1999-12', 1],
    ],
  )
  const last = lib.page({ ...base, startMonth: '1999-12' })
  assert.equal(last.total, 132)
  assert.equal(last.items.length, 1)
  assert.equal(last.items[0].date, '1999-12-10')
  assert.deepEqual(last.months, page.months)
  const start = { ...base, oldest: true, startMonth: '2024-02', limit: 1 }
  const next = lib.page(start)
  assert.equal(next.items[0].date, '2024-02-29')
  assert.deepEqual(next.months, page.months.toReversed())
  assert.equal(lib.page({ ...start, cursor: next.nextCursor }).items[0].date, '2024-03-06')
  assert.throws(() => lib.page({ ...start, startMonth: '2024-01', cursor: next.nextCursor }), { status: 409 })
  assert.throws(() => lib.page({ ...base, startMonth: '2024-13' }), { status: 400 })
  assert.throws(() => lib.page({ startMonth: '2024-10' }), { status: 400 })
  assert.equal(lib.page({ ...base, from: '2024-03-01' }).months.length, 1)
})
