import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { basename, join } from 'node:path'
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
    assert.equal((await op('state')).count, 1)
    const [folder] = (await op('directories')).roots
    assert.equal(folder.selection[0].managed, true)
    assert.deepEqual(folder.rows.map((r) => r.path).sort(), ['', '其他', '手机', '普通相册'])
    assert.deepEqual(folder.rows.find((r) => r.path === '普通相册').legacy.albums, [
      { name: '旧相册', count: 1 },
    ])
    assert.ok(folder.rows.every((r) => r.kind === 'inbox' && r.mode === 'rw' && !r.notice))
    assert.deepEqual((await op('previewFolders', { mount })).rows, [])
    if (i === 0) {
      lib.close()
      lib = null
    }
  }
  assert.equal((await op('state')).count, 1)
  assert.equal(lib.page({ collection: id }).total, 1)
  assert.equal(lib.page({ collection: 'favorites' }).total, 1)
  assert.equal(lib.page({ collection: album.id }).total, 1)
  assert.equal(await readFile(join(root, '旅行', '其他.jpg'), 'utf8'), '其他')
  assert.equal(await readFile(join(root, '普通相册', '普通相册.jpg'), 'utf8'), '普通相册')
  assert.equal(await readFile(join(root, '个人图库', 'private.jpg'), 'utf8'), 'private')
})

test('existing mounts appear directly, keep read-only originals and allow mapping without write access', async (t) => {
  const seed = process.env.ONEPIC_UPGRADE_MODULE
    ? (await import(process.env.ONEPIC_UPGRADE_MODULE)).library
    : library
  const dir = await mkdtemp(join(tmpdir(), 'onepic-grants-'))
  const file = join(dir, 'catalog.db')
  const config = ['archive', 'phone', 'travel', 'inactive'].map((name, i) => ({
    path: join(dir, name),
    allowWrite: i === 1,
  }))
  for (const { path } of config) {
    await mkdir(path)
    await writeFile(join(path, basename(path) + '.jpg'), 'still')
  }
  let lib = await seed(config, file)
  t.after(async () => {
    lib?.close()
    await rm(dir, { recursive: true, force: true })
  })
  for (const [i, f] of lib.folders().folders.slice(0, 3).entries()) {
    await lib.mount(f.id, { mode: i === 1 ? 'rw' : 'ro', previous: null, confirmWrite: i === 1 })
  }
  const before = await lib.scan()
  assert.equal(before.length, 3)
  const id = lib.folders().folders[0].id
  const photo = before.find((p) => p.title === 'archive.jpg')
  lib.collections.update({
    action: 'set',
    media: photo.id,
    version: photo.version,
    album: 'favorites',
    selected: true,
  })
  const restart = async () => {
    lib.close()
    lib = await library(config, file)
    return lib.scan()
  }
  const op = (action, data = {}) => lib.organize({ action, ...data }, undefined, 'admin')
  assert.deepEqual(
    (await restart()).map((p) => p.id),
    before.map((p) => p.id),
  )
  const { roots } = await op('directories')
  assert.deepEqual(
    roots.map((f) => f.rows.map((r) => [r.kind, r.mode, r.count, r.notice])),
    [[['inbox', 'ro', 1, false]], [['inbox', 'rw', 1, false]], [['inbox', 'ro', 1, false]], []],
  )
  const [root] = roots
  assert.equal((await op('state')).count, 1)
  await assert.rejects(op('queue', { base: root.selection[0].token }), { status: 403 })
  await assert.rejects(op('queue', { ids: [photo.id] }), { status: 403 })
  const change = (access) =>
    op('saveFolders', {
      mount: id,
      revision: root.version,
      confirmWrite: access === 'rw',
      changes: [{ ...root.rows[0], role: 'album', access, name: '往日时光' }],
    })
  await assert.rejects(change('rw'), { status: 403 })
  await change('ro')
  const [album] = (await op('state')).albums
  assert.equal(album.name, '往日时光')
  assert.equal(album.mode, 'ro')
  assert.equal(lib.page({ collection: album.id }).total, 1)
  await mkdir(join(config[2].path, 'later'))
  await writeFile(join(config[2].path, 'later', 'extra.jpg'), 'unmapped')
  const after = await restart()
  assert.equal(after.length, 3)
  assert.equal(lib.page({ collection: 'favorites' }).total, 1)
  assert.equal(lib.page({ collection: album.id }).total, 1)
  assert.equal((await op('directories')).roots[2].rows.find((r) => r.path === 'later').kind, 'prompt')
  assert.equal((await op('state')).count, 1)
  assert.equal(await readFile(join(config[0].path, 'archive.jpg'), 'utf8'), 'still')
})

