import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as wait } from 'node:timers/promises'
import { library } from '../server/library.mjs'
import { pace, failureCode } from '../server/diagnostics.mjs'

test('pace samples successful work over elapsed time and only estimates the active queue', () => {
  let now = 0
  const meter = pace(() => now)
  const counts = { running: 1, queued: 4, paused: 20, failed: 8 }
  meter.start()
  now += 5000
  meter.complete()
  assert.equal(meter.read(counts), undefined)
  meter.start()
  now += 15000
  meter.complete()
  assert.deepEqual(meter.read(counts), { hourly: 360, seconds: 50, samples: 2 })
  assert.equal(meter.read({ paused: 20 }), undefined)
  for (let i = 0; i < 60; i++) {
    now += 1000
    meter.complete()
  }
  assert.deepEqual(meter.read(counts), { hourly: 3600, seconds: 5, samples: 60 })
  meter.reset()
  assert.equal(meter.read(counts), undefined)
  assert.equal(failureCode(Error('/path/to/private/photo')), 'unknown')
  assert.equal(failureCode(Object.assign(Error('/path/to/private/photo'), { code: 'EACCES' })), 'permission')
})

test('failed OCR items are paged, survive restart and retry only failed rows while preserving pauses', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'onepic-'))
  const dir = join(root, 'photos')
  const db = join(root, 'library.sqlite')
  let lib,
    fixed = false
  t.after(async () => {
    lib?.close()
    await rm(root, { recursive: true, force: true })
  })
  await mkdir(dir)
  for (let i = 0; i < 12; i++) await writeFile(join(dir, i + '.jpg'), 'test')
  const engine = {
    id: 'fixture-v1',
    stepMs: 2000,
    bundled: true,
    photos: true,
    async *run() {
      if (!fixed) throw Error('Unsupported media')
      yield { durationMs: 1 }
      yield {
        atMs: 0,
        text: 'ok',
        confidence: 1,
        preview: Buffer.from([255, 216, 255, 217]).toString('base64'),
      }
    },
  }
  const open = async () => {
    lib = await library(dir, db, engine)
    await lib.scan()
  }
  async function until(state) {
    for (let i = 0; i < 250; i++) {
      if (lib.ocr.status([]).counts[state] === 12) return
      await wait(20)
    }
    assert.fail(JSON.stringify(lib.ocr.status([]).counts))
  }
  const failures = (action, extra = {}) => lib.failures({ plugin: 'onepic.ocr', action, ...extra })
  await open()
  assert.ok(lib.ocr.configure('install'))
  assert.equal((await lib.batch({ action: 'start', kind: 'all', scope: 'all' })).added, 12)
  await until('failed')
  const first = await failures('list')
  assert.equal(first.more, true)
  assert.equal(first.items.length, 10)
  assert.equal(first.items[0].cause, 'decode')
  assert.equal(first.items[0].folder, 'photos')
  assert.match(first.items[0].name, /^[0-9]+\.jpg$/)
  const second = await failures('list', { offset: 10 })
  assert.equal(second.items.length, 2)
  assert.equal(second.more, false)
  await assert.rejects(failures('list', { offset: -1 }), { status: 400 })
  await assert.rejects(failures('retry', { id: 'bad' }), { status: 400 })
  await assert.rejects(failures('retryAll', { plugin: 'onepic.duplicates' }), { status: 409 })
  lib.ocr.suspend(true)
  lib.close()
  lib = undefined
  const seed = new DatabaseSync(db)
  seed.prepare('UPDATE tasks SET failure=NULL WHERE id=?').run(first.items[0].id)
  seed
    .prepare('INSERT OR REPLACE INTO queue_policy VALUES(1,0,?)')
    .run(JSON.stringify(['onepic.video', 'onepic.ocr', 'onepic.vision']))
  seed.close()
  await open()
  assert.deepEqual(lib.queuePolicy(), {
    automatic: false,
    order: [
      'onepic.video',
      'onepic.ocr',
      'onepic.vision',
      'onepic.duplicates',
      'onepic.scenes',
      'onepic.faces',
    ],
  })
  const again = await failures('list')
  assert.equal(again.items[0].cause, 'legacy')
  assert.equal(again.items[1].cause, 'decode')
  const selected = { id: first.items[0].id }
  assert.equal((await failures('retry', selected)).added, 1)
  assert.equal((await failures('retry', selected)).added, 0)
  assert.equal((await failures('retryAll')).added, 11)
  assert.equal((await failures('retryAll')).added, 0)
  assert.deepEqual(lib.ocr.status([]).counts, { queued: 12 })
  assert.equal(lib.ocr.status([]).suspended, true)
  fixed = true
  lib.ocr.suspend(false)
  await until('complete')
  assert.equal((await failures('list')).items.length, 0)
  assert.equal((await failures('retryAll')).added, 0)
})
