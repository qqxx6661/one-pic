import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, copyFile, mkdir, readFile, rm, writeFile, unlink, open } from 'node:fs/promises'
import { spawnSync, execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as sleep } from 'node:timers/promises'
import { library } from '../server/library.mjs'
import { detectScenes, sceneModel } from '../server/scenes.mjs'
import { createInsights } from '../server/insights.mjs'
import { samples } from '../src/library.ts'

const fd = spawnSync('ffmpeg', ['-hide_banner', '-protocols'], { encoding: 'utf8' }).stdout?.includes(' fd\n')
const decoder = { skip: !fd && 'requires FFmpeg with fd support' }
test(
  'all published cuts match the actual clips, including cuts on an eight-second checkpoint',
  decoder,
  async () => {
    for (const item of samples.filter((m) => m.video)) {
      const handle = await open('public/demo/' + item.id.slice(1) + '.mp4')
      try {
        const file = { type: 'video/mp4', handle, size: (await handle.stat()).size }
        const points = []
        for (const start of [0, 8000]) {
          const { durationMs, cuts } = await detectScenes(file, new AbortController().signal, start)
          assert.equal(durationMs, 16000)
          points.push(...cuts)
        }
        assert.deepEqual(
          points,
          item.scenes.map((c) => c.at * 1000),
        )
      } finally {
        await handle.close()
      }
    }
  },
)

test(
  'irregular cuts round to the next half second and a constant tail does not create extra chapters',
  decoder,
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'onepic-cuts-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    const path = join(root, 'vary.mp4')
    execFileSync('ffmpeg', [
      '-v',
      'error',
      ...['black:d=2.7', 'white:d=5', 'black:d=0.9', 'white:d=9'].flatMap((color) => [
        '-f',
        'lavfi',
        '-i',
        'color=s=160x90:c=' + color,
      ]),
      '-filter_complex',
      'concat=n=4:v=1:a=0',
      '-c:v',
      'mpeg4',
      '-threads',
      '1',
      path,
    ])
    const points = []
    for (const start of [0, 8000, 16000]) {
      const handle = await open(path)
      try {
        const { cuts } = await detectScenes(
          { type: 'video/mp4', handle, size: (await handle.stat()).size },
          new AbortController().signal,
          start,
        )
        points.push(...cuts)
      } finally {
        await handle.close()
      }
    }
    assert.deepEqual(points, [0, 3000, 8000, 9000])
  },
)

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'onepic-scenes-'))
  const dir = join(root, 'library')
  await mkdir(dir)
  const db = join(root, 'db.sqlite')
  const path = join(dir, 'test.mp4')
  await copyFile('public/demo/2.mp4', path)
  await copyFile('public/demo/1.webp', join(dir, 'photo.webp'))
  let lib
  const start = async () => {
    lib = await library(dir, db)
    const items = await lib.scan()
    return { lib, item: items.find((i) => i.video) }
  }
  t.after(async () => {
    lib?.close()
    await rm(root, { recursive: true, force: true })
  })
  return { db, path, dir, start }
}
test(
  'CPU-only scenes respect priority, restart, visibility, scan invalidation and optional removal',
  decoder,
  async (t) => {
    const { db, path, dir, start } = await fixture(t)
    let { lib, item } = await start()
    const id = item.id
    const details = () => lib.insights({ ...item, timelineAt: 0 })
    const queue = () => lib.sceneBatch({ action: 'start', scope: 'all', priority: true })
    assert.equal(lib.scenes.status().installed, false)
    assert.equal((await details()).scenes, undefined)
    assert.ok(lib.scenes.configure('install'))
    assert.equal((await details()).scenes.state, 'pending')
    assert.ok(lib.scenes.configure('pause'))
    assert.equal((await queue()).added, 1)
    assert.equal((await details()).scenes.state, 'paused')
    lib.close()
    ;({ lib } = await start())
    assert.ok(lib.scenes.status().suspended)
    // Emulate a durable checkpoint after one complete window, not just a queued item.
    const store = new DatabaseSync(db)
    store.prepare('UPDATE scene_jobs SET durationMs=16000,coveredMs=8000 WHERE id=?').run(id)
    store.prepare("UPDATE tasks SET done=1 WHERE id=? AND plugin='onepic.scenes'").run(id)
    for (const at of [0, 4000]) store.prepare('INSERT INTO scene_cuts VALUES(?,?)').run(id, at)
    store.close()
    assert.equal((await details()).scenes.entries[1].endMs, null)
    assert.ok(lib.scenes.configure('resume'))
    const deadline = Date.now() + 20000
    while (!lib.scenes.status().counts.complete) {
      assert.ok(!lib.scenes.status().counts.failed && Date.now() < deadline)
      await sleep(50)
    }
    assert.equal((await queue()).added, 0)
    const index = (await details()).scenes
    assert.equal(index.coveredMs, 16000)
    assert.deepEqual(
      index.entries.map((r) => [r.atMs, r.endMs]),
      [
        [0, 4000],
        [4000, 8000],
        [8000, 12000],
        [12000, 16000],
      ],
    )
    assert.equal(index.entries[0].preview, undefined)
    assert.equal(lib.pluginBytes().scenes, 32)
    assert.ok(lib.scenes.hasFrame(id, item.version, 8000))
    assert.equal(lib.scenes.hasFrame(id, item.version, 8100), false)
    assert.equal(lib.scenes.hasFrame(id, 'wrong', 8000), false)
    assert.equal(await lib.insights(item, { allows: () => false }), null)
    assert.deepEqual(await readFile(path), await readFile('public/demo/2.mp4'))
    assert.ok(lib.scenes.configure('uninstall'))
    assert.equal((await details()).scenes, undefined)
    assert.ok(!lib.scenes.hasFrame(id, item.version, 8000))
    assert.ok(lib.scenes.configure('install'))
    assert.equal((await details()).scenes.state, 'complete')
    lib.scenes.configure('pause')
    await writeFile(path, 'replaced')
    await copyFile('public/demo/11.mp4', join(dir, 'new.mp4'))
    await lib.scan()
    assert.equal(await details(), null)
    assert.equal(lib.pluginBytes().scenes, 0)
    assert.equal(lib.scenes.status().counts.queued, 2)
    await unlink(path)
    await lib.scan()
    assert.equal(lib.scenes.status().counts.queued, 1)
    assert.ok(lib.scenes.configure('uninstall', true))
    assert.deepEqual(lib.scenes.status().counts, {})
  },
)

