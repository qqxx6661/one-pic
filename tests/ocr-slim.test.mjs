import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, copyFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { library } from '../server/library.mjs'

test('ocr_search stays synced and legacy oversized photo OCR previews are slimmed on upgrade', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'onepic-ocr-slim-'))
  const photos = join(root, 'photos')
  const dbPath = join(root, 'library.sqlite')
  let lib
  t.after(async () => {
    lib?.close()
    await rm(root, { recursive: true, force: true })
  })
  await mkdir(photos)
  await copyFile('public/demo/1.webp', join(photos, 'photo.webp'))
  await copyFile('public/demo/2.mp4', join(photos, 'clip.mp4'))

  const fakeEngine = {
    id: 'onepic.test-ocr',
    bundled: true,
    photos: true,
    stepMs: 2000,
    async *run() {},
  }

  lib = await library(photos, dbPath, fakeEngine)
  await lib.scan()
  assert.ok(lib.ocr.configure('install'))
  const items = lib.page({ limit: 10 }).items
  const photo = items.find((m) => !m.video)
  const video = items.find((m) => m.video)
  lib.close()

  // Simulate a pre-0.25.0 database with large JPEG BLOBs stored on both photo and video OCR hits.
  const raw = new DatabaseSync(dbPath)
  const bigPhotoBlob = Buffer.alloc(12000, 0xab)
  const bigVideoBlob = Buffer.alloc(8000, 0xcd)
  raw.exec('DELETE FROM ocr_search')
  for (const [m, text, blob] of [
    [photo, '老照片  文字\n检索', bigPhotoBlob],
    [video, '视频 字幕', bigVideoBlob],
  ]) {
    const row = raw.prepare('SELECT bytes,modified FROM media WHERE id=?').get(m.id)
    raw
      .prepare("INSERT INTO ocr_jobs VALUES(?,?,?,'onepic.test-ocr',2000,1000)")
      .run(m.id, row.bytes, row.modified)
    raw.prepare('INSERT INTO ocr_hits VALUES(?,0,0,?,0.9,?)').run(m.id, text, blob)
  }
  raw.close()

  // Reopen with 0.25.0: ocr_search backfills and photo BLOB (>256B) is slimmed to 0 bytes while video BLOB stays.
  lib = await library(photos, dbPath, fakeEngine)
  await lib.scan()

  const hitPhoto = await lib.ocr.search({ query: '老照片文字检索' })
  assert.equal(hitPhoto.hits.length, 1)
  assert.equal(hitPhoto.hits[0].mediaId, photo.id)
  const hitVideo = await lib.ocr.search({ query: '视频字幕' })
  assert.equal(hitVideo.hits.length, 1)
  assert.equal(hitVideo.hits[0].mediaId, video.id)

  const photoPreview = await lib.ocr.preview(photo.id, 0)
  const videoPreview = await lib.ocr.preview(video.id, 0)
  assert.equal(photoPreview.length, 0)
  assert.equal(videoPreview.length, bigVideoBlob.length)

  // plugin_usage reflects the reclaimed 12,000 bytes!
  const textBytes = Buffer.byteLength('老照片  文字\n检索') + Buffer.byteLength('视频 字幕')
  assert.equal(lib.pluginBytes().ocr, textBytes + bigVideoBlob.length)
})
