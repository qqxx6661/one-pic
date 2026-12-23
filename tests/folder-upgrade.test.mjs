import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { library } from '../server/library.mjs'

// Can also seed from an unpacked 0.22 release by pointing this at its server/library.mjs.
test('upgrade preserves account grants, old albums, favorites, managed uploads, moved IDs and original files', async (t) => {
  const seed = process.env.ONEPIC_UPGRADE_MODULE
    ? (await import(process.env.ONEPIC_UPGRADE_MODULE)).library
    : library
  const dir = await mkdtemp(join(tmpdir(), 'onepic-upgrade-'))
  const root = join(dir, 'photos'),
    file = join(dir, 'library.db'),
    config = [{ path: root, allowWrite: true }]
  for (const name of ['普通相册', '已归档', '手机', '其他']) {
    await mkdir(join(root, name), { recursive: true })
    await writeFile(join(root, name, name + '.jpg'), name)
  }
  let lib = await seed(config, file)
  t.after(async () => {
    lib?.close()
    await rm(dir, { recursive: true, force: true })
  })
  const mount = lib.folders().folders[0].id
  const initial = await lib.mount(mount, { mode: 'rw', previous: null, confirmWrite: true })
  const password = randomUUID(),
    proof = randomUUID()
  const auth = lib.accounts({ fresh: true, password: proof })
  const owner = await auth.authenticate('setup', { username: 'owner', password, code: proof })
  const op = (action, body = {}) => lib.organize({ action, ...body }, undefined, 'admin')
  const base = (await op('state')).folders[0].id
  const { entries } = await lib.browse(mount, {})
  const users = await auth.manage(auth.session(owner), {
    action: 'create',
    username: 'reader',
    password: randomUUID(),
    grants: [{ mount, ...entries.find((e) => e.relative === '已归档') }],
  })
  const reader = users.find((u) => u.username === 'reader')
  const space = await op('space', { base, owner: reader.id, name: '个人图库' })
  await writeFile(join(root, '个人图库', 'private.jpg'), 'private')
  const bound = await op('bind', {
    base,
    token: entries.find((e) => e.relative === '已归档').token,
    name: '已归档',
  })
  const album = await op('album', { base, name: '旅行' })
  const moved = initial.find((i) => i.title === '其他.jpg')
  await op('move', { media: moved.id, location: moved.placement, album: album.id })
  const favorite = initial.find((i) => i.title === '普通相册.jpg')
  lib.collections.update({
    action: 'set',
    media: favorite.id,
    version: favorite.version,
    album: 'favorites',
    selected: true,
  })
  const before = await lib.scan()
  const savedFolders = lib.folders()
  lib.close()
  lib = null
  // Exercise the old logical album format alongside real folder albums.
  const db = new DatabaseSync(file)
  const id = 'b'.repeat(32)
  db.prepare('INSERT INTO collections VALUES(?,?)').run(id, '旧相册')
  db.prepare('INSERT INTO collection_items VALUES(?,?,?)').run(id, favorite.id, mount)
  db.exec(
    'DROP TABLE IF EXISTS directory_rules; DROP TABLE IF EXISTS directory_scopes; DROP TABLE IF EXISTS directory_state',
  )
  db.close()
  const original = before.map((p) => [p.id, p.version, p.relativeName])
  for (let i = 0; i < 2; i++) {
    lib = await library(config, file)
    const profile = lib.accounts({ fresh: false })
    const key = await profile.authenticate('login', { username: 'owner', password })
    assert.equal(profile.session(key).user.role, 'admin')
    assert.deepEqual(profile.list(), users)
    const after = await lib.scan()
    assert.deepEqual(
      after.map((p) => [p.id, p.version, p.relativeName]),
      original,
    )
    assert.deepEqual(lib.folders(), savedFolders)
    assert.equal((await op('state')).spaces[0].id, space.id)
    assert.equal((await op('state')).albums.find((a) => a.id === bound.id).mode, 'ro')
    assert.equal(lib.page({ collection: id }).total, 1)
    assert.equal(lib.page({ collection: 'favorites' }).total, 1)
    assert.equal(lib.page({ collection: album.id }).total, 1)
    assert.equal((await op('state')).count, 0)
    const preview = await op('previewFolders', { mount })
    assert.deepEqual(preview.rows.map((r) => r.path).sort(), ['其他', '手机'])
    if (i === 0) {
      lib.close()
      lib = null
    } else
      await op('saveFolders', {
        mount,
        revision: preview.root.version,
        base: preview.base,
        confirmWrite: true,
        changes: preview.rows.map((row) => ({ ...row, role: 'inbox', access: 'rw' })),
      })
  }
  assert.equal((await op('state')).count, 1)
  assert.equal(lib.page({ collection: id }).total, 1)
  assert.equal(lib.page({ collection: 'favorites' }).total, 1)
  assert.equal(lib.page({ collection: album.id }).total, 1)
  assert.equal(await readFile(join(root, '旅行', '其他.jpg'), 'utf8'), '其他')
  assert.equal(await readFile(join(root, '普通相册', '普通相册.jpg'), 'utf8'), '普通相册')
  assert.equal(await readFile(join(root, '个人图库', 'private.jpg'), 'utf8'), 'private')
})