async function oldFolders(t, allowWrite = true) {
  const dir = await mkdtemp(join(tmpdir(), 'onepic-old-links-'))
  const path = join(dir, 'photos'),
    file = join(dir, 'library.db')
  const config = [{ path, allowWrite }]
  await mkdir(join(path, 'mixed', 'nested'), { recursive: true })
  for (const name of ['mixed/a.jpg', 'mixed/b.jpg', 'mixed/loose.jpg', 'mixed/nested/c.jpg', 'sibling.jpg']) {
    await writeFile(join(path, name), name)
  }
  let lib = await library(config, file)
  const mount = lib.folders().folders[0].id
  const original = await lib.mount(mount, {
    mode: allowWrite ? 'rw' : 'ro',
    previous: null,
    confirmWrite: allowWrite,
  })
  t.after(async () => {
    lib?.close()
    await rm(dir, { recursive: true, force: true })
  })
  const photo = (name) => original.find((p) => p.title === name + '.jpg')
  const A = 'a'.repeat(32),
    B = 'b'.repeat(32)
  const op = (action, body = {}, scope) => lib.organize({ action, ...body }, scope, 'admin')
  const restart = async () => {
    lib.close()
    lib = await library(config, file)
    return lib.scan()
  }
  await restart()
  const db = new DatabaseSync(file)
  t.after(() => db.close())
  db.exec(
    "DELETE FROM inbox; UPDATE directory_rules SET kind='legacy'; INSERT INTO collections VALUES('user:reader',NULL)",
  )
  for (const [id, name] of [
    [A, '公园'],
    [B, '秋天'],
  ])
    db.prepare('INSERT INTO collections VALUES(?,?)').run(id, name)
  const link = (album, name) =>
    db.prepare('INSERT INTO collection_items VALUES(?,?,?)').run(album, photo(name).id, mount)
  for (const name of ['a', 'c', 'sibling']) link(A, name)
  link(B, 'b')
  link('favorites', 'a')
  link('user:reader', 'b')
  db.exec(`INSERT INTO ocr_jobs SELECT id,bytes,modified,'test',2000,NULL FROM media;
    INSERT INTO ocr_hits SELECT id,0,0,'图中文字',1,X'FA' FROM media;
    INSERT INTO vision_jobs SELECT id,version,'test',X'01020304' FROM media`)
  const snapshot = () =>
    [
      'media',
      'ocr_jobs',
      'ocr_hits',
      'vision_jobs',
      "collection_items WHERE album IN ('favorites','user:reader')",
    ].map((table) => db.prepare('SELECT * FROM ' + table + ' ORDER BY 1,2').all())
  const before = snapshot()
  const checkPreserved = async () => {
    assert.deepEqual(snapshot(), before)
    for (const p of original) assert.equal(await readFile(join(path, p.relativeName), 'utf8'), p.relativeName)
  }
  const inventory = async () => (await op('directories')).roots[0]
  const review = async () => {
    const f = await inventory()
    const r = f.rows.find((r) => r.path === 'mixed')
    return {
      mount,
      path: r.path,
      token: r.token,
      revision: f.version,
      stamp: r.legacy?.stamp,
      confirm: 'detach',
    }
  }
  const remove = (album) =>
    lib.collections.update({
      action: 'delete',
      album,
      confirm: 'delete',
      revision: lib.collections.current(),
    })
  return {
    get lib() {
      return lib
    },
    db,
    mount,
    review,
    inventory,
    op,
    restart,
    remove,
    checkPreserved,
    photo,
    A,
    B,
  }
}
test('legacy folders protect only linked files. Detaching one layer preserves other folders, favorites, OCR and vectors', async (t) => {
  const x = await oldFolders(t)
  await x.restart()
  const dir = (await x.inventory()).rows.find((r) => r.path === 'mixed')
  assert.equal(dir.count, 3)
  assert.equal(dir.kind, 'inbox')
  assert.deepEqual(dir.legacy.albums, [
    { name: '公园', count: 1 },
    { name: '秋天', count: 1 },
  ])
  assert.deepEqual(
    (await x.op('pending')).items.map((p) => p.title),
    ['loose.jpg'],
  )
  const preview = await x.review()
  await assert.rejects(
    x.op('saveFolders', {
      mount: x.mount,
      revision: preview.revision,
      changes: [{ ...dir, role: 'album', name: '覆盖', access: 'ro' }],
    }),
    { status: 409 },
  )
  await assert.rejects(x.op('detachLegacy', preview, { user: 'reader' }), { status: 403 })
  await assert.rejects(x.op('detachLegacy', { ...preview, confirm: undefined }), { status: 400 })
  await assert.rejects(x.op('detachLegacy', { ...preview, token: 'bad' }), { status: 409 })
  assert.deepEqual(await x.op('detachLegacy', preview), { detached: 2, added: 2 })
  await assert.rejects(x.op('detachLegacy', preview), { status: 409 })
  assert.equal(x.lib.page({ collection: x.A }).total, 2)
  assert.equal(x.lib.page({ collection: x.B }).total, 0)
  assert.equal(x.lib.collections.list().albums.length, 2)
  assert.equal((await x.op('state')).count, 3)
  await x.checkPreserved()
  await x.restart()
  assert.equal((await x.op('state')).count, 3)
  assert.deepEqual(
    (await x.inventory()).rows.filter((r) => r.legacy).map((r) => r.path),
    ['', 'mixed/nested'],
  )
  await x.checkPreserved()
  const fresh = await x.inventory()
  await x.op('saveFolders', {
    mount: x.mount,
    revision: fresh.version,
    changes: [{ ...dir, role: 'album', name: '归档', access: 'ro' }],
  })
  const [album] = (await x.op('state')).albums
  assert.equal(x.lib.page({ collection: album.id }).total, 3)
  assert.equal(x.lib.page({ collection: x.A }).total, 2)
  assert.equal((await x.op('state')).count, 0)
  await x.checkPreserved()
})
test('deleting an old album releases only its files immediately, stale confirmations cannot unlink another album', async (t) => {
  const x = await oldFolders(t)
  await x.restart()
  const stale = await x.review()
  x.remove(x.A)
  assert.equal((await x.op('state')).count, 4)
  await assert.rejects(x.op('detachLegacy', stale), { status: 409 })
  assert.equal(x.lib.page({ collection: x.B }).total, 1)
  x.remove(x.B)
  assert.equal((await x.op('state')).count, 5)
  assert.ok((await x.inventory()).rows.every((row) => !row.legacy))
  await x.checkPreserved()
})
test('orphaned 0.23.1 flags disappear on restart, including read-only media without granting write access', async (t) => {
  const x = await oldFolders(t, false)
  x.db.exec('PRAGMA foreign_keys=ON')
  x.db.prepare('DELETE FROM collections WHERE id=?').run(x.A)
  await x.restart()
  const folders = (await x.inventory()).rows
  assert.equal(folders.length, 3)
  assert.ok(folders.every((r) => r.kind === 'inbox' && r.mode === 'ro'))
  assert.equal(folders.filter((r) => r.legacy).length, 1)
  await assert.rejects(x.op('detachLegacy', await x.review()), { status: 403 })
  x.remove(x.B)
  assert.equal((await x.op('state')).count, 0)
  await x.restart()
  assert.ok((await x.inventory()).rows.every((row) => !row.legacy && row.mode === 'ro'))
  await x.checkPreserved()
})

