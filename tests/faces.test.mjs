import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import test from 'node:test'
import { library } from '../server/library.mjs'

function unitVec(seed) {
  const arr = Array.from({ length: 128 }, (_, i) => (i === seed ? 1 : i === (seed + 1) % 128 ? 0.05 : 0))
  const norm = Math.hypot(...arr)
  return arr.map((v) => v / norm)
}

function nearVec(seed, jitter = 0.08) {
  const arr = Array.from({ length: 128 }, (_, i) =>
    i === seed ? 1 : i === (seed + 1) % 128 ? 0.05 + jitter : i === (seed + 2) % 128 ? jitter : 0,
  )
  const norm = Math.hypot(...arr)
  return arr.map((v) => v / norm)
}

async function until(fn, timeoutMs = 4000) {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    if (fn()) return
    await sleep(25)
  }
  throw Error('Timed out waiting for condition')
}

test('face recognition indexes photos, clusters conservatively, supports rename/merge/split/hide, and isolates accounts', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'onepic-faces-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const photos = join(dir, 'photos')
  const state = join(dir, 'state')
  mkdirSync(photos)
  mkdirSync(state)

  // Minimal valid JPEG-like payloads; render mock encodes filename tag into jpeg buffer.
  writeFileSync(join(photos, 'alice1.jpg'), Buffer.from('alice1'))
  writeFileSync(join(photos, 'alice2.jpg'), Buffer.from('alice2'))
  writeFileSync(join(photos, 'bob1.jpg'), Buffer.from('bob1'))
  writeFileSync(join(photos, 'group.jpg'), Buffer.from('group'))

  const fakeRender = async (file) => {
    const buf = Buffer.alloc(file.size)
    await file.handle.read(buf, 0, file.size, 0)
    return { jpeg: buf }
  }

  const fakeAi = {
    async status() {
      return { faces: { calls: 0, failures: 0 } }
    },
    async run(kind, data) {
      assert.equal(kind, 'faces')
      const tag = data.toString()
      if (tag === 'alice1') {
        return { faces: [{ box: [0.1, 0.1, 0.3, 0.3], score: 0.96, embedding: unitVec(1) }] }
      }
      if (tag === 'alice2') {
        return { faces: [{ box: [0.2, 0.15, 0.28, 0.28], score: 0.94, embedding: nearVec(1, 0.06) }] }
      }
      if (tag === 'bob1') {
        return { faces: [{ box: [0.3, 0.2, 0.25, 0.25], score: 0.95, embedding: unitVec(20) }] }
      }
      if (tag === 'group') {
        return {
          faces: [
            { box: [0.05, 0.1, 0.22, 0.22], score: 0.92, embedding: nearVec(1, 0.05) },
            { box: [0.55, 0.1, 0.22, 0.22], score: 0.91, embedding: nearVec(20, 0.04) },
          ],
        }
      }
      return { faces: [] }
    },
  }

  const lib = await library(
    photos,
    join(state, 'library.sqlite'),
    undefined,
    0,
    { render: fakeRender },
    false,
    fakeAi,
  )
  t.after(() => lib.close())
  const items = await lib.scan()
  assert.equal(items.length, 4)

  // Install face recognition plugin and enqueue all photos
  assert.equal(lib.faces.configure('install'), true)
  const batch = await lib.faceBatch({ action: 'start', scope: 'all', auto: false })
  assert.equal(batch.added, 4)

  await until(() => lib.faces.status().counts.complete === 4)
  assert.equal(lib.faces.status().counts.failed ?? 0, 0)

  // Admin sees 2 auto-clustered people: Alice (3 photos) and Bob (2 photos)
  const adminPeople = lib.facePeople('admin-1', null, {})
  assert.equal(adminPeople.installed, true)
  assert.equal(adminPeople.people.length, 2)
  assert.equal(adminPeople.summary.totalFaces, 5)
  const alice = adminPeople.people.find((p) => p.photoCount === 3)
  const bob = adminPeople.people.find((p) => p.photoCount === 2)
  assert.ok(alice && bob)

  // Rename Alice for admin-1
  await lib.faceManage('admin-1', null, { action: 'rename', personId: alice.id, name: '妈妈' })
  assert.equal(lib.facePeople('admin-1', null, {}).people[0].name, '妈妈')

  // Account isolation: another user does NOT see admin's naming!
  const otherPeople = lib.facePeople('user-2', null, {})
  assert.equal(otherPeople.people.length, 2)
  assert.ok(otherPeople.people.every((p) => p.name === ''))

  // Photo insights return detected faces for group.jpg with admin's name
  const groupItem = items.find((m) => m.title === 'group.jpg')
  const details = await lib.insights({ id: groupItem.id, version: groupItem.version }, null, 'admin-1')
  assert.equal(details.faces.state, 'complete')
  assert.equal(details.faces.entries.length, 2)
  assert.ok(details.faces.entries.some((f) => f.name === '妈妈'))

  // Split one face out of Alice into a new person, then merge it back
  const aliceMedia = lib.facePersonMedia('admin-1', null, { personId: alice.id })
  assert.equal(aliceMedia.entries.length, 3)
  const splitRes = await lib.faceManage('admin-1', null, {
    action: 'split',
    faceIds: [aliceMedia.entries[0].faceId],
  })
  assert.equal(lib.facePeople('admin-1', null, {}).people.length, 3)

  await lib.faceManage('admin-1', null, {
    action: 'merge',
    targetId: alice.id,
    sourceIds: [splitRes.personId],
  })
  const afterMerge = lib.facePeople('admin-1', null, {})
  assert.equal(afterMerge.people.length, 2)
  assert.equal(afterMerge.people.find((p) => p.id === alice.id).photoCount, 3)

  // Hide and unhide Bob
  await lib.faceManage('admin-1', null, { action: 'hide', personId: bob.id })
  assert.equal(lib.facePeople('admin-1', null, { hidden: 'visible' }).people.length, 1)
  assert.equal(lib.facePeople('admin-1', null, { hidden: 'hidden' }).people.length, 1)
  await lib.faceManage('admin-1', null, { action: 'unhide', personId: bob.id })
  assert.equal(lib.facePeople('admin-1', null, { hidden: 'visible' }).people.length, 2)

  // Plugin bytes tracked for faces
  assert.ok(lib.pluginBytes().faces > 0)
})
