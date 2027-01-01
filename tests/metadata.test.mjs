import { test } from 'node:test'
import assert from 'node:assert/strict'
import { copyFile, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { containsMedia, toggleMedia } from '../src/library.ts'
import { library } from '../server/library.mjs'
import { readMetadata } from '../server/metadata.mjs'

// Generated 4032x3024 blue/red test pattern, encoded with heif-enc. The TIFF
// block at the end contains a fictitious model, exposure and Apple pairing ID.
const heic = await readFile(new URL('./fixtures/phone.heic', import.meta.url))
const identifier = '12121212-3434-4567-89ab-cdef01234567'
function jpeg(date = '2024:02:29 00:15:45') {
  const tiff = Buffer.from(heic.subarray(heic.indexOf('MM\0*')))
  tiff.write(date, tiff.indexOf('2024:02:29'))
  const header = Buffer.from('ffd8ffe10000457869660000', 'hex')
  header.writeUInt16BE(8 + tiff.length, 4)
  return Buffer.concat([header, tiff, Buffer.from([255, 217])])
}
function movie(id = identifier) {
  const number = (n) => {
    const b = Buffer.alloc(4)
    b.writeUInt32BE(n)
    return b
  }
  function box(type, ...chunks) {
    const data = Buffer.concat(chunks)
    return Buffer.concat([number(8 + data.length), Buffer.from(type), data])
  }
  const keys = ['content.identifier', 'creationdate'].map((s) =>
    box('mdta', Buffer.from('com.apple.quicktime.' + s)),
  )
  const values = [id, '2023-12-31T23:55:08-0700'].map((s, i) =>
    box(number(i + 1), box('data', number(1), number(0), Buffer.from(s))),
  )
  return box('moov', box('meta', box('keys', number(0), number(2), ...keys), box('ilst', ...values)))
}
async function fixture(t) {
  const base = await mkdtemp(join(tmpdir(), 'onepic-apple-'))
  const dir = join(base, 'photos')
  await mkdir(dir)
  const db = join(base, 'catalog.sqlite')
  let lib
  const start = async (options = {}) => {
    lib?.close()
    lib = await library(options.roots ?? dir, db, undefined, 0, options.previews, options.live)
    return lib
  }
  t.after(async () => {
    lib?.close()
    await rm(base, { recursive: true, force: true })
  })
  return { dir, base, start }
}
test('camera calendar dates order the timeline and survive pagination, invalid EXIF falls back', async (t) => {
  const { dir, start } = await fixture(t)
  for (const [name, data] of [
    ['IMG.HEIF', heic],
    ['earlier.JPG', jpeg('2024:02:29 00:15:44')],
    ['broken.jpg', jpeg('2023:02:29 00:00:00')],
    ['video.mov', movie('other')],
  ]) {
    const path = join(dir, name)
    await writeFile(path, data)
    await utimes(path, 0, name === 'IMG.HEIF' ? 100 : 946728000)
  }
  const lib = await start()
  const rows = await lib.scan()
  assert.deepEqual(
    rows.map((r) => r.title),
    ['IMG.HEIF', 'earlier.JPG', 'video.mov', 'broken.jpg'],
  )
  assert.equal(rows[0].date, '2024-02-29')
  assert.deepEqual(rows[0].camera, {
    takenAt: '2024-02-29T00:15:45',
    offset: '+08:00',
    width: 4032,
    height: 3024,
    model: 'iPhone Test',
    iso: 125,
  })
  assert.equal(rows[2].camera.offset, '-07:00')
  assert.equal(rows[3].camera.takenAt, undefined)
  assert.match(rows[3].date, /^2000-/)
  assert.equal(JSON.stringify(rows).toLowerCase().includes(identifier), false)
  const page = lib.page({ limit: 1 })
  assert.deepEqual(lib.page({ cursor: page.nextCursor }).items, rows.slice(1))
})
test('incremental scans reuse metadata across restart and detect replacement with matching size and mtime', async (t) => {
  const { dir, start } = await fixture(t)
  const file = join(dir, 'test.jpg')
  await writeFile(file, jpeg())
  await utimes(file, 1, 1)
  let lib = await start()
  const before = await lib.scan()
  assert.equal(lib.scanStats().added, 1)
  lib = await start()
  assert.deepEqual(await lib.scan(), before)
  assert.equal(lib.scanStats().reused, 1)
  await writeFile(file, jpeg('2021:01:01 04:00:00'))
  await utimes(file, 1, 1)
  assert.equal((await lib.scan())[0].date, '2021-01-01')
  assert.equal(lib.scanStats().updated, 1)
  assert.equal(await lib.open(before[0].id, before[0].version), null)
})
test('only unambiguous Live Photos pair, both originals remain protected, and rescans unpair', async (t) => {
  const { dir, start } = await fixture(t)
  const photo = join(dir, 'A.HEIC'),
    video = join(dir, 'B.MOV')
  await writeFile(photo, heic)
  await writeFile(video, movie())
  const lib = await start({ roots: [{ path: dir, allowWrite: true }] })
  const id = lib.folders().folders[0].id
  const rows = await lib.mount(id, {
    previous: null,
    mode: process.platform === 'linux' ? 'rw' : 'ro',
    confirmWrite: true,
  })
  assert.equal(rows.length, 1)
  const [item] = rows
  assert.equal(item.live.title, 'B.MOV')
  assert.equal(item.writable, false)
  const clip = item.live.url.split('/').at(-1)
  assert.equal(item.live.id, clip)
  assert.equal(containsMedia([clip], item), true)
  assert.deepEqual(toggleMedia([clip, 'extra', item.id], item), ['extra'])
  assert.deepEqual(toggleMedia([], item), [item.id])
  assert.equal(lib.totalVideos(), 0)
  assert.deepEqual(lib.page({ query: 'b.mov' }).items, rows)
  assert.deepEqual(lib.page({ ids: [clip] }).items, rows)
  assert.deepEqual(lib.page({ kind: 'live' }).items, rows)
  assert.deepEqual(lib.page({ kind: 'photo' }).items, rows)
  assert.equal(lib.page({ kind: 'video' }).total, 0)
  const merged = lib.collections.update({
    action: 'merge',
    confirm: 'merge',
    favorites: [clip, item.id],
    albums: [],
  })
  assert.equal(merged.stats.added, 1)
  assert.equal(lib.page({ collection: 'favorites', kind: 'live' }).items[0].id, item.id)
  lib.collections.update({
    action: 'set',
    album: 'favorites',
    media: item.id,
    version: item.version,
    selected: false,
  })
  assert.equal(lib.page({ collection: 'favorites' }).total, 0)
  for (const key of [item.id, clip])
    await assert.rejects(lib.modify(key, 'trash', { confirm: 'trash', version: lib.describe(key).version }), {
      status: 409,
    })
  assert.deepEqual(await readFile(video), movie())
  assert.deepEqual(await readFile(photo), heic)
  await copyFile(video, join(dir, 'duplicate.mov'))
  assert.equal((await lib.scan()).length, 3)
  assert.equal(lib.scanStats().live, 0)
  await rm(video)
  assert.equal((await lib.scan())[0].live.title, 'duplicate.mov')
  assert.equal(lib.scanStats().reused, 2)
  await rm(photo)
  assert.equal((await lib.scan())[0].video, true)
  assert.equal(lib.scanStats().removed, 1)
})
test('same name alone, cross-mount identifiers and disabled pairing never hide files', async (t) => {
  const { dir, base, start } = await fixture(t)
  const other = join(base, 'other')
  await mkdir(other)
  await writeFile(join(dir, 'ABC.jpg'), jpeg())
  await writeFile(join(dir, 'ABC.mov'), movie(identifier.replace(/^1/, '9')))
  await writeFile(join(other, 'ABC.mov'), movie())
  let lib = await start({ roots: [dir, other].map((path) => ({ path, legacy: true })) })
  assert.equal((await lib.scan()).length, 3)
  await writeFile(join(dir, 'ABC.mov'), movie())
  lib = await start({ live: false })
  assert.equal((await lib.scan()).length, 2)
  lib = await start()
  assert.equal((await lib.scan())[0].live.title, 'ABC.mov')
  assert.equal(lib.scanStats().reused, 2)
})
test('HEIF display and paired playback share one worker and bypass only the thumbnail cache', async (t) => {
  const { dir, start } = await fixture(t)
  await writeFile(join(dir, 'test.HEIC'), heic)
  await writeFile(join(dir, 'short.mov'), movie())
  let running = 0,
    peak = 0
  const lib = await start({
    previews: {
      delayMs: 0,
      render: async (_, signal, kind) => {
        peak = Math.max(peak, ++running)
        await new Promise((resolve) => setTimeout(resolve, 10))
        running--
        return kind === 'motion'
          ? { mp4: Buffer.from('video') }
          : { jpeg: Buffer.from('image'), seconds: null }
      },
    },
  })
  const [photo] = await lib.scan()
  const clip = lib.describe(photo.live.url.split('/').at(-1))
  const get = (item, kind) => lib.previews.read(item.id, item.version, new AbortController().signal, kind)
  lib.previews.control('pause')
  assert.equal((await get(photo, 'thumb')).status, 204)
  const frames = await Promise.all([get(photo, 'display'), get(clip, 'motion')])
  assert.equal(peak, 1)
  assert.ok(frames.every((f) => f.cache === 'transient'))
  assert.equal(lib.previews.status().count, 0)
  assert.equal((await get(clip, 'display')).status, 404)
  assert.equal((await get(photo, 'motion')).status, 404)
  await rm(join(dir, 'test.HEIC'))
  await lib.scan()
  assert.equal((await get(clip, 'motion')).status, 404)
})
test('invalid, oversized or fragmented metadata cannot cause unbounded reads', async () => {
  let calls = 0,
    bytes = 0
  const result = await readMetadata(
    {
      async read(b, _, length) {
        calls++
        bytes += length
        b.writeUInt32BE(8)
        b.write('free', 4)
        return { bytesRead: length }
      },
    },
    2 ** 40,
    'video/quicktime',
  )
  assert.deepEqual(result, {})
  assert.ok(calls <= 256 && bytes <= 1048576)
})

test(
  'a directory album moves and undoes both original Live Photo files as a unit',
  { skip: process.platform !== 'linux' },
  async (t) => {
    const { dir, start } = await fixture(t)
    await writeFile(join(dir, 'A.HEIC'), heic)
    await writeFile(join(dir, 'B.MOV'), movie())
    const lib = await start({ roots: [{ path: dir, allowWrite: true }] })
    const [p] = await lib.mount(lib.folders().folders[0].id, {
      previous: null,
      mode: 'rw',
      confirmWrite: true,
    })
    const op = (action, data = {}) => lib.organize({ action, ...data }, undefined, 'owner')
    const {
      folders: [{ id: base }],
    } = await op('state')
    const { id: album } = await op('album', { name: '家庭', base })
    const { undo } = await op('move', { album, media: p.id, location: p.placement })
    const [inAlbum] = await lib.scan()
    assert.deepEqual(inAlbum.collections, [album])
    assert.equal(inAlbum.live.id, p.live.id)
    assert.deepEqual(await readFile(join(dir, '家庭', 'B.MOV')), movie())
    assert.deepEqual(await readFile(join(dir, '家庭', 'A.HEIC')), heic)
    await assert.rejects(readFile(join(dir, 'A.HEIC')), { code: 'ENOENT' })
    await op('undo', { token: undo })
    assert.equal((await lib.scan())[0].live.id, p.live.id)
    assert.deepEqual(await readFile(join(dir, 'A.HEIC')), heic)
    assert.deepEqual(await readFile(join(dir, 'B.MOV')), movie())
  },
)

test('a matching -old sibling stays separate while only the unambiguous primary pairs', async (t) => {
  const { dir, start } = await fixture(t)
  const path = (s) => join(dir, s)
  await writeFile(path('A.HEIC'), heic)
  await writeFile(path('A.mov'), movie())
  await writeFile(path('A-old.jpeg'), jpeg())
  const lib = await start()
  const rows = await lib.scan()
  assert.equal(rows.length, 2)
  assert.equal(rows.find((r) => r.title === 'A.HEIC').live.title, 'A.mov')
  assert.equal(rows.find((r) => r.title === 'A-old.jpeg').live, undefined)
  assert.equal(lib.scanStats().live, 1)
  assert.equal(lib.totalVideos(), 0)
  assert.deepEqual(await lib.scan(), rows)
  assert.equal(lib.scanStats().reused, 3)
  await writeFile(path('A.jpg'), jpeg())
  assert.equal((await lib.scan()).length, 4)
  await rm(path('A.HEIC'))
  assert.equal((await lib.scan()).find((r) => r.title === 'A.jpg').live.title, 'A.mov')
  await rm(path('A-old.jpeg'))
  await writeFile(path('B.jpeg'), jpeg())
  assert.equal((await lib.scan()).length, 3)
  await rm(path('B.jpeg'))
  await mkdir(path('other'))
  await writeFile(path('other/A-old.jpeg'), jpeg())
  assert.equal((await lib.scan()).length, 3)
  await rm(path('other/A-old.jpeg'))
  await writeFile(path('A-old.jpeg'), jpeg())
  const disabled = await start({ live: false })
  assert.equal((await disabled.scan()).length, 3)
  assert.deepEqual(await readFile(path('A-old.jpeg')), jpeg())
})
