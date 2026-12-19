import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  rename,
  symlink,
  writeFile,
  unlink,
  link,
} from 'node:fs/promises'
import { createApp } from '../server/main.mjs'
import { library } from '../server/library.mjs'

async function fixture(t) {
  const base = await mkdtemp(join(tmpdir(), 'onepic-folder-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const paths = [join(base, 'archive'), join(base, 'camera')]
  for (const path of paths) {
    await mkdir(join(path, '2025'), { recursive: true })
    await writeFile(join(path, '2025', 'clip.mp4'), 'abc')
  }
  const mounts = paths.map((path, i) => ({ path, name: i ? '相机' : '旧照片', allowWrite: i === 1 }))
  return { base, paths, mounts, database: join(base, 'private.db'), path: join(paths[1], '2025', 'clip.mp4') }
}
const enable = { mode: 'rw', previous: null, confirmWrite: true }
const trash = (item) => ({ confirm: 'trash', version: item.version })
const linux = { skip: process.platform !== 'linux' }

test(
  'mount permissions are per directory, authenticated, persisted and capped by server configuration',
  linux,
  async (t) => {
    const { mounts, database, base, path } = await fixture(t)
    const password = randomUUID()
    const app = await createApp({ mounts, database, password })
    await new Promise((r) => app.listen(0, '127.0.0.1', r))
    t.after(() => {
      if (app.listening) app.close()
    })
    const url = 'http://127.0.0.1:' + app.address().port
    let cookie = ''
    const call = (path, body, extras = {}) =>
      fetch(url + '/api/' + path, {
        method: body ? 'POST' : 'GET',
        headers: { cookie, 'content-type': 'application/json', ...extras },
        body: JSON.stringify(body),
      })
    const get = async (path) => (await call(path)).json()
    assert.equal((await call('v1/folders')).status, 401)
    const auth = await call('setup', { username: 'owner', code: password, password: crypto.randomUUID() })
    cookie = auth.headers.get('set-cookie').split(';')[0]
    assert.deepEqual(await get('media'), [])
    const state = await get('v1/folders')
    assert.ok(!JSON.stringify(state).includes(base))
    const [a, b] = state.folders.map((f) => 'v1/folders/' + f.id)
    assert.equal((await call(a, enable)).status, 403)
    assert.equal((await call(a, { mode: 'ro', previous: null })).status, 204)
    assert.equal((await call(b, enable, { origin: 'https://invalid.example' })).status, 403)
    assert.equal((await call(b, enable, { 'content-type': 'text/plain' })).status, 415)
    assert.equal((await call(b, { ...enable, confirmWrite: false })).status, 403)
    assert.equal((await call(b, enable)).status, 204)
    assert.equal((await call(b, enable)).status, 409)
    const rows = await get('media')
    assert.equal(rows.length, 2)
    assert.ok(!JSON.stringify(rows).includes(base))
    const camera = rows.find((r) => r.writable),
      archive = rows.find((r) => !r.writable)
    const dest = (item) => 'v1/media/' + item.id + '/trash'
    assert.equal((await call(dest(archive), { ...trash(archive), path })).status, 403)
    assert.equal((await call(dest(camera), { version: camera.version })).status, 400)
    assert.equal((await call(dest(camera), trash(camera), { cookie: '' })).status, 401)
    assert.equal((await call(dest(camera), trash(camera))).status, 204)
    assert.equal((await fetch(url + camera.url, { headers: { cookie } })).status, 404)
    assert.equal((await get('media')).length, 1)
    await assert.rejects(readFile(path), { code: 'ENOENT' })
    const [item] = (await get('v1/folders')).trash
    const recover = 'v1/trash/' + item.id + '/restore'
    assert.equal((await call(b, { mode: 'ro', previous: 'rw' })).status, 204)
    assert.equal((await call(recover, { confirm: 'restore' })).status, 403)
    assert.equal((await call(b, { ...enable, previous: 'ro' })).status, 204)
    await new Promise((r) => app.close(r))
    const after = await library(mounts, database)
    assert.equal(after.folders().folders[1].mode, 'rw')
    await after.scan()
    await writeFile(path, 'different')
    await assert.rejects(after.modify(item.id, 'restore', { confirm: 'restore' }))
    assert.equal(await readFile(path, 'utf8'), 'different')
    await unlink(path)
    await after.modify(item.id, 'restore', { confirm: 'restore' })
    assert.equal(await readFile(path, 'utf8'), 'abc')
    assert.equal(after.folders().trash.length, 0)
    const current = (await after.scan()).find((r) => r.writable)
    await assert.rejects(after.modify(current.id, 'trash', trash(camera)))
    await after.modify(current.id, 'trash', trash(current))
    const [second] = after.folders().trash
    await assert.rejects(after.modify(second.id, 'purge', { confirm: 'trash' }))
    await after.modify(second.id, 'purge', { confirm: 'purge' })
    assert.deepEqual(await readdir(join(mounts[1].path, '2025')), [])
    assert.equal(await readFile(join(mounts[0].path, '2025', 'clip.mp4'), 'utf8'), 'abc')
    after.close()
    mounts[1].allowWrite = false
    const limited = await library(mounts, database)
    assert.equal(limited.folders().folders[1].mode, 'ro')
    limited.close()
  },
)

test(
  'reject overlapping paths, stale versions, hard links, swapped parent and symlink targets',
  linux,
  async (t) => {
    const { paths, mounts, database, path } = await fixture(t)
    await assert.rejects(library([...mounts, { path: join(paths[0], '2025') }], database), /overlapping/)
    const lib = await library(mounts, database)
    t.after(() => lib.close())
    const [item] = await lib.mount(lib.folders().folders[1].id, enable)
    const remove = () => lib.modify(item.id, 'trash', trash(item))
    const original = join(paths[1], '2025'),
      other = join(paths[0], '2025')
    await rename(original, original + '-old')
    await symlink(other, original)
    await assert.rejects(remove())
    await unlink(original)
    await rename(original + '-old', original)
    await unlink(path)
    const outside = join(other, 'clip.mp4')
    await symlink(outside, path)
    await assert.rejects(remove())
    await unlink(path)
    await writeFile(path, 'abc')
    await assert.rejects(remove())
    await unlink(path)
    await link(outside, path)
    const [alias] = await lib.scan()
    await assert.rejects(lib.modify(alias.id, 'trash', trash(alias)))
    assert.equal(await readFile(outside, 'utf8'), 'abc')
    assert.equal(lib.folders().trash.length, 0)
  },
)

test('trashing aborts the active plugin, removes hits and invalidates stale previews', linux, async (t) => {
  const { mounts, database } = await fixture(t)
  let started
  const ready = new Promise((r) => (started = r))
  const plugin = {
    id: 'fake',
    stepMs: 1000,
    async *run(fd, done, signal) {
      const event = {
        atMs: 0,
        text: 'match',
        preview: Buffer.from([255, 216, 255, 217]).toString('base64'),
        confidence: 1,
      }
      yield { durationMs: 2000 }
      yield event
      started(signal)
      await new Promise((r) => signal.addEventListener('abort', r, { once: true }))
      yield { ...event, atMs: 1000 }
    },
  }
  const lib = await library(mounts, database, plugin)
  t.after(() => lib.close())
  const [item] = await lib.mount(lib.folders().folders[1].id, enable)
  lib.ocr.change(item.id, 'start')
  const signal = await ready
  assert.equal((await lib.ocr.search({ query: 'match' })).hits.length, 1)
  await Promise.all([lib.scan(), lib.modify(item.id, 'trash', trash(item))])
  assert.ok(signal.aborted)
  assert.deepEqual(lib.ocr.status().jobs, [])
  assert.equal(await lib.ocr.preview(item.id, 0), undefined)
  assert.deepEqual((await lib.ocr.search({ query: 'match' })).hits, [])
  assert.deepEqual(await lib.scan(), [])
})

test('state paths inside even an aliased read-only folder are rejected before writing', linux, async (t) => {
  const { base, mounts, paths } = await fixture(t)
  const alias = join(base, 'alias')
  await symlink(paths[0], alias)
  await assert.rejects(library(mounts, join(alias, 'private', 'data.db')), /outside media/)
  assert.deepEqual(await readdir(paths[0]), ['2025'])
})
