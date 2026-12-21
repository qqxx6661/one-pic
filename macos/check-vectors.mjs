// Print scores for synthetic public fixtures only. Never installed in the .app.
import { renderFrame } from '../server/preview-worker.mjs'
import { encoder } from './runtime/model.mjs'
import { open } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

const root = process.argv[2] || 'dist-mac/OnePic-SigLIP'
const frames = []
for (const ms of [0, 5000, 10000, 15000, 10000]) {
  const handle = await open('public/demo/2.mp4')
  try {
    const frame = await renderFrame(
      { handle, size: (await handle.stat()).size, type: 'video/mp4' },
      new AbortController().signal,
      'videoVision',
      ms,
    )
    frames.push(frame.jpeg)
  } finally {
    await handle.close()
  }
}
assert.ok(frames.pop().equals(frames[2]), 'FFmpeg returned different pixels for the same video timestamp')
console.log(
  'Video sample fingerprints',
  frames.map((f) => createHash('sha256').update(f).digest('hex').slice(0, 10)).join(' '),
)
const queries = [
  ['旅行', null],
  ['绿色的火车在海边行驶', 10000],
  ['落日下的渔船', 15000],
  ['a green train', 10000],
  ['sunset', 15000],
]
const images = await encoder(root, 'vision')
const vectors = []
for (const jpeg of frames) vectors.push(await images.run(jpeg))
await images.close()
const text = await encoder(root, 'text')
try {
  for (const [query, expected] of queries) {
    const v = await text.run(Buffer.from(query))
    const scores = vectors.map((x) => x.reduce((s, a, i) => s + v[i] * a, 0))
    console.log('Frame scores', query, scores.map((score) => score.toFixed(4)).join(' '))
    const best = Math.max(...scores)
    assert.ok(best >= 0.035, 'No matching video frame for ' + query)
    if (expected !== null) assert.equal(scores.indexOf(best) * 5000, expected, query)
  }
} finally {
  await text.close()
}
