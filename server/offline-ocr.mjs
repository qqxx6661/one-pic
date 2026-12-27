import { trackWorker } from './resources.mjs'
import { open } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { renderFrame } from './preview-worker.mjs'

// Tesseract emits one TSV row per word. Keep punctuation and leading zeroes,
// but remove the layout spaces commonly inserted between Chinese characters.
function parseWords(tsv) {
  const lines = new Map()
  let score = 0,
    count = 0
  for (const line of tsv.split('\n')) {
    const fields = line.split('\t')
    if (fields[0] !== '5') continue
    const confidence = Number(fields[10])
    const word = fields.slice(11).join(' ').trim()
    if (!word || !Number.isFinite(confidence) || confidence < 55 || confidence > 100) continue
    const key = fields.slice(1, 5).join('/')
    const current = lines.get(key) ?? []
    current.push(word)
    lines.set(key, current)
    score += confidence
    count++
  }
  const text = Array.from(lines.values(), (words) =>
    words.join(' ').replace(/(\p{Script=Han}) +(?=\p{Script=Han})/gu, '$1'),
  )
    .filter((line) => /[\p{L}\p{N}]/u.test(line))
    .join('\n')
    .slice(0, 8192)
  return { text, confidence: count ? score / (100 * count) : 0 }
}

// Only the decoded, size-limited frame goes to the worker, via stdin.
async function recognize(jpeg, signal) {
  signal.throwIfAborted()
  const child = spawn(
    '/bin/sh',
    [
      '-c',
      'ulimit -s 2048 && ulimit -d 98304 && exec nice -n 15 tesseract stdin stdout -l chi_sim+eng --psm 6 --dpi 150 -c tessedit_create_tsv=1',
    ],
    {
      stdio: ['pipe', 'pipe', 'ignore'],
      env: { PATH: process.env.PATH, OMP_THREAD_LIMIT: '1', OMP_NUM_THREADS: '1', MALLOC_ARENA_MAX: '1' },
    },
  )
  trackWorker(child, 'ocr')
  const stop = () => child.kill('SIGKILL')
  signal.addEventListener('abort', stop, { once: true })
  const timer = setTimeout(stop, 20000)
  const chunks = []
  let size = 0
  try {
    child.stdin.on('error', stop)
    child.stdout.on('data', (chunk) => {
      size += chunk.length
      if (size > 512 * 1024) stop()
      else chunks.push(chunk)
    })
    const done = new Promise((resolve) => {
      child.once('error', () => resolve(false))
      child.once('close', (code) => resolve(code === 0))
    })
    child.stdin.end(jpeg)
    if (!(await done) || size > 512 * 1024 || signal.aborted) throw Error('Offline recognition failed')
    const output = Buffer.concat(chunks).toString('utf8')
    if (!output.startsWith('level\t')) throw Error('Invalid recognition format')
    return parseWords(output)
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', stop)
  }
}

// FFmpeg advances the inherited descriptor. Reopen the pinned Linux file
// for each seek, never the mutable library pathname.
async function sample(file, signal, atMs, kind = 'text') {
  signal.throwIfAborted()
  const handle =
    process.platform !== 'linux'
      ? (await file.reopen())?.handle
      : await open('/proc/self/fd/' + file.handle.fd, 'r')
  if (!handle) throw Error('Media changed')
  try {
    return await renderFrame({ ...file, handle }, signal, kind, atMs)
  } finally {
    await handle.close()
  }
}

export const offlineOCR = {
  id: 'onepic.tesseract-fast-zh-en-v1',
  bundled: true,
  photos: true,
  stepMs: 2000,
  adaptive: true,
  async *run(_fd, done, signal, file, schedule, inference) {
    const kind = inference ? 'enhanced' : 'text'
    const video = file.type.startsWith('video/')
    let durationMs
    for (let atMs = done * this.stepMs; durationMs === undefined || atMs < durationMs; atMs += this.stepMs) {
      // Release the shared permit between frames. A resumed clip still
      // verifies its duration from the first frame before continuing.
      const event = await schedule(async () => {
        signal.throwIfAborted()
        let frame
        if (durationMs === undefined) {
          frame = await sample(file, signal, 0, kind)
          if (!frame || (video && !frame.seconds)) throw Error('Unsupported media')
          durationMs = video ? Math.round(frame.seconds * 1000) : 1
          if (atMs >= durationMs) return
        }
        if (atMs) frame = await sample(file, signal, atMs, kind)
        if (atMs && frame?.eof) return { eof: true }
        if (!frame || frame.eof) throw Error('Missing frame')
        const result = inference
          ? await inference.run('ocr', frame.jpeg, signal)
          : await (this.recognize ?? recognize)(frame.jpeg, signal)
        let preview
        if (result.text) {
          if (video) {
            const thumb = frame.jpeg.length > 60000 ? await sample(file, signal, atMs, 'sample') : frame
            if (!thumb || thumb.eof) throw Error('Missing OCR preview')
            preview = thumb.jpeg.toString('base64')
          } else {
            // Static photos reuse their regular thumbnail instead of duplicating
            // another JPEG BLOB inside library.sqlite.
            preview = ''
          }
        }
        return { atMs, ...result, preview }
      })
      if (atMs === done * this.stepMs) yield { durationMs }
      if (event?.eof) {
        yield { eof: true }
        break
      }
      if (event) yield event
    }
  },
}
