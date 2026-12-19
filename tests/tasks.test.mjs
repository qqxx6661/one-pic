import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { setImmediate as turn } from 'node:timers/promises'
import { taskRegistry } from '../server/tasks.mjs'
import { createTextIndex } from '../server/ocr.mjs'

const descriptor = { id: 'test.frames', apiVersion: 1, provides: 'frame.v1', timeoutMs: 1000 }
function setup(t) {
  let at = 0
  const db = new DatabaseSync(':memory:')
  const registry = taskRegistry(db, () => at)
  const queue = registry.register(descriptor)
  t.after(() => {
    registry.close()
    db.close()
  })
  queue.enable()
  return { db, registry, queue, advance: (ms) => (at += ms) }
}
const wait = () => new Promise(() => {})

test('offline backlog, worker disconnect, checkpoint handoff, stale and duplicate results', async (t) => {
  const { db, queue, advance } = setup(t)
  db.exec('CREATE TABLE outputs(frame INTEGER PRIMARY KEY)')
  const save = (n) => () => db.prepare('INSERT INTO outputs VALUES (?)').run(n)
  queue.enqueue('video')
  advance(3 * 86400000)
  assert.equal(queue.status('video').state, 'queued')
  let first, second
  const offline = queue.connect('desktop', (lease) => {
    first = lease
    return wait()
  })
  assert.equal(first.checkpoint(0, save(0)), true)
  assert.equal(first.checkpoint(0, save(8)), false)
  queue.enqueue('video')
  queue.connect('laptop', (lease) => {
    second = lease
    return lease.checkpoint(lease.done, save(lease.done))
  })
  assert.equal(second, undefined)
  offline()
  assert.ok(first.signal.aborted)
  assert.equal(second.done, 1)
  assert.equal(first.checkpoint(1, save(2)), false)
  await turn()
  assert.equal(queue.status('video').state, 'complete')
  assert.equal(queue.status('video').done, 2)
  assert.deepEqual(
    db
      .prepare('SELECT frame FROM outputs')
      .all()
      .map((r) => r.frame),
    [0, 1],
  )
})

test('heartbeats extend leases, expired workers are fenced and may reconnect', async (t) => {
  const { queue, advance } = setup(t)
  let lost, returned
  queue.connect('home', (lease) => {
    lost = lease
    return wait()
  })
  queue.enqueue('video')
  advance(900)
  assert.equal(lost.heartbeat(0), true)
  advance(900)
  assert.ok(lost.valid())
  advance(101)
  assert.equal(
    lost.checkpoint(0, () => assert.fail('stale result')),
    false,
  )
  assert.equal(queue.status('video').state, 'queued')
  queue.connect('home', (lease) => {
    returned = lease
  })
  await turn()
  assert.equal(returned.done, 0)
  assert.equal(queue.status('video').state, 'complete')
})

test('plugin isolation, failed checkpoint rollback, pause and disable survive reactivation', async (t) => {
  const { queue, registry, db } = setup(t)
  assert.throws(() => registry.register(descriptor))
  assert.throws(() => registry.register({ ...descriptor, id: 'bad', apiVersion: 2 }))
  const other = registry.register({ ...descriptor, id: 'test.other' })
  other.enqueue('one')
  db.exec('CREATE TABLE saved(n INTEGER)')
  const disconnect = queue.connect('worker', (lease) =>
    lease.checkpoint(0, () => {
      db.exec('INSERT INTO saved VALUES(1)')
      throw Error('Bad model output')
    }),
  )
  queue.enqueue('one')
  await turn()
  assert.equal(queue.status('one').state, 'failed')
  assert.equal(other.status('one').state, 'queued')
  assert.deepEqual(db.prepare('SELECT * FROM saved').all(), [])
  assert.equal(queue.status('one').done, 0)
  disconnect()
  queue.enqueue('one')
  queue.pause('one')
  queue.enqueue('two')
  const claims = []
  queue.connect('worker', (lease) => {
    claims.push(lease)
    return wait()
  })
  queue.disable()
  assert.ok(claims[0].signal.aborted)
  assert.equal(queue.status('two').state, 'queued')
  queue.enable()
  assert.deepEqual(
    claims.map((c) => c.id),
    ['two', 'two'],
  )
  queue.cancel('two')
  assert.ok(claims[1].signal.aborted)
  assert.equal(queue.status('one').state, 'paused')
  assert.equal(queue.status('two'), undefined)
})

