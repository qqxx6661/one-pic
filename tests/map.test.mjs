import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, open, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { DatabaseSync } from 'node:sqlite'
import { readMetadata, parseIso6709 } from '../server/metadata.mjs'
import { createApp } from '../server/main.mjs'

function makeGpsJpeg(lat, lon) {
  const latRef = lat < 0 ? 'S' : 'N'
  const lonRef = lon < 0 ? 'W' : 'E'
  const toDms = (v) => {
    const abs = Math.abs(v)
    const d = Math.floor(abs)
    const mFloat = (abs - d) * 60
    const m = Math.floor(mFloat)
    const s = Math.round((mFloat - m) * 60 * 100)
    return [
      [d, 1],
      [m, 1],
      [s, 100],
    ]
  }
  const latDms = toDms(lat)
  const lonDms = toDms(lon)
  // Build minimal little-endian TIFF with IFD0 (1 entry: 0x8825 -> GPS IFD) + GPS IFD (4 entries)
  const tiff = Buffer.alloc(160)
  tiff.write('II', 0, 'ascii')
  tiff.writeUInt16LE(42, 2)
  tiff.writeUInt32LE(8, 4) // IFD0 offset
  // IFD0 at 8: 1 entry (12 bytes) + next=0 (4 bytes) -> ends at 26
  tiff.writeUInt16LE(1, 8)
  tiff.writeUInt16LE(0x8825, 10)
  tiff.writeUInt16LE(4, 12) // LONG
  tiff.writeUInt32LE(1, 14)
  tiff.writeUInt32LE(32, 18) // GPS IFD offset
  tiff.writeUInt32LE(0, 22)

  // GPS IFD at 32: 4 entries -> 2 + 48 + 4 = 54 bytes -> ends at 86; rationals at 96 & 120
  tiff.writeUInt16LE(4, 32)
  let p = 34
  // 0x0001 GPSLatitudeRef (ASCII, 2 bytes inline)
  tiff.writeUInt16LE(0x0001, p)
  tiff.writeUInt16LE(2, p + 2)
  tiff.writeUInt32LE(2, p + 4)
  tiff.write(latRef + '\0', p + 8, 'ascii')
  p += 12
  // 0x0002 GPSLatitude (3 RATIONALs at offset 96)
  tiff.writeUInt16LE(0x0002, p)
  tiff.writeUInt16LE(5, p + 2)
  tiff.writeUInt32LE(3, p + 4)
  tiff.writeUInt32LE(96, p + 8)
  p += 12
  // 0x0003 GPSLongitudeRef (ASCII, 2 bytes inline)
  tiff.writeUInt16LE(0x0003, p)
  tiff.writeUInt16LE(2, p + 2)
  tiff.writeUInt32LE(2, p + 4)
  tiff.write(lonRef + '\0', p + 8, 'ascii')
  p += 12
  // 0x0004 GPSLongitude (3 RATIONALs at offset 120)
  tiff.writeUInt16LE(0x0004, p)
  tiff.writeUInt16LE(5, p + 2)
  tiff.writeUInt32LE(3, p + 4)
  tiff.writeUInt32LE(120, p + 8)
  p += 12
  tiff.writeUInt32LE(0, p)

  latDms.forEach(([num, den], i) => {
    tiff.writeUInt32LE(num, 96 + i * 8)
    tiff.writeUInt32LE(den, 96 + i * 8 + 4)
  })
  lonDms.forEach(([num, den], i) => {
    tiff.writeUInt32LE(num, 120 + i * 8)
    tiff.writeUInt32LE(den, 120 + i * 8 + 4)
  })

  const app1 = Buffer.alloc(10 + tiff.length)
  app1[0] = 0xff
  app1[1] = 0xe1
  app1.writeUInt16BE(8 + tiff.length, 2)
  app1.write('Exif\0\0', 4, 'ascii')
  tiff.copy(app1, 10)
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app1, Buffer.from([0xff, 0xd9])])
}

function makeIsoVideo(iso6709, style = 'quicktime') {
  const u32 = (n) => {
    const b = Buffer.alloc(4)
    b.writeUInt32BE(n)
    return b
  }
  const box = (type, ...chunks) => {
    const data = Buffer.concat(chunks)
    return Buffer.concat([u32(8 + data.length), Buffer.from(type, 'latin1'), data])
  }
  if (style === 'udta') {
    const payload = Buffer.from(iso6709, 'utf8')
    const hdr = Buffer.alloc(4)
    hdr.writeUInt16BE(payload.length, 0)
    hdr.writeUInt16BE(0x15c7, 2)
    return box('moov', box('udta', box('\xa9xyz', hdr, payload)))
  }
  const key = box('mdta', Buffer.from('com.apple.quicktime.location.ISO6709'))
  const val = box(u32(1).toString('latin1'), box('data', u32(1), u32(0), Buffer.from(iso6709)))
  return box('moov', box('meta', box('keys', u32(0), u32(1), key), box('ilst', val)))
}

