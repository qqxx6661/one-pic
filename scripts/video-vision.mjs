// Build a local two-scene fixture from the same public samples as the photo tests.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as wait } from 'node:timers/promises'
const { library } = await import(pathToFileURL(resolve('server/library.mjs')))
const { localInference } = await import(pathToFileURL(resolve('server/inference.mjs')))
const directory = await mkdtemp(join(process.env.ONEPIC_DATA ?? tmpdir(), 'test-video-'))
let catalog
try {
  const scene = (n) => ['-loop', '1', '-framerate', '5', '-t', '6', '-i', join(process.argv[2], n + '.webp')]
  execFileSync('ffmpeg', [
    '-nostdin',
    '-v',
    'error',
    ...scene(0),
    ...scene(6),
    '-filter_complex',
    '[0:v]scale=640:480,setsar=1[a];[1:v]scale=640:480,setsar=1[b];[a][b]concat=n=2:v=1:a=0[v]',
    '-map',
    '[v]',
    '-pix_fmt',
    'yuv420p',
    '-threads',
    '1',
    '-c:v',
    'libx264',
    join(directory, 'sample.mp4'),
  ])
  const ai = localInference(process.env.ONEPIC_SOCKET)
  catalog = await library(directory, ':memory:', undefined, 0, undefined, true, ai)
  const [movie] = await catalog.scan()
  const { video } = catalog.vision
  assert.ok(video.configure('install'))
  assert.deepEqual(video.batch({ action: 'start', scope: 'all', priority: true }), {
    added: 1,
    prioritized: 1,
  })
  const deadline = Date.now() + 90000
  while (!video.status().counts.complete) {
    assert.ok(!video.status().counts.failed && Date.now() < deadline, JSON.stringify(video.status()))
    await wait(100)
  }
  assert.equal(catalog.pluginBytes().video, 3 * 768 * 4)
  const { vision } = await catalog.insights(movie)
  assert.deepEqual(
    vision.entries.map((f) => f.atMs),
    [0, 5000, 10000],
  )
  console.log('Video label suggestions', vision.entries)
  assert.ok(vision.entries[0].labels.includes('火车'))
  assert.ok(vision.entries[2].labels.includes('狗'))
  const meters = await ai.status()
  assert.ok(meters.video.calls >= 3 && meters.video.busyMs > 0)
  assert.equal(meters.vision.rss, 0)
  for (const query of ['一只狗', 'a dog']) {
    const hits = await catalog.vision.search(query, new AbortController().signal)
    assert.deepEqual(
      hits.map((hit) => hit.atMs),
      [10000],
    )
    console.log('Semantic search video', query, hits[0].atMs, 'ms')
  }
} finally {
  catalog?.close()
  await rm(directory, { recursive: true, force: true })
}