test('upgrade from 0.1 keeps OCR hits and paused progress and requeues interrupted work', () => {
  const db = new DatabaseSync(':memory:')
  db.exec(`CREATE TABLE ocr_jobs(id TEXT PRIMARY KEY, bytes INTEGER, modified REAL,engine TEXT,
    stepMs INTEGER, state TEXT, done INTEGER, durationMs INTEGER);
    CREATE TABLE media(id TEXT PRIMARY KEY,bytes INTEGER,modified REAL);
    INSERT INTO media VALUES('a',1,1),('b',1,1);
    INSERT INTO ocr_jobs VALUES('a',1,1,'old',1000,'running',4,6000),('b',1,1,'old',1000,'paused',2,5000);
    CREATE TABLE ocr_hits(mediaId TEXT REFERENCES ocr_jobs(id) ON DELETE CASCADE,
      atMs INTEGER,lastMs INTEGER,text TEXT,confidence REAL,preview BLOB,PRIMARY KEY(mediaId,atMs));
    INSERT INTO ocr_hits VALUES('b',0,0,'saved',1,x'00');`)
  const registry = taskRegistry(db)
  const ocr = createTextIndex(db, () => null, null, registry)
  assert.deepEqual(
    db
      .prepare('SELECT state,done FROM tasks ORDER BY id')
      .all()
      .map((r) => [r.state, r.done]),
    [
      ['queued', 4],
      ['paused', 2],
    ],
  )
  assert.equal(db.prepare('SELECT text FROM ocr_hits').get().text, 'saved')
  ocr.close()
  registry.close()
  db.close()
})

test('global processing switch stops work, persists, and respects individually paused tasks', async () => {
  const db = new DatabaseSync(':memory:')
  let registry = taskRegistry(db)
  const queue = registry.register(descriptor)
  let pending
  queue.connect('local', (lease) => {
    pending = lease
    return wait()
  })
  queue.enable()
  queue.enqueue('first')
  queue.enqueue('second')
  queue.pause('second')
  assert.ok(pending.checkpoint(0, () => {}))
  queue.suspend(true)
  assert.ok(pending.signal.aborted)
  registry.close()
  registry = taskRegistry(db)
  const resumed = registry.register(descriptor)
  const claims = []
  resumed.connect('local', (lease) => {
    claims.push([lease.id, lease.done])
  })
  resumed.enable()
  assert.ok(resumed.suspended)
  assert.deepEqual(claims, [])
  resumed.suspend(false)
  await turn()
  assert.deepEqual(claims, [['first', 1]])
  assert.equal(resumed.status('second').state, 'paused')
  registry.close()
  db.close()
})

test('an offline worker requeues its lease and recovers without undoing a manual pause', async (t) => {
  const { queue } = setup(t)
  let online = false,
    attempts = 0
  const restored = Promise.withResolvers()
  queue.connect('offline-test', async (lease) => {
    attempts++
    if (!online) {
      assert(lease.checkpoint(0, () => {}))
      queue.waitFor(async () => online, 10)
      assert(!lease.valid())
      return
    }
    assert.equal(lease.done, 1)
    restored.resolve()
  })
  queue.enqueue('sample')
  await turn()
  assert(queue.waiting)
  assert.equal(queue.status('sample').state, 'queued')
  assert(!queue.suspended)
  queue.suspend(true)
  online = true
  await new Promise((resolve) => setTimeout(resolve, 40))
  assert(!queue.waiting)
  assert.equal(attempts, 1)
  assert(queue.suspended)
  queue.suspend(false)
  await restored.promise
  await turn()
  assert.equal(queue.status('sample').state, 'complete')
  assert.equal(attempts, 2)
})
