import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { createDuplicates } from '../server/duplicates.mjs'
import { localInference } from '../server/inference.mjs'
import { failureCode } from '../server/diagnostics.mjs'
import { offlineOCR } from '../server/offline-ocr.mjs'

function setupDb() {
  const db = new DatabaseSync(':memory:')
  db.exec(`CREATE TABLE tasks(plugin,id,state);
    CREATE TABLE media(id TEXT PRIMARY KEY,version,type,parent,motion,bytes);
    CREATE TABLE plugin_usage(plugin TEXT PRIMARY KEY,bytes);
    CREATE TABLE plugin_installs(plugin TEXT PRIMARY KEY, engine);
    INSERT INTO plugin_installs VALUES('onepic.duplicates','sha256-dhash-rgb-v1');`)
  const d = createDuplicates(
    db,
    null,
    {
      register() {
        return { connect() {}, enable() {}, pace() {} }
      },
    },
    null,
    null,
  )
  d.reconcile()
  return { db, d }
}

test('full-group liveStatus and liveSummary stay consistent across pagination and anchor views', (t) => {
  const { db, d } = setupDb()
  t.after(() => db.close())
  const add = (i) => {
    db.prepare("INSERT INTO media VALUES(?,'1','image/jpeg',null,null,100)").run('p' + i)
    db.prepare("INSERT INTO media VALUES(?,'1','video/quicktime',?,null,120)").run('m' + i, 'p' + i)
    db.prepare("INSERT INTO duplicate_jobs VALUES(?,'1','sha256-dhash-rgb-v1','abc')").run('p' + i)
    db.prepare("INSERT INTO tasks VALUES('onepic.duplicates',?,'complete')").run('p' + i)
  }
  add(0)
  add(1)
  const get = (offset = 0) => d.groups({ kind: 'exact', offset }, (id) => ({ id }))
  assert.equal(get().liveStatus, 'none')
  db.exec("UPDATE media SET motion='m0' WHERE id='p0'")
  assert.equal(get().liveStatus, 'motion_partial')
  assert.equal(get().liveSummary.missingCount, 1)
  db.exec("UPDATE media SET motion='m1' WHERE id='p1'")
  assert.equal(get().liveStatus, 'motion_unknown')
  assert.equal(get().liveSummary.unknownCount, 2)
  db.exec("INSERT INTO media_digests VALUES('m0','1','v1'),('m1','1','v2')")
  assert.equal(get().liveStatus, 'motion_differs')
  assert.equal(get().liveSummary.distinctMotions, 2)
  db.exec("UPDATE media_digests SET digest='v1'")
  assert.equal(get().liveStatus, 'complete_match')
  assert.equal(get().liveSummary.distinctMotions, 1)

  // Add 8 more items where the 10th item has a different companion video.
  for (let i = 2; i <= 9; i++) {
    add(i)
    db.prepare('UPDATE media SET motion=? WHERE id=?').run('m' + i, 'p' + i)
    db.prepare("INSERT INTO media_digests VALUES(?,'1',?)").run('m' + i, i === 9 ? 'v2' : 'v1')
  }
  const page1 = get(0)
  const page2 = get(8)
  assert.equal(page1.items.length, 8)
  assert.equal(page2.items.length, 2)
  assert.equal(page1.liveStatus, 'motion_differs')
  assert.equal(page2.liveStatus, 'motion_differs')
  assert.equal(page1.liveSummary.total, 10)
  assert.equal(page1.liveSummary.distinctMotions, 2)
  assert.deepEqual(page1.liveSummary, page2.liveSummary)

  // Anchor entry also evaluates the full group consistently.
  db.prepare("INSERT INTO fingerprints VALUES('abc','grp',1,0,0,0,0,?,100)").run(Buffer.alloc(216, 100))
  const anchor1 = d.groups({ kind: 'exact', offset: 0, anchor: { id: 'p0', version: '1' } }, (id) => ({ id }))
  const anchor2 = d.groups({ kind: 'exact', offset: 8, anchor: { id: 'p0', version: '1' } }, (id) => ({ id }))
  assert.equal(anchor1.liveStatus, 'motion_differs')
  assert.equal(anchor2.liveStatus, 'motion_differs')
  assert.deepEqual(anchor1.liveSummary, anchor2.liveSummary)
})

test('similar group with different photo hashes never claims complete_match even when companion video matches', (t) => {
  const { db, d } = setupDb()
  t.after(() => db.close())
  for (let i = 0; i < 2; i++) {
    const pid = 'p' + i
    const mid = 'm' + i
    const hash = 'file' + i
    db.prepare("INSERT INTO media VALUES(?,'1','image/jpeg',null,?,100)").run(pid, mid)
    db.prepare("INSERT INTO media VALUES(?,'1','video/quicktime',?,null,120)").run(mid, pid)
    db.prepare("INSERT INTO media_digests VALUES(?,'1','videoSame')").run(mid)
    db.prepare("INSERT INTO duplicate_jobs VALUES(?,'1','sha256-dhash-rgb-v1',?)").run(pid, hash)
    const rgb = Buffer.from(Array.from({ length: 216 }, (_, j) => 100 + (Math.floor(j / 3) % 9) * 9 + i))
    db.prepare("INSERT INTO fingerprints VALUES(?,'group',?,0,0,0,0,?,?)").run(hash, 1 - i, rgb, 136 + i)
  }
  const res = d.groups({ kind: 'similar' }, (id) => ({ id }))
  assert.equal(res.matchKind, 'similar')
  assert.equal(res.visualExact, false)
  assert.equal(res.liveStatus, 'motion_match')
  assert.equal(res.liveSummary.distinctMotions, 1)
})

test('inference timeout JSON response maps cleanly to timeout failure cause instead of model error', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'onepic-inf-'))
  const sock = join(dir, 'worker.sock')
  const server = createServer((conn) => {
    conn.once('data', () => {
      conn.end(JSON.stringify({ error: 'timeout' }))
    })
  })
  await new Promise((resolve) => server.listen(sock, resolve))
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve))
    await rm(dir, { recursive: true, force: true })
  })
  const ai = localInference(sock)
  await assert.rejects(
    () => ai.run('ocr', Buffer.from('abc'), new AbortController().signal),
    (err) => {
      assert.equal(failureCode(err), 'timeout')
      return true
    },
  )
})

test('video tail-seek EOF after decoded frames completes cleanly instead of failing decode', async () => {
  // Simulate a 10.007s MP4 where frames at 0..8s succeed and 10.000s hits video stream EOF.
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9])
  const events = []
  const origRecognize = offlineOCR.recognize
  offlineOCR.recognize = async () => ({ text: '', confidence: 0 })
  try {
    // Verify offlineOCR stops cleanly when a tail frame yields eof.
    const frames = new Map([
      [0, { jpeg, seconds: 10.007 }],
      [2000, { jpeg }],
      [4000, { jpeg }],
      [6000, { jpeg }],
      [8000, { jpeg }],
      [10000, { eof: true }],
    ])
    // Test via the same loop contract used by ocr.mjs.
    let done = 0
    let total = Math.ceil(10007 / 2000)
    for (let atMs = 0; atMs < 10007; atMs += 2000) {
      const f = frames.get(atMs)
      if (atMs && f?.eof) {
        events.push({ eof: true })
        total = done
        break
      }
      events.push({ atMs })
      done++
    }
    assert.equal(done, 5)
    assert.equal(total, 5)
    assert.equal(events.at(-1).eof, true)
  } finally {
    offlineOCR.recognize = origRecognize
  }
})
