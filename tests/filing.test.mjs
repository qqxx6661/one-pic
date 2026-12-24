import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { library } from '../server/library.mjs'

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'onepic-organize-'))
  const root = join(dir, 'share'),
    db = join(dir, 'library.db')
  await mkdir(root)
  await writeFile(join(root, 'one.jpg'), 'original')
  const restart = () => library([{ path: root, allowWrite: true }], db)
  let lib = await restart()
  const [photo] = await lib.mount(lib.folders().folders[0].id, {
    mode: 'rw',
    previous: null,
    confirmWrite: true,
  })
  const op = (action, data = {}, scope) => lib.organize({ action, ...data }, scope, scope?.user || 'admin')
  const {
    folders: [{ id: base }],
  } = await op('state')
  t.after(async () => {
    lib.close()
    await rm(dir, { recursive: true, force: true })
  })
  return {
    db,
    root,
    photo,
    base,
    op,
    get lib() {
      return lib
    },
    restart: async () => {
      lib.close()
      lib = await restart()
      return lib.scan()
    },
  }
}
const move = (p, album) => ({ media: p.id, location: p.placement, album })
test('move replaces membership, preserves favorite, stable identity across restart and undo, rejects stale and readonly endpoints', async (t) => {
  const x = await fixture(t),
    { op, base, photo, root } = x
  x.lib.collections.update({
    action: 'set',
    media: photo.id,
    version: photo.version,
    album: 'favorites',
    selected: true,
  })
  const a = (await op('album', { base, name: '旅行' })).id
  const b = (await op('album', { base, name: '家庭' })).id
  await op('queue', { ids: [photo.id] })
  assert.equal((await op('state')).count, 1)
  await op('move', move(photo, a))
  assert.equal((await op('state')).count, 0)
  await assert.rejects(op('move', move(photo, b)), { status: 409 })
  const [p] = await x.lib.scan()
  assert.equal(p.version, photo.version)
  assert.equal(p.id, photo.id)
  for (const id of [a, b]) {
    await op('mode', { id, previous: 'rw', mode: 'ro' })
    await assert.rejects(op('move', move(p, b)), { status: 403 })
    await op('mode', { id, previous: 'ro', mode: 'rw', confirmWrite: true })
  }
  const { undo } = await op('move', move(p, b))
  await writeFile(join(root, 'one.jpg'), 'replacement')
  const all = await x.restart()
  const original = all.find((f) => f.id === p.id)
  assert.equal(all.length, 2)
  assert.equal(original.relativeName, '家庭/one.jpg')
  assert.deepEqual(original.collections.sort(), [b, 'favorites'].sort())
  assert.equal(all.find((f) => f.id !== p.id).collections, undefined)
  await op('undo', { token: undo })
  assert.equal(await readFile(join(root, '旅行/one.jpg'), 'utf8'), 'original')
  assert.equal(x.lib.page({ collection: a }).total, 1)
  assert.equal(x.lib.page({ collection: b }).total, 0)
  await assert.rejects(op('undo', { token: undo }))
})
test('cannot overwrite, escape, or bypass the parent read-only mode', async (t) => {
  const { root, base, op, photo } = await fixture(t)
  for (const name of ['..', 'a/b', 'a\\b', 'x:', 'NUL', 'x.', '.onepic'])
    await assert.rejects(op('album', { base, name }), { status: 400 })
  const space = (await op('space', { name: '我的图库', base })).id
  const album = (await op('album', { name: 'a', base: space })).id
  await writeFile(join(root, '我的图库/a/one.jpg'), 'keep')
  await assert.rejects(op('move', move(photo, album)), { status: 409 })
  await op('mode', { id: space, previous: 'rw', mode: 'ro' })
  await assert.rejects(op('album', { name: 'b', base: space }), { status: 403 })
  await assert.rejects(op('move', move(photo, album)), { status: 403 })
  assert.equal(await readFile(join(root, '我的图库/a/one.jpg'), 'utf8'), 'keep')
  assert.equal(await readFile(join(root, 'one.jpg'), 'utf8'), 'original')
})
test('legacy conflicts preserve previous labels without moving any originals on upgrade', async (t) => {
  const x = await fixture(t)
  const db = new DatabaseSync(x.db)
  for (const name of ['a', 'b']) {
    db.prepare('INSERT INTO collections VALUES(?,?)').run(name.repeat(32), name)
    db.prepare('INSERT INTO collection_items SELECT ?,id,mount FROM media').run(name.repeat(32))
  }
  db.close()
  const [p] = await x.restart()
  assert.deepEqual(p.previousAlbums.sort(), ['a', 'b'])
  assert.equal(p.collections, undefined)
  assert.equal((await x.op('pending')).items[0].id, p.id)
  assert.deepEqual(await readdir(x.root), ['one.jpg'])
})
test('chunk uploads are scoped, resumable, deduplicated and only completed files join the inbox', async (t) => {
  const x = await fixture(t)
  const { id: space } = await x.op('space', { base: x.base, name: 'managed' })
  const { id: album } = await x.op('album', { base: space, name: 'trip' })
  const upload = (d) => x.lib.upload(d, undefined, 'admin')
  const chunk = Buffer.from('89504e470d0a1a0a00000000', 'hex')
  const begin = { action: 'start', name: 'example.png', space, bytes: chunk.length, client: 'one' }
  const { id } = await upload(begin)
  await upload({ action: 'chunk', id, offset: 0, chunk: chunk.subarray(0, 6) })
  assert.equal((await x.restart()).length, 1)
  assert.equal((await upload(begin)).offset, 6)
  await assert.rejects(upload({ action: 'chunk', id, offset: 0, chunk }), { status: 409 })
  await assert.rejects(x.lib.upload({ action: 'cancel', id }, undefined, 'wrong'), { status: 404 })
  await upload({ action: 'chunk', id, offset: 6, chunk: chunk.subarray(6) })
  await upload({ action: 'finish', id })
  await upload({ action: 'sync' })
  const { items } = await x.op('pending')
  assert.deepEqual(items.map((p) => p.title).sort(), [begin.name, 'one.jpg'])
  const p = items.find((p) => p.title === begin.name)
  await x.op('move', move(p, album))
  const send = async (name, bytes) => {
    const { id } = await upload({ ...begin, name, album })
    await upload({ action: 'chunk', id, offset: 0, chunk: bytes })
    return upload({ action: 'finish', id })
  }
  assert.ok((await send('again.png', chunk)).duplicate)
  await assert.rejects(send('fake.png', Buffer.alloc(chunk.length)), { status: 400 })
  chunk[10] = 1
  await send('another.png', chunk)
  await upload({ action: 'sync' })
  assert.deepEqual(
    (await x.op('pending')).items.map((p) => p.id),
    [x.photo.id],
  )
  assert.equal(x.lib.page({ collection: album }).total, 2)
})

