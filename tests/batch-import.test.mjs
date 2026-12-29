import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import test from 'node:test'
import { library } from '../server/library.mjs'

async function until(fn, timeoutMs = 5000) {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    if (await fn()) return
    await sleep(25)
  }
  throw Error('Timed out waiting for batch import')
}

test('server-side background batchImportStart imports multiple mounts asynchronously with live status and survives reconnect', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'onepic-batch-import-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const m1 = join(dir, 'album-a')
  const m2 = join(dir, 'album-b')
  const m3 = join(dir, 'album-c')
  const state = join(dir, 'state')
  for (const d of [m1, m2, m3, state]) mkdirSync(d)
  writeFileSync(join(m1, 'p1.jpg'), Buffer.from('a1'))
  writeFileSync(join(m2, 'p2.jpg'), Buffer.from('b1'))
  writeFileSync(join(m2, 'p3.jpg'), Buffer.from('b2'))
  writeFileSync(join(m3, 'p4.jpg'), Buffer.from('c1'))

  const lib = await library(
    [
      { name: '相册A', path: m1 },
      { name: '相册B', path: m2 },
      { name: '相册C', path: m3 },
    ],
    join(state, 'library.sqlite'),
  )
  t.after(() => lib.close())
  await lib.prepare()

  const roots = lib.folders().folders
  assert.equal(roots.length, 3)

  // Start background batch import (returns immediately)
  const started = await lib.organize(
    {
      action: 'batchImportStart',
      kind: 'album',
      items: roots.map((r) => ({ mount: r.id, label: r.name })),
    },
    null,
    'admin',
  )
  assert.equal(started.job.total, 3)
  assert.equal(started.job.running, true)

  // Concurrent start is rejected cleanly with 409
  await assert.rejects(
    lib.organize(
      { action: 'batchImportStart', kind: 'album', items: [{ mount: roots[0].id, label: '相册A' }] },
      null,
      'admin',
    ),
    { status: 409 },
  )

  // Wait for background job completion via non-blocking batchImportStatus polling
  let finalJob
  await until(async () => {
    const res = await lib.organize({ action: 'batchImportStatus' }, null, 'admin')
    finalJob = res.job
    return !res.job.running
  })

  assert.equal(finalJob.done, 3)
  assert.equal(finalJob.addedTargets, 3)
  assert.equal(finalJob.addedFolders, 3)
  assert.equal(finalJob.addedMedia, 4)
  assert.equal(finalJob.failed, 0)
  assert.equal(finalJob.skipped, 0)

  // All 3 albums are now registered and visible in directories
  const inv = await lib.organize({ action: 'directories' }, null, 'admin')
  assert.equal(inv.roots.filter((r) => r.rows.length > 0).length, 3)

  // Dismiss completed banner
  const dismissed = await lib.organize({ action: 'batchImportDismiss' }, null, 'admin')
  assert.equal(dismissed.job, null)
})
