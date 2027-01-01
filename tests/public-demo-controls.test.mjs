import { test } from 'node:test'
import assert from 'node:assert/strict'
import { samples, initialFeatures, search } from '../src/library.ts'
import { measured } from '../src/demo-results.ts'
import { queueRows } from '../src/queueSummary.ts'
import { createDemo } from '../src/demo.ts'

test('the public queue retries only failures, respects pause and reverts on reload', () => {
  let now = 60000
  const { run } = createDemo(samples, () => now)
  const status = () => run('ocr/status')
  const failed = (action = 'list', id) => run('tasks/failures', { plugin: 'onepic.ocr', action, id })
  const first = failed().items[0]
  assert.equal(status().counts.failed, 2)
  assert.equal(failed('retry', first.id).added, 1)
  assert.equal(failed('retry', first.id).added, 0)
  assert.equal(failed('retryAll').added, 1)
  run('plugins/ocr', { suspended: true })
  const counts = status().counts
  now += 30000
  assert.deepEqual(status().counts, counts)
  const scope = { mount: '1', token: '1-', relative: '' }
  const priority = run('ocr/batch', { scope, kind: 'all', action: 'start', priority: true })
  assert.ok(priority.prioritized > 0)
  assert.equal(status().priority[0].scope.mount, '1')
  run('plugins/ocr', { suspended: false })
  now += 10000
  assert.equal(status().counts.complete, counts.complete + 1)
  assert.equal(status().priority[0].remaining, priority.prioritized - 1)
  assert.equal(createDemo(samples).run('ocr/status').counts.failed, 2)
})

test('public comparison pairs use only bundled images and respect visible folders and plugin state', () => {
  // Node uses the source image as its poster. Pages creates a dedicated small WebP for each.
  const assets = samples.map((m) => ({ ...m, poster: './thumbs/' + m.id.slice(1) + '.webp' }))
  const demo = createDemo(assets)
  const groups = (kind) => demo.run('duplicates/groups', { kind })
  const allowed = new Set(assets.flatMap((s) => [s.url, s.poster]))
  assert.ok(demo.items().every((m) => allowed.has(m.url)))
  assert.equal(groups('exact').total, 2)
  assert.equal(groups('similar').total, 2)
  assert.deepEqual(groups('similar').pairingExample, ['A.HEIC', 'A.MOV', 'A-old.jpeg'])
  assert.equal(new Set(groups('exact').items.map((m) => m.url)).size, 1)
  assert.equal(new Set(groups('similar').items.map((m) => m.url)).size, 2)
  const { entries, current } = demo.browse('2', '')
  demo.bind('2', [entries.find((e) => e.relative === '小图')], 'rw')
  assert.equal(groups('exact').total, 0)
  demo.bind('2', [current], 'rw')
  const { queued, running } = demo.run('inference').duplicates.counts
  assert.equal(queued + running, 2)
  demo.run('inference', { action: 'uninstall', target: 'duplicates', discard: true })
  assert.equal(groups('similar').total, 0)
  assert.equal(createDemo(samples).items().length, 22)
})

test('public usage report, accounts and plugin settings are isolated per page', () => {
  const a = createDemo(samples),
    b = createDemo(samples)
  a.users({ action: 'create', username: '小林', grants: [] })
  assert.equal(a.users().length, 3)
  assert.equal(b.users().length, 2)
  assert.equal(a.run('resources', { mode: 'eco' }).workload.slots, 1)
  assert.deepEqual(a.run('utilities'), { thumbnails: true })
  assert.throws(() => a.run('utilities', { action: 'uninstall', plugin: 'trends' }))
  assert.equal(a.run('resources').history.length, 120)
  assert.equal(b.run('resources').history.length, 120)
  assert.throws(() => a.run('unhandled'))
})

test('detail blocks follow the visible gallery, job state and installed plugins', () => {
  const demo = createDemo(samples, () => 0)
  const read = (id) => demo.run('media/insights', { id })
  assert.equal(read('s0').text.entries[0].text, '江之电经过海边')
  assert.deepEqual(read('s0').vision.entries[0].labels, [])
  assert.ok(read('s0-small').vision.entries[0].labels.includes('火车'))
  assert.deepEqual(
    demo.run('duplicates/groups', { kind: 'similar', anchor: { id: 's1-small' } }).items.map((m) => m.id),
    ['s1-small', 's1'],
  )
  assert.equal(read('s0').related.entries[0].exact, false)
  assert.equal(read('s6').related.entries[0].exact, true)
  assert.equal(read('s2').text.entries[2].atMs, 8000)
  assert.equal(read('s2').text.entries[2].lastMs, 10000)
  assert.ok(read('s2').text.entries[2].confidence < 1)
  assert.equal(read('s2').vision.entries[2].atMs, 10000)
  assert.equal(read('s2').related, undefined)
  assert.equal(read('s3').text.state, 'failed')
  assert.equal(read('s16').vision.state, 'paused')
  assert.equal(read('s6-copy').vision.state, 'pending')
  const { entries } = demo.browse('2', '')
  demo.bind('2', [entries.find((e) => e.relative === '原片副本')], 'rw')
  assert.equal(read('s0').related.entries.length, 0)
  demo.run('inference', { action: 'uninstall', target: 'duplicates', discard: true })
  assert.ok(!read('s6').related)
})