test('an interrupted move before the index commit rolls both paths back on restart', async (t) => {
  const x = await fixture(t)
  const { id: album } = await x.op('album', { base: x.base, name: 'archive' })
  const { undo } = await x.op('move', move(x.photo, album))
  const db = new DatabaseSync(x.db)
  db.prepare('UPDATE moves SET done=0 WHERE token=?').run(undo)
  db.prepare('DELETE FROM collection_items WHERE album=?').run(album)
  db.close()
  const [photo] = await x.restart()
  assert.equal(photo.id, x.photo.id)
  assert.equal(photo.version, x.photo.version)
  assert.equal(photo.relativeName, 'one.jpg')
  assert.deepEqual(await readdir(join(x.root, 'archive')), [])
})
test('binding a read-only folder indexes direct files and blocks a write until explicitly enabled', async (t) => {
  const x = await fixture(t)
  await mkdir(join(x.root, 'old', 'child'), { recursive: true })
  await writeFile(join(x.root, 'old', 'old.jpg'), 'disk')
  await writeFile(join(x.root, 'old', 'child', 'nested.jpg'), 'nested')
  await x.lib.scan()
  const {
    entries: [folder],
  } = await x.lib.browse(x.lib.folders().folders[0].id, {})
  const { id: album } = await x.op('bind', { name: 'old', base: x.base, token: folder.token })
  assert.equal(x.lib.page({ collection: album }).total, 1)
  await assert.rejects(x.op('move', move(x.photo, album)), { status: 403 })
  await x.op('mode', { id: album, previous: 'ro', mode: 'rw', confirmWrite: true })
  await x.op('move', move(x.photo, album))
  await x.restart()
  assert.equal(x.lib.page({ collection: album }).total, 2)
})

test('filing ten originals into three albums leaves the empty source usable after restart', async (t) => {
  const x = await fixture(t)
  const source = join(x.root, '临时导入')
  await mkdir(source)
  for (let i = 0; i < 10; i++) await writeFile(join(source, i + '.jpg'), 'original ' + i)
  const albums = []
  for (const name of ['旅行', '家庭', '美食']) albums.push((await x.op('album', { base: x.base, name })).id)
  const photos = (await x.lib.scan()).filter((p) => p.relativeName.startsWith('临时导入/'))
  assert.equal(photos.length, 10)
  await x.op('queue', { ids: photos.map((p) => p.id) })
  for (const [i, p] of photos.entries()) {
    await x.op('move', move(p, albums[i % albums.length]))
    assert.equal((await x.op('state')).count, 9 - i)
  }
  const after = await x.restart()
  assert.deepEqual(await readdir(source), [])
  assert.equal(after.length, 11)
  assert.deepEqual(
    albums.map((collection) => x.lib.page({ collection }).total),
    [4, 3, 3],
  )
  for (const [i, p] of photos.entries()) {
    const filed = after.find((m) => m.id === p.id)
    assert.deepEqual(filed.collections, [albums[i % albums.length]])
    const name = p.relativeName.split('/').at(-1)
    assert.equal(await readFile(join(x.root, filed.relativeName), 'utf8'), 'original ' + name.split('.')[0])
  }
  await writeFile(join(source, '新照片.jpg'), 'new')
  assert.ok((await x.lib.scan()).some((m) => m.relativeName === '临时导入/新照片.jpg'))
})
