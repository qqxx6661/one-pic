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
  // Both native hosts use the two-step picker. Cancelling must not publish files.
  const second = join(base, '相机')
  await mkdir(second)
  await writeFile(join(second, 'new.jpg'), 'example')
  picked = { ...config, path: second, nativeId: 'second', preferWrite: false }
  const { id: mount } = await (await call('v1/desktop', { action: 'select' })).json()
  const filing = async (data) => (await call('v1/filing', data)).json()
  const preview = await filing({ action: 'previewFolders', mount })
  assert.equal(preview.root.preferWrite, false)
  assert.equal(preview.rows.length, 1)
  assert.equal((await (await call('media')).json()).length, 1)
  await filing({
    action: 'saveFolders',
    mount,
    base: preview.base,
    revision: preview.root.version,
    changes: [{ path: '', token: mount, role: 'album', name: '旅行', access: 'ro' }],
  })
  const folders = await filing({ action: 'directories' })
  assert.equal(folders.roots[1].rows[0].name, '旅行')
  assert.equal(folders.roots[1].rows[0].mode, 'ro')
  assert.equal((await (await call('media')).json()).length, 2)
})

test('the 0.1 Mac album import matches bookmark + relative path + inode once and keeps old directories read-only', async (t) => {
  const { createHash } = await import('node:crypto')
  const { lstat } = await import('node:fs/promises')
  const { library } = await import('../server/library.mjs')
  const base = await mkdtemp(join(tmpdir(), 'onepic-old-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const database = join(base, 'state', 'onepic.sqlite')
  const path = join(base, 'old')
  await mkdir(path)
  const file = join(path, 'one.jpg')
  await writeFile(file, 'one')
  const ino = (await lstat(file, { bigint: true })).ino
  const key = (x) => createHash('sha256').update(x).digest('hex')
  const old = key('preview/one.jpg/' + ino)
  const bad = key('wrong/one.jpg/' + ino)
  const legacy = JSON.stringify({
    favorites: [old],
    albums: [
      { name: '旅行', ids: [old] },
      { name: '其他', ids: [bad] },
    ],
  })
  const start = () =>
    library(
      [{ path, nativeId: 'preview', allowWrite: true, preferWrite: true }],
      database,
      undefined,
      0,
      undefined,
      true,
      undefined,
      { desktop: { legacy } },
    )
  let lib = await start()
  const [first] = await lib.scan()
  assert.equal(first.writable, false)
  assert.equal(first.collections.length, 2)
  assert.ok(first.collections.includes('favorites'))
  const { albums } = lib.collections.list()
  assert.equal(albums.length, 2)
  assert.ok(first.collections.includes(albums.find((a) => a.name === '旅行').id))
  lib.collections.update({
    action: 'set',
    album: 'favorites',
    media: first.id,
    version: first.version,
    selected: false,
  })
  lib.close()
  lib = await start()
  t.after(() => lib.close())
  const [again] = await lib.scan()
  assert.equal(again.collections.includes('favorites'), false)
  assert.equal(lib.collections.list().albums.length, 2)
})