test('readMetadata extracts GPS coordinates from EXIF JPEG and QuickTime/MP4 ISO6709 videos and skips (0,0)', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'onepic-gps-'))
  t.after(() => rm(dir, { recursive: true, force: true }))

  assert.deepEqual(parseIso6709('+31.2304+121.4737+012.3/'), { lat: 31.2304, lon: 121.4737 })
  assert.deepEqual(parseIso6709('+0.0+0.0/'), {})
  assert.deepEqual(parseIso6709('+95.0+120.0/'), {})

  const cases = [
    ['shanghai.jpg', 'image/jpeg', makeGpsJpeg(31.2304, 121.4737), 31.2304, 121.4737],
    ['sydney.jpg', 'image/jpeg', makeGpsJpeg(-33.8688, 151.2093), -33.8688, 151.2093],
    ['null-island.jpg', 'image/jpeg', makeGpsJpeg(0, 0), undefined, undefined],
    ['apple.mov', 'video/quicktime', makeIsoVideo('+35.3081+139.5002+015.0/', 'quicktime'), 35.3081, 139.5002],
    ['dji.mp4', 'video/mp4', makeIsoVideo('+24.4798+118.0894/', 'udta'), 24.4798, 118.0894],
  ]
  for (const [name, type, buf, expLat, expLon] of cases) {
    const p = join(dir, name)
    await writeFile(p, buf)
    const h = await open(p, 'r')
    try {
      const meta = await readMetadata(h, buf.length, type)
      if (expLat === undefined) {
        assert.equal(meta.lat, undefined)
        assert.equal(meta.lon, undefined)
      } else {
        assert.ok(Math.abs(meta.lat - expLat) < 0.001, `${name} lat=${meta.lat} expected=${expLat}`)
        assert.ok(Math.abs(meta.lon - expLon) < 0.001, `${name} lon=${meta.lon} expected=${expLon}`)
      }
    } finally {
      await h.close()
    }
  }
})

test('map API enforces reader scope isolation and incremental GPS backfill preserves media identity', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'onepic-map-api-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const photos = join(dir, 'photos')
  await mkdir(join(photos, 'shanghai'), { recursive: true })
  await mkdir(join(photos, 'sydney'), { recursive: true })
  await writeFile(join(photos, 'shanghai', 'sh.jpg'), makeGpsJpeg(31.2304, 121.4737))
  await writeFile(join(photos, 'sydney', 'sy.jpg'), makeGpsJpeg(-33.8688, 151.2093))
  const dbPath = join(dir, 'lib.sqlite')
  const password = 'test-synthetic-only'
  const app = await createApp({ directory: photos, database: dbPath, password })
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve))
  t.after(() => app.close())
  const url = 'http://127.0.0.1:' + app.address().port
  const post = (path, cookie = '', body) =>
    fetch(url + path, {
      method: 'POST',
      headers: {
        ...(cookie ? { cookie } : {}),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })

  const adminCookie = (
    await post('/api/setup', '', { username: 'owner', code: password, password: 'AdminPassword123!' })
  ).headers
    .get('set-cookie')
    .split(';')[0]

  // Trigger initial scan & verify both GPS points appear
  const initPts = await (await post('/api/v1/map/points', adminCookie)).json()
  assert.equal(initPts.total, 2)
  assert.equal(initPts.pending, 0)

  // Snapshot original media IDs & versions, then simulate pre-v0.29.0 rows with gps_checked=0
  const db = new DatabaseSync(dbPath)
  const before = db.prepare('SELECT id, version FROM media ORDER BY id').all()
  db.exec('UPDATE media SET lat=NULL, lon=NULL, gps_checked=0')
  db.close()

  const preBackfill = await (await post('/api/v1/map/points', adminCookie)).json()
  assert.equal(preBackfill.total, 0)
  assert.equal(preBackfill.pending, 2)

  // Run incremental backfill and verify both points return with unchanged IDs & versions
  assert.equal((await post('/api/v1/map/backfill', adminCookie)).status, 200)
  let postBackfill
  for (let i = 0; i < 60; i++) {
    postBackfill = await (await post('/api/v1/map/points', adminCookie)).json()
    if (!postBackfill.backfill.running && postBackfill.pending === 0) break
    await sleep(30)
  }
  assert.equal(postBackfill.total, 2)
  assert.equal(postBackfill.pending, 0)
  const db2 = new DatabaseSync(dbPath, { readOnly: true })
  const after = db2.prepare('SELECT id, version FROM media ORDER BY id').all()
  db2.close()
  assert.deepEqual(after, before)

  // Create a reader granted ONLY the shanghai folder; verify Sydney is never leaked on the map
  const folders = await (await fetch(url + '/api/v1/folders', { headers: { cookie: adminCookie } })).json()
  const rootId = folders.folders[0].id
  const browse = await (
    await post('/api/v1/folders/' + rootId + '/browse', adminCookie, { relative: 'shanghai' })
  ).json()
  const initialPass = 'TempViewerPass123!'
  assert.equal(
    (
      await post('/api/users', adminCookie, {
        action: 'create',
        username: 'viewer',
        password: initialPass,
        grants: [{ mount: rootId, ...browse.current }],
      })
    ).status,
    200,
  )
  const tmpCookie = (
    await post('/api/login', '', { username: 'viewer', password: initialPass })
  ).headers
    .get('set-cookie')
    .split(';')[0]
  const readerCookie = (
    await post('/api/password', tmpCookie, {
      current: initialPass,
      password: 'ReaderPassword123!',
    })
  ).headers
    .get('set-cookie')
    .split(';')[0]

  const readerPts = await (await post('/api/v1/map/points', readerCookie)).json()
  assert.equal(readerPts.total, 1)
  assert.equal(readerPts.points[0].title, 'sh.jpg')
  assert.equal((await post('/api/v1/map/backfill', readerCookie)).status, 403)
})
