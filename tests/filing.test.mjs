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

test('uploads can land in device/folder subfolders with space-wide deduplication and reject traversal', async (t) => {
  const x = await fixture(t)
  const { id: space } = await x.op('space', { base: x.base, name: '00-待整理' })
  const upload = (d) => x.lib.upload(d, undefined, 'admin')
  const pngA = Buffer.from('89504e470d0a1a0a00000001', 'hex')
  const pngB = Buffer.from('89504e470d0a1a0a00000002', 'hex')
  for (const bad of ['..', 'a/b', 'a\\b', '.hidden']) {
    await assert.rejects(
      upload({ action: 'start', name: 'x.png', space, subfolder: bad, bytes: pngA.length, client: 'bad' }),
      { status: 400 },
    )
  }
  const send = async (name, bytes, subfolder) => {
    const { id } = await upload({ action: 'start', name, space, subfolder, bytes: bytes.length, client: name })
    await upload({ action: 'chunk', id, offset: 0, chunk: bytes })
    return upload({ action: 'finish', id })
  }
  const first = await send('shot1.png', pngA, 'iPhone-7a3f')
  assert.equal(first.duplicate, undefined)
  // Same content uploaded from another device subfolder in the same space deduplicates cleanly.
  const dup = await send('shot1-copy.png', pngA, 'Mac-9c12')
  assert.ok(dup.duplicate)
  const second = await send('shot2.png', pngB, '202612-青岛周末')
  assert.equal(second.duplicate, undefined)
  await upload({ action: 'sync' })
  const all = await x.lib.scan()
  assert.ok(all.some((m) => m.relativeName === '00-待整理/iPhone-7a3f/shot1.png'))
  assert.ok(all.some((m) => m.relativeName === '00-待整理/202612-青岛周末/shot2.png'))
  assert.equal(all.filter((m) => m.relativeName.startsWith('00-待整理/')).length, 2)
})

test('batchMove files multiple pending items atomically and promote lifts a subfolder into a locked peer album', async (t) => {
  const x = await fixture(t)
  const { id: space } = await x.op('space', { base: x.base, name: '00-待整理' })
  const { id: target } = await x.op('album', { base: x.base, name: '202612-日常' })
  const upload = (d) => x.lib.upload(d, undefined, 'admin')
  const send = async (name, tag, subfolder) => {
    const bytes = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from(tag)])
    const { id } = await upload({ action: 'start', name, space, subfolder, bytes: bytes.length, client: name })
    await upload({ action: 'chunk', id, offset: 0, chunk: bytes })
    return upload({ action: 'finish', id })
  }
  await send('a.png', 'aaaa', 'iPhone-1111')
  await send('b.png', 'bbbb', 'iPhone-1111')
  await send('c.png', 'cccc', '202612-青岛周末')
  await send('d.png', 'dddd', '202612-青岛周末')
  await upload({ action: 'sync' })
  const pending = (await x.op('pending', { limit: 200 })).items
  const iphoneItems = pending.filter((p) => p.relativeName.startsWith('00-待整理/iPhone-1111/'))
  assert.equal(iphoneItems.length, 2)
  const res = await x.op('batchMove', {
    album: target,
    items: iphoneItems.map((p) => ({ media: p.id, location: p.placement })),
  })
  assert.equal(res.moved.length, 2)
  assert.equal(res.skipped.length, 0)
  assert.equal(x.lib.page({ collection: target }).total, 2)
  // Undo the second moved item
  await x.op('undo', { token: res.tokens[1] })
  assert.equal(x.lib.page({ collection: target }).total, 1)

  // Favorite one photo inside 202612-青岛周末 before promoting the folder to a peer locked album
  const qingdaoItems = pending.filter((p) => p.relativeName.startsWith('00-待整理/202612-青岛周末/'))
  assert.equal(qingdaoItems.length, 2)
  x.lib.collections.update({
    action: 'set',
    media: qingdaoItems[0].id,
    version: qingdaoItems[0].version,
    album: 'favorites',
    selected: true,
  })
  const stateBefore = await x.op('state')
  const qingdaoSrc = stateBefore.sources.find((s) => s.name === '202612-青岛周末')
  assert.ok(qingdaoSrc?.canPromote)
  const promoted = await x.op('promote', {
    source: qingdaoSrc.id,
    name: '202612-青岛周末',
    lock: true,
  })
  assert.equal(promoted.relative, '202612-青岛周末')
  assert.equal(promoted.mode, 'ro')
  const after = await x.restart()
  assert.equal(x.lib.page({ collection: promoted.id }).total, 2)
  const fav = after.find((m) => m.id === qingdaoItems[0].id)
  assert.ok(fav)
  assert.equal(fav.relativeName, '202612-青岛周末/' + qingdaoItems[0].title)
  assert.deepEqual(fav.collections.sort(), [promoted.id, 'favorites'].sort())
  // Locked peer album rejects moving more items into it until explicitly unlocked
  await assert.rejects(x.op('move', move(x.photo, promoted.id)), { status: 403 })
})

test('ensureInbox auto-creates _待整理, reuses it idempotently, and scans both uploads and direct SMB drops into inbox', async (t) => {
  const x = await fixture(t)
  const first = await x.op('ensureInbox')
  assert.equal(first.name, '_待整理')
  assert.equal(first.created, true)
  const second = await x.op('ensureInbox')
  assert.equal(second.id, first.id)
  assert.equal(second.created, false)

  // Upload a photo directly into the auto-provisioned _待整理 space
  const upload = (d) => x.lib.upload(d, undefined, 'admin')
  const png = Buffer.from('89504e470d0a1a0a00000099', 'hex')
  const { id } = await upload({
    action: 'start',
    name: 'from-web.png',
    space: first.id,
    subfolder: 'Mac-a1b2',
    bytes: png.length,
    client: 'web1',
  })
  await upload({ action: 'chunk', id, offset: 0, chunk: png })
  await upload({ action: 'finish', id })
  await upload({ action: 'sync' })

  // Also simulate dropping a file directly into _待整理/手机拷贝 over SMB and rescanning
  await mkdir(join(x.root, '_待整理', '手机拷贝'), { recursive: true })
  await writeFile(join(x.root, '_待整理', '手机拷贝', 'smb-drop.jpg'), 'smb-original')
  await x.lib.scan()

  const pending = (await x.op('pending', { limit: 200 })).items
  assert.ok(pending.some((p) => p.relativeName === '_待整理/Mac-a1b2/from-web.png'))
  assert.ok(pending.some((p) => p.relativeName === '_待整理/手机拷贝/smb-drop.jpg'))
})