test('deleting all logical albums before upgrading unlocks writable legacy folders on the first scan', async (t) => {
  const x = await oldFolders(t)
  x.db.exec('PRAGMA foreign_keys=ON; DELETE FROM collections WHERE name IS NOT NULL')
  await x.restart()
  const folders = (await x.inventory()).rows
  assert.equal(folders.length, 3)
  assert.ok(folders.every((row) => row.kind === 'inbox' && row.mode === 'rw' && !row.legacy))
  assert.equal((await x.op('state')).count, 5)
  assert.equal(x.db.prepare("SELECT count(*) n FROM directory_rules WHERE kind='legacy'").get().n, 0)
  await x.restart()
  assert.equal((await x.op('state')).count, 5)
  await x.checkPreserved()
})

test('replacing a member with a different photo of the same folder invalidates a pending confirmation', async (t) => {
  const x = await oldFolders(t)
  await x.restart()
  const preview = await x.review()
  x.db
    .prepare('UPDATE collection_items SET media=? WHERE album=? AND media=?')
    .run(x.photo('loose').id, x.A, x.photo('a').id)
  const fresh = await x.review()
  assert.equal(fresh.revision, preview.revision)
  assert.notEqual(fresh.stamp, preview.stamp)
  await assert.rejects(x.op('detachLegacy', preview), { status: 409 })
  assert.equal(x.lib.page({ collection: x.A }).total, 3)
  await x.checkPreserved()
})
