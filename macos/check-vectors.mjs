// Print scores for synthetic public fixtures only. Never installed in the .app.
import { renderFrame } from '../server/preview-worker.mjs'
import { encoder } from './runtime/model.mjs'
import { open } from 'node:fs/promises'
import { createHash } from 'node:crypto'

const root = process.argv[2] || 'dist-mac/OnePic-SigLIP'
const frames = []
for (const ms of [0, 5000, 10000, 15000]) {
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
console.log(
  'Video sample fingerprints',
  frames.map((f) => createHash('sha256').update(f).digest('hex').slice(0, 10)).join(' '),
)
const queries = ['旅行', '绿色的火车在海边行驶', '落日下的渔船', 'a green train', 'sunset']
const images = await encoder(root, 'vision')
const vectors = []
for (const jpeg of frames) vectors.push(await images.run(jpeg))
await images.close()
const text = await encoder(root, 'text')
for (const query of queries) {
  const v = await text.run(Buffer.from(query))
  console.log(
    'Frame scores',
    query,
    vectors.map((x) => x.reduce((s, a, i) => s + v[i] * a, 0).toFixed(4)).join(' '),
  )
}
await text.close()
