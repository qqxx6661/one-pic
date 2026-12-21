import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../server/main.mjs'

test('desktop picker is private to an authenticated admin, enforces the grant and persists a downgrade', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'onepic-mac-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const database = join(base, 'state', 'onepic.sqlite')
  const path = join(base, 'photos')
  await mkdir(path)
  await writeFile(join(path, 'one.jpg'), 'example')
  const config = { path, nativeId: 'mac', allowWrite: true, preferWrite: true }
  let picked = config,
    remembered
  const desktop = {
    secret: 'a'.repeat(64),
    pick: async () => picked,
    remember: (id) => {
      remembered = id
    },
    forget: () => {
      remembered = null
    },
    hasModels: () => false,
  }
  let cookie = 'onepicDesktop=' + desktop.secret
  let app
  const start = async (directory) => {
    app = await createApp({ desktop, directory, database })
    await new Promise((r) => app.listen(0, '127.0.0.1', r))
  }
  await start([])
  t.after(() => app.close())
  const call = (path, data, headers = {}) =>
    fetch('http://127.0.0.1:' + app.address().port + '/api/' + path, {
      method: data ? 'POST' : 'GET',
      headers: { cookie, 'content-type': 'application/json', ...headers },
      body: data ? JSON.stringify(data) : undefined,
    })
  const auth = async (action) => {
    const response = await call(action, { username: '管理员', password: 'pass-1234' })
    assert.equal(response.status, 204)
    cookie += '; ' + response.headers.get('set-cookie').split(';')[0]
  }
  const picker = () => call('v1/desktop', { action: 'add' })
  const folder = async () => (await (await call('v1/folders')).json()).folders[0]
  assert.equal((await call('auth', null, { cookie: '' })).status, 403)
  assert.equal((await call('auth', null, { origin: 'https://other.invalid' })).status, 403)
  assert.equal((await picker()).status, 401)
  await auth('setup')
  assert.equal((await call('v1/desktop', { action: 'add', path: '/' })).status, 400)
  picked = null
  assert.equal((await picker()).status, 204)
  picked = config
  assert.equal((await picker()).status, 200)
  assert.equal(remembered, 'mac')
  let root = await folder()
  assert.equal(root.mode, 'rw')
  assert.equal(JSON.stringify(root).includes(path), false)
  const item = (await (await call('media')).json())[0]
  assert.equal(item.writable, true)
  const bind = (mode, extra = {}) =>
    call('v1/folders/' + root.id, { previous: root.mode, revision: root.revision, mode, ...extra })
  assert.equal((await bind('ro')).status, 204)
  assert.equal(
    (await call('v1/media/' + item.id + '/trash', { confirm: 'trash', version: item.version })).status,
    403,
  )
  await new Promise((r) => app.close(r))
  await start([config])
  cookie = 'onepicDesktop=' + desktop.secret
  await auth('login')
  root = await folder()
  assert.equal(root.mode, 'ro')
  assert.equal((await bind('rw')).status, 403)
  assert.equal((await bind('rw', { confirmWrite: true })).status, 204)
  root = await folder()
  assert.equal(root.mode, 'rw')
  assert.equal((await bind(null, { selection: [], confirmRemove: true })).status, 204)
  assert.equal(remembered, null)
  picked = { ...config, allowWrite: false }
  assert.equal((await picker()).status, 200)
  root = await folder()
  assert.equal(root.mode, 'ro')
  assert.equal(root.allowWrite, false)
  assert.equal((await bind('rw', { confirmWrite: true })).status, 403)
  assert.equal(await readFile(join(path, 'one.jpg'), 'utf8'), 'example')
})