test('timeline merges coincident events before paging, supports seeking and does not leak disabled lanes', async (t) => {
  const { db, start } = await fixture(t)
  const { item } = await start()
  const { id, version } = item
  const store = new DatabaseSync(db)
  try {
    store.prepare("INSERT INTO plugin_installs VALUES('onepic.scenes',?)").run(sceneModel)
    store.prepare('INSERT INTO scene_jobs VALUES(?,?,?,16000,16000)').run(id, version, sceneModel)
    for (let i = 0; i < 16; i++) store.prepare('INSERT INTO scene_cuts VALUES(?,?)').run(id, i * 1000)
    store.prepare("INSERT INTO ocr_jobs VALUES(?,1,1,'test',500,16000)").run(id)
    for (const at of [500, 7000, 7500, 8000])
      store.prepare("INSERT INTO ocr_hits VALUES(?,?,?,'字',1,X'00')").run(id, at, at)
    const read = createInsights(store, { enabled: true })
    const page = (timelineAt, params = {}) =>
      read(item, { timelineAt, ...params }, undefined, undefined, true)
    const a = page(0)
    assert.deepEqual(a.timeline, { previous: null, next: 7000 })
    assert.equal(a.scenes.entries.length, 7)
    assert.equal(a.scenes.entries[6].endMs, 7000)
    assert.equal(a.text.entries[0].atMs, 500)
    assert.ok(a.scenes.entries[0].preview.includes(version))
    const b = page(a.timeline.next)
    assert.deepEqual(b.timeline, { previous: 0, next: 14000 })
    assert.equal(b.scenes.entries[0].atMs, b.text.entries[0].atMs)
    assert.equal(page(b.timeline.next).timeline.previous, 7000)
    assert.equal(page(7800).text.entries[0].atMs, 7500)
    assert.equal(page(0, { hideText: true }).text, undefined)
    assert.equal(page(0, { lane: 'scenes' }).timeline.next, 8000)
    assert.deepEqual(page(0, { lane: 'text' }).scenes.entries, [])
    assert.equal(page(0, { lane: 'text' }).timeline.next, null)
  } finally {
    store.close()
  }
})
