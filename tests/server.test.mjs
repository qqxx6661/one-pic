import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, symlink, writeFile, mkdir, rm, readFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createApp } from '../server/main.mjs'
import { byteRange } from '../server/library.mjs'

test('byte ranges are clamped and invalid requests rejected', () => {
  assert.deepEqual(byteRange('bytes=-4', 10), { start: 6, end: 9 })
  assert.deepEqual(byteRange('bytes=0-', 10), { start: 0, end: 9 })
  assert.deepEqual(byteRange('bytes=4-18', 10), { start: 4, end: 9 })
  for (const h of ['bytes=-0', 'bytes=-', 'bytes=10-', 'bytes=1-0', 'bytes=2-4,8-9'])
    assert.equal(byteRange(h, 10), null)
})
test('private mode rejects weak legacy passwords', async () => {
  await assert.rejects(createApp({ directory: '.', password: 'short' }), /ONEPIC_PASSWORD/)
})
test('authentication, scan, seek, media isolation and session revocation', async (t) => {
  const dir = await mkdtemp(join(process.cwd(), '.onepic-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const folder = join(dir, 'media'),
    secret = join(dir, 'outside.jpg')
  await mkdir(folder)
  await writeFile(secret, 'hidden')
  const media = join(folder, 'photo.mp4')
  await writeFile(media, '0123456789')
  await writeFile(join(folder, '.hidden.jpg'), 'ignored')
  await writeFile(join(folder, 'note.txt'), 'ignored')
  await symlink(secret, join(folder, 'link.jpg'))
  const password = randomUUID()
  const app = await createApp({ directory: folder, password, database: join(dir, 'test.db') })
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve))
  t.after(() => app.close())
  const request = (url, options) => fetch('http://127.0.0.1:' + app.address().port + url, options)
  const login = (password) =>
    request('/api/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password }),
    })
  assert.equal((await request('/api/media')).status, 401)
  assert.equal((await login('other')).status, 401)
  const auth = await request('/api/setup', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'owner', password: crypto.randomUUID(), code: password }),
  })
  assert.equal(auth.status, 204)
  const cookie = auth.headers.get('set-cookie').split(';')[0]
  const headers = { cookie }
  const result = await (await request('/api/media', { headers })).json()
  assert.deepEqual(
    result.map((x) => x.title),
    ['photo.mp4'],
  )
  assert.ok(!JSON.stringify(result).includes(dir))
  const url = result[0].url
  assert.equal((await request(url)).status, 401)
  assert.equal((await request(url, { headers: { ...headers, origin: 'https://example.org' } })).status, 403)
  const partial = await request(url, { headers: { ...headers, range: 'bytes=2-4' } })
  assert.equal(partial.status, 206)
  assert.equal(partial.headers.get('content-range'), 'bytes 2-4/10')
  assert.equal(await partial.text(), '234')
  assert.equal((await request(url, { headers: { ...headers, range: 'bytes=10-' } })).status, 416)
  assert.equal(await (await request(url, { headers })).text(), '0123456789')
  assert.equal((await request(url, { headers, method: 'DELETE' })).status, 405)
  assert.equal(await readFile(media, 'utf8'), '0123456789')
  await unlink(media)
  await symlink(secret, media)
  assert.equal((await request(url, { headers })).status, 404)
  assert.equal((await request('/api/logout', { method: 'POST', headers })).status, 204)
  assert.equal((await request('/api/media', { headers })).status, 401)
})

test('demo clip supports seek before importing any personal files', async (t) => {
  const app = await createApp({})
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve))
  t.after(() => app.close())
  const url = 'http://127.0.0.1:' + app.address().port
  const partial = await fetch(url + '/demo/2.mp4', { headers: { range: 'bytes=50-75' } })
  assert.equal(partial.status, 206)
  assert.match(partial.headers.get('content-range'), /^bytes 50-75\//)
  assert.equal((await partial.arrayBuffer()).byteLength, 26)
  assert.equal((await fetch(url + '/api/media')).status, 404)
})
