import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm, readFile, rename, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { library } from '../server/library.mjs'

async function setup(t, write = true) {
  const dir = await mkdtemp(join(tmpdir(), 'onepic-rules-'))
  const root = join(dir, '测试'),
    db = join(dir, 'state.db')
  await mkdir(root)
  const put = async (path, file) => {
    await mkdir(join(root, path), { recursive: true })
    if (file) await writeFile(join(root, path, file), file)
  }
  const open = () => library([{ path: root, allowWrite: write }], db)
  let lib = await open()
  const mount = lib.folders().folders[0].id
  const call = (action, body = {}, scope) => lib.organize({ action, ...body }, scope, 'admin')
  const get = async () => (await call('directories')).roots[0]
  const preview = () => call('previewFolders', { mount })
  const apply = async (plan, defaults = () => ({ role: 'inbox', access: 'rw' })) =>
    call('saveFolders', {
      mount,
      base: plan.base,
      revision: plan.root.version,
      confirmWrite: true,
      changes: plan.rows.map(({ path, token }) => ({ path, token, ...defaults(path) })),
    })
  const edit = async (path, change) => {
    const list = await get()
    return call('saveFolders', {
      mount,
      revision: list.version,
      confirmWrite: true,
      confirmRemove: true,
      changes: [{ path, token: list.rows.find((r) => r.path === path).token, ...change }],
    })
  }
  const restart = async () => {
    lib.close()
    lib = await open()
    return lib.scan()
  }
  t.after(async () => {
    lib.close()
    await rm(dir, { recursive: true, force: true })
  })
  return {
    root,
    put,
    get,
    preview,
    apply,
    mount,
    call,
    edit,
    restart,
    get lib() {
      return lib
    },
  }
}
const album = (name, access = 'rw') => ({ role: 'album', name, access })
test('directory import, source pagination, completion, undo, exclusion and reimport across restarts', async (t) => {
  const x = await setup(t)
  for (let i = 0; i < 14; i++) await x.put('手机/相机', i + '.jpg')
  await x.put('其他', 'a.jpg')
  await x.put('旅行')
  const plan = await x.preview()
  assert.equal(plan.rows.length, 4)
  assert.equal((await x.lib.scan()).length, 0)
  await x.apply(plan, (p) => (p === '旅行' ? album('家庭相册') : { role: 'inbox', access: 'rw' }))
  const state = await x.call('state')
  assert.equal(state.count, 15)
  const source = state.sources.find((r) => r.name === '相机').id
  assert.equal((await x.call('state', { source })).count, 14)
  assert.equal((await x.call('pending', { source })).items.length, 12)
  assert.equal(state.albums[0].name, '家庭相册')
  const move = async () => {
    const [p] = (await x.call('pending', { source })).items
    return x.call('move', { media: p.id, location: p.placement, album: state.albums[0].id })
  }
  for (let i = 0; i < 13; i++) assert.equal((await move()).completed, undefined)
  const last = await move()
  assert.equal(last.completed.source, source)
  assert.equal(last.completed.name, '相机')
  await x.call('undo', { token: last.undo })
  await assert.rejects(x.call('removeEmpty', last.completed))
  const done = await move()
  await x.call('removeEmpty', done.completed)
  await assert.rejects(x.call('undo', { token: done.undo }))
  assert.deepEqual(await readdir(join(x.root, '手机/相机')), [])
  await x.put('手机/相机', 'arrived.jpg')
  await x.put('手机/相机/子目录', 'a.jpg')
  await x.put('手机/新增', 'b.jpg')
  const after = await x.restart()
  assert.equal(after.length, 16)
  assert.equal((await x.call('state')).count, 2)
  assert.equal(x.lib.page({ collection: state.albums[0].id }).total, 14)
  assert.equal((await x.get()).rows.find((r) => r.path === '手机/新增').notice, true)
  await x.lib.scan()
  assert.equal((await x.call('state')).count, 2)
  await x.apply(await x.preview())
  assert.equal((await x.call('state')).count, 4)
})
test('readonly discovery needs an explicit album, ignored paths never leak into indexes', async (t) => {
  const x = await setup(t, false)
  await x.put('山', '1.jpg')
  const draft = await x.preview()
  await assert.rejects(x.apply(draft), { status: 403 })
  await x.apply(draft, () => album('雪山', 'ro'))
  await x.put('新', '2.jpg')
  await x.put('山/新', '3.jpg')
  assert.equal((await x.lib.scan()).length, 1)
  assert.equal((await x.get()).rows.filter((r) => r.kind === 'prompt').length, 2)
  await assert.rejects(x.edit('新', { role: 'inbox', access: 'rw' }), { status: 403 })
  await x.edit('山/新', { role: 'excluded' })
  await x.edit('新', album('雪山', 'ro'))
  assert.equal((await x.restart()).length, 2)
  assert.equal((await x.get()).rows.length, 2)
  assert.equal((await x.call('state')).albums.length, 2)
  assert.equal((await x.call('state')).count, 0)
  assert.equal(await readFile(join(x.root, '山/新', '3.jpg'), 'utf8'), '3.jpg')
})
test('concurrent disk arrival blocks removal and previous folder revisions cannot change assignments', async (t) => {
  const x = await setup(t)
  await x.put('A', 'a.jpg')
  await x.put('A/B')
  await x.apply(await x.preview(), (p) => (p === 'A/B' ? album('B') : { role: 'inbox', access: 'rw' }))
  const state = await x.call('state')
  const [p] = (await x.call('pending')).items
  const { completed } = await x.call('move', {
    album: state.albums[0].id,
    media: p.id,
    location: p.placement,
  })
  await x.put('A', 'new.jpg')
  await assert.rejects(x.call('removeEmpty', completed), { status: 409 })
  await x.lib.scan()
  assert.equal((await x.call('state')).count, 1)
  await x.edit('A', album('A'))
  await assert.rejects(x.call('removeEmpty', completed), { status: 409 })
  await x.edit('A', { role: 'excluded' })
  const after = await x.restart()
  assert.equal(after.length, 1)
  assert.equal(after[0].relativeName, join('A', 'B', 'a.jpg'))
})
test('invalid preview, stale tokens and reader commands cannot grant access', async (t) => {
  const x = await setup(t)
  await x.put('a', 'a.jpg')
  const plan = await x.preview()
  await rename(join(x.root, 'a'), join(x.root, 'elsewhere'))
  await x.put('a', 'b.jpg')
  await assert.rejects(x.apply(plan))
  assert.equal(x.lib.folders().folders[0].mode, null)
  for (const action of ['directories', 'previewFolders', 'saveFolders', 'removeEmpty', 'dismissFolder'])
    await assert.rejects(x.call(action, { mount: x.mount }, { user: 'reader' }), { status: 403 })
  await assert.rejects(x.call('previewFolders', { mount: x.mount, base: { relative: '..', token: x.mount } }))
})
test('changing the scan boundary cannot bypass a folder exclusion', async (t) => {
  const x = await setup(t)
  await x.put('A', 'keep.jpg')
  await x.put('B', 'excluded.jpg')
  await x.apply(await x.preview())
  await x.edit('B', { role: 'excluded' })
  const root = x.lib.folders().folders[0]
  const { entries } = await x.lib.browse(x.mount, {})
  await assert.rejects(
    x.lib.mount(x.mount, {
      previous: root.mode,
      mode: 'rw',
      revision: root.revision,
      selection: [entries.find((c) => c.relative === 'B')],
      confirmWrite: true,
      confirmRemove: true,
    }),
    { status: 409 },
  )
  assert.equal((await x.restart()).length, 1)
  assert.equal((await x.call('state')).count, 1)
})
test('an explicitly read-only album rejects writes even with a writable parent', async (t) => {
  const x = await setup(t)
  await x.put('A', 'a.jpg')
  await x.put('B', 'b.jpg')
  await x.apply(await x.preview(), (p) => (p === 'A' ? album('海边', 'ro') : { role: 'inbox', access: 'rw' }))
  const [a] = (await x.lib.scan()).filter((i) => i.title === 'a.jpg')
  assert.equal(a.writable, false)
  await assert.rejects(x.lib.modify(a.id, 'trash', { confirm: 'trash', version: a.version }), { status: 403 })
  const [b] = (await x.call('pending')).items
  await assert.rejects(
    x.call('move', { album: (await x.call('state')).albums[0].id, media: b.id, location: b.placement }),
    { status: 403 },
  )
  assert.equal(await readFile(join(x.root, 'A/a.jpg'), 'utf8'), 'a.jpg')
})
test('restoring a disabled grant keeps album identity and excluded paths without escalating access', async (t) => {
  const x = await setup(t)
  await x.put('A', 'a.jpg')
  await x.put('B', 'b.jpg')
  await x.apply(await x.preview(), (path) => album(path))
  const albumId = (await x.call('state')).albums.find((a) => a.name === 'A').id
  await x.edit('B', { role: 'excluded' })
  const root = x.lib.folders().folders[0]
  await x.lib.mount(x.mount, {
    mode: null,
    previous: root.mode,
    revision: root.revision,
    selection: [],
    confirmRemove: true,
  })
  assert.equal((await x.restart()).length, 0)
  const draft = await x.preview()
  assert.equal(draft.resume, true)
  await x.call('saveFolders', {
    mount: x.mount,
    base: draft.base,
    revision: draft.root.version,
    resume: true,
    changes: [],
  })
  const after = await x.restart()
  assert.equal(after.length, 1)
  assert.equal(after[0].writable, false)
  assert.equal(x.lib.page({ collection: albumId }).total, 1)
})
test('switching one level preserves original, favorites and nested album membership', async (t) => {
  const x = await setup(t)
  await x.put('旅行', 'a.jpg')
  await x.put('旅行/家庭', 'b.jpg')
  await x.apply(await x.preview(), (path) => album(path))
  const albums = (await x.call('state')).albums
  const parent = albums.find((a) => a.name === '旅行')
  const child = albums.find((a) => a.id !== parent.id)
  const photo = (await x.lib.scan()).find((a) => a.title === 'a.jpg')
  x.lib.collections.update({
    action: 'set',
    media: photo.id,
    version: photo.version,
    album: 'favorites',
    selected: true,
  })
  await x.edit('旅行', { role: 'inbox', access: 'rw' })
  assert.equal((await x.call('state')).count, 1)
  assert.equal(x.lib.page({ collection: child.id }).total, 1)
  await x.edit('旅行', album('远方', 'ro'))
  await x.restart()
  assert.equal((await x.call('state')).count, 0)
  assert.equal((await x.call('state')).albums.find((a) => a.id === parent.id).name, '远方')
  for (const collection of [parent.id, child.id, 'favorites'])
    assert.equal(x.lib.page({ collection }).total, 1)
  assert.equal(await readFile(join(x.root, '旅行/a.jpg'), 'utf8'), 'a.jpg')
})
test('the 1000 subdirectory preview limit does not grant a partial scan', async (t) => {
  const x = await setup(t)
  for (let i = 0; i <= 1000; i++) await x.put(String(i))
  await assert.rejects(x.preview(), { status: 413 })
  assert.equal((await x.get()).mode, null)
  assert.deepEqual((await x.get()).rows, [])
})