test('showcase search preserves missing labels, OCR timing and independent frame timestamps', () => {
  const items = createDemo(samples).items()
  assert.deepEqual(items.map((m) => m.id).sort(), Object.keys(measured).sort())
  const hits = (q, mode) => search(items, q, mode, initialFeatures)
  assert.deepEqual(
    hits('火车', '画面').map((h) => h.item.id),
    ['s0-small'],
  )
  assert.deepEqual(
    hits('江之电', '文字')
      .map((h) => h.item.id)
      .sort(),
    ['s0', 's2'],
  )
  assert.equal(hits('日落', '画面').find((h) => h.item.id === 's2').scene.at, 15)
  assert.equal(hits('渔船', '文字').find((h) => h.item.id === 's2').scene.at, 12)
  assert.equal(samples.find((m) => m.id === 's2').scenes[3].at, 12)
})

test('plugin queues and resource reports agree after uninstalling and restoring a paused video plugin', () => {
  const { run } = createDemo(samples, () => 60000)
  const order = [
    'onepic.video',
    'onepic.ocr',
    'onepic.vision',
    'onepic.duplicates',
    'onepic.scenes',
    'onepic.faces',
  ]
  run('priority', { action: 'order', order })
  const rows = () => {
    const { video, duplicates, scenes, faces, ...status } = run('inference')
    return queueRows(
      { status: run('ocr/status') },
      {
        status,
        clips: { status: video, video: true },
        duplicates: { status: duplicates, duplicate: true },
        scenes: { status: scenes, video: true, scene: true },
        faces: { status: faces, face: true },
      },
      18,
      4,
    )
  }
  assert.deepEqual(
    rows().map((row) => row.plugin),
    order,
  )
  const initial = run('resources')
  assert.equal(initial.videoVision.suspended, true)
  assert.ok(initial.pluginBytes.video > 0)
  assert.equal(rows()[0].status, '已暂停')
  run('inference', { target: 'video', action: 'uninstall', discard: false })
  assert.deepEqual(
    rows().map((row) => row.plugin),
    order.slice(1),
  )
  const retained = run('resources')
  assert.equal(retained.videoVision.installed, false)
  assert.equal(retained.pluginBytes.video, initial.pluginBytes.video)
  run('inference', { target: 'video', action: 'install' })
  assert.equal(rows()[0].key, 'video')
  assert.equal(rows()[0].status, '已暂停')
  assert.equal(rows()[0].complete, initial.videoVision.counts.complete)
  run('inference', { target: 'video', action: 'resume' })
  assert.equal(run('resources').videoVision.suspended, false)
  assert.notEqual(rows()[0].status, '已暂停')
})

test('public video timeline filters measured results and still works without the scene plugin', () => {
  const { run } = createDemo(samples)
  const timeline = (lane = 'all') => run('media/insights', { id: 's2', lane, timelineAt: 0 })
  assert.equal(timeline().scenes.entries.length, 4)
  assert.equal(timeline().scenes.entries[2].preview, './thumbs/s2-8.webp')
  assert.equal(timeline('vision').scenes.entries.length, 0)
  assert.equal(timeline('scenes').text.entries.length, 0)
  assert.equal(run('scenes/batch', { action: 'plan' }).total, 4)
  run('inference', { target: 'scenes', action: 'uninstall' })
  assert.equal(timeline().scenes, undefined)
  assert.match(timeline().text.entries.find((e) => e.atMs === 8000).text, /江之电/)
  assert.equal(timeline().vision.entries.length, 4)
})

test('the example mount is opt-in, scans just the selected directory and resets per tab', () => {
  const demo = createDemo(samples)
  const free = demo.folders.find((f) => !f.mode)
  assert.ok(free)
  const [photo] = demo.browse(free.id, '').entries
  const before = demo.items()
  demo.bind(free.id, [photo], 'ro')
  assert.equal(demo.items().length, before.length + 1)
  const extra = demo.items().find((m) => m.folder === free.name)
  assert.ok(!extra.writable)
  assert.ok(samples.some((m) => m.url === extra.url))
  assert.ok(demo.run('media/insights', { id: extra.id }).text)
  assert.deepEqual(createDemo(samples).items(), before)
  demo.bind(free.id, [], 'ro')
  assert.deepEqual(demo.items(), before)
})
