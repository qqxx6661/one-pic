import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, copyFile, mkdir, readFile, rm, writeFile, unlink } from 'node:fs/promises'
import { spawnSync, execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { signature, similar } from '../server/duplicates.mjs'
import { library } from '../server/library.mjs'

test('visual comparisons require both structure and color and reject flat frames', () => {
  const rgb = Buffer.from(Array.from({ length: 216 }, (_, i) => (i % 6 < 3 ? 100 : 50)))
  const bands = signature(rgb)
  const [a, b, c, d] = bands
  assert.ok(similar(rgb, bands, { a: a ^ 7, b, c, d, rgb }))
  assert.ok(!similar(rgb, bands, { a: a ^ 15, b, c, d, rgb }))
  assert.ok(!similar(rgb, bands, { a, b, c, d, rgb: rgb.map((v) => v + 20) }))
  const solid = Buffer.alloc(216, 90)
  assert.ok(!similar(solid, signature(solid), { a: 0, b: 0, c: 0, d: 0, rgb: solid }))
  assert.throws(() => signature(Buffer.alloc(0)))
})
const fd = spawnSync('ffmpeg', ['-hide_banner', '-protocols'], { encoding: 'utf8' }).stdout?.includes(' fd\n')
test(
  'CPU comparison indexes photos only and updates exact and similar groups after changes',
  { skip: !fd && 'requires FFmpeg with fd support' },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'onepic-'))
    const dir = join(root, 'photos')
    const db = join(root, 'library.sqlite')
    let lib
    t.after(async () => {
      lib?.close()
      await rm(root, { recursive: true, force: true })
    })
    await mkdir(dir)
    const source = 'public/demo/1.webp'
    const copy = join(dir, 'copy.webp')
    const original = join(dir, 'original.webp')
    await copyFile(source, original)
    await copyFile(source, copy)
    await writeFile(join(dir, 'video.mp4'), 'video')
    await writeFile(join(dir, 'bad.jpg'), 'damaged')
    execFileSync('ffmpeg', [
      '-loglevel',
      'error',
      '-i',
      source,
      '-threads',
      '1',
      '-vf',
      'scale=360:-2',
      '-q:v',
      '5',
      join(dir, 'scaled.jpg'),
    ])
    const open = async () => {
      lib = await library(dir, db)
      await lib.scan()
    }
    async function finished() {
      const deadline = Date.now() + 20000
      while (true) {
        const counts = lib.duplicates.status().counts
        if (!counts.running && !counts.queued) return counts
        assert.ok(Date.now() < deadline, 'timed out')
        await sleep(50)
      }
    }
    const group = (kind) => lib.duplicateGroups({ kind })
    const batch = (action) => lib.duplicateBatch({ action, scope: 'all' })
    await open()
    assert.throws(() => group('similar'), { status: 409 })
    assert.ok(lib.duplicates.configure('install'))
    assert.throws(() => group('unknown'), { status: 400 })
    assert.equal((await batch('plan')).count, 4)
    assert.equal(lib.duplicates.status().coverage.unindexed, 4)
    assert.equal((await batch('start')).added, 4)
    assert.deepEqual(await finished(), { complete: 3, failed: 1 })
    assert.equal(lib.duplicates.status().coverage.eligible, 4)
    assert.equal(lib.duplicates.status().coverage.complete, 3)
    assert.equal(lib.duplicates.status().coverage.failed, 1)
    assert.equal(lib.duplicates.status().coverage.unindexed, 0)
    assert.equal(group('exact').count, 2)
    assert.equal(group('exact').liveStatus, 'none')
    assert.equal(group('similar').count, 2)
    assert.equal(typeof group('similar').visualExact, 'boolean')
    assert.ok(group('similar').items.some((i) => i.title === 'scaled.jpg'))
    const origin = group('exact').items.find((i) => i.title === 'original.webp')
    for (const kind of ['exact', 'similar']) {
      const focused = lib.duplicateGroups({ kind, anchor: origin })
      assert.equal(focused.items[0].id, origin.id)
      assert.equal(focused.items.length, 2)
      assert.equal(lib.duplicateGroups({ kind, anchor: { ...origin, version: 'stale' } }).total, 0)
    }
    const details = await lib.insights(origin)
    assert.deepEqual(
      details.related.entries.map((e) => [e.item.title, e.exact]),
      [
        ['copy.webp', true],
        ['scaled.jpg', false],
      ],
    )
    assert.equal(details.related.next, null)
    assert.equal(lib.pluginBytes().duplicates, 388 * 2 + 64)
    assert.deepEqual(await readFile(original), await readFile(source))
    assert.equal(
      (await lib.failures({ action: 'list', plugin: 'onepic.duplicates' })).items[0].cause,
      'decode',
    )
    lib.close()
    await open()
    assert.equal((await batch('start')).added, 0)
    assert.equal(group('exact').total, 1)
    await copyFile('public/demo/4.webp', copy)
    await lib.scan()
    assert.deepEqual(await finished(), { complete: 3, failed: 1 })
    assert.equal(group('exact').total, 0)
    assert.equal(group('similar').total, 1)
    await unlink(original)
    await lib.scan()
    assert.equal(group('similar').total, 0)
    assert.equal(lib.pluginBytes().duplicates, 388 * 2)
    await copyFile(source, original)
    await lib.scan()
    await finished()
    assert.equal(group('similar').total, 1)
    assert.ok(lib.duplicates.configure('uninstall'))
    assert.throws(() => group('similar'), { status: 409 })
    assert.ok(lib.duplicates.configure('install'))
    assert.equal(group('similar').total, 1)
    assert.ok(lib.duplicates.configure('uninstall', true))
    assert.equal(lib.pluginBytes().duplicates, 0)
    assert.deepEqual(await readFile(original), await readFile(source))
  },
)
