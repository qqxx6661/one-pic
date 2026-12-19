import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { request } from 'node:http'
import { mkdir, mkdtemp, rename, rm, unlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { library } from '../server/library.mjs'
import { createApp } from '../server/main.mjs'

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'onepic-nas-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const directory = join(root, 'archive')
  await mkdir(directory)
  return { directory, database: join(root, 'catalog.sqlite'), password: randomUUID() }
}

test('external access needs a private library and exact origin, and validates legacy credentials', async (t) => {
  const options = await fixture(t)
  const origin = 'https://photos.home.arpa:4183'
  await assert.rejects(createApp({ origin }), /private directory/)
  await assert.rejects(createApp({ ...options, origin, password: '' }), /ONEPIC_PASSWORD/)
  for (const bad of [
    '*',
    'http://0.0.0.0',
    'http://*.nas',
    'file:///x',
    origin + '/',
    origin + '/q',
    origin + '?x',
    'http://person@nas',
  ]) {
    await assert.rejects(createApp({ ...options, origin: bad }))
  }
  await assert.rejects(createApp({ ...options, scanDelayMs: -1 }), /DELAY/)
  const app = await createApp({ ...options, origin })
  await new Promise((r) => app.listen(0, '127.0.0.1', r))
  t.after(() => app.close())
  const host = new URL(origin).host
  const login = (headers = {}) =>
    new Promise((resolve, reject) => {
      const req = request(
        {
          host: '127.0.0.1',
          port: app.address().port,
          path: '/api/setup',
          method: 'POST',
          headers: { host, origin, 'Content-Type': 'application/json', ...headers },
        },
        (res) => {
          res.resume()
          resolve(res)
        },
      )
      req.on('error', reject)
      req.end(JSON.stringify({ username: 'owner', code: options.password, password: crypto.randomUUID() }))
    })
  const ok = await login()
  assert.equal(ok.statusCode, 204)
  assert.match(ok.headers['set-cookie'][0], /; Secure;/)
  for (const headers of [
    { host: '127.0.0.1' },
    { host: 'evil.invalid', 'X-Forwarded-Host': host },
    { origin: 'http://' + host },
    { origin: 'null' },
    { host: 'photos.home.arpa' },
  ])
    assert.equal((await login(headers)).statusCode, 403)
})

test('bounded batches preserve tied timestamps and names, skip QTS trash and refresh on demand', async (t) => {
  const { directory, database } = await fixture(t)
  for (const part of ['@Recycle', '@Recently-Snapshot', '.thumbnails']) {
    await mkdir(join(directory, part))
    await writeFile(join(directory, part, 'skip.jpg'), 'skip')
  }
  for (let i = 0; i < 3; i++) {
    const folder = join(directory, String(i))
    await mkdir(folder)
    for (let j = 0; j < 100; j++) {
      const path = join(folder, j + '.jpg')
      await writeFile(path, 'test')
      await utimes(path, 1234567890, 1234567890)
    }
  }
  const lib = await library(directory, database)
  t.after(() => lib.close())
  const rows = () => JSON.parse([...lib.json()].join(''))
  const first = lib.prepare(true)
  assert.equal(first, lib.prepare(true))
  await first
  const initial = rows()
  assert.equal(initial.length, 300)
  assert.equal(new Set(initial.map((m) => m.id)).size, 300)
  assert.equal([...lib.json()].length, 4)
  await unlink(join(directory, initial[0].relativeName))
  await writeFile(join(directory, 'next.mp4'), 'test')
  await lib.prepare(true)
  assert.deepEqual(rows(), initial)
  await assert.rejects(lib.open(initial[0].id))
  const ongoing = lib.json()
  ongoing.next()
  await lib.prepare(false)
  assert.throws(() => ongoing.next(), /changed/)
  const current = rows()
  assert.equal(current.length, 300)
  assert.equal(current.filter((m) => m.video).length, 1)
  assert.equal(current[0].title, 'next.mp4')
  await rename(directory, directory + '-old')
  await mkdir(directory)
  await assert.rejects(lib.prepare(true))
  await assert.rejects(lib.prepare(false))
  await rm(directory, { recursive: true })
  await rename(directory + '-old', directory)
  assert.deepEqual(rows(), current)
})
