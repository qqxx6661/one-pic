// Run in the actual core container with the synthetic directory mounted read-only.
import { open, readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'
const { offlineOCR } = await import(pathToFileURL(resolve('server/offline-ocr.mjs')))
const { localInference } = await import(pathToFileURL(resolve('server/inference.mjs')))
const inference = localInference(process.env.ONEPIC_SOCKET)
const dir = process.argv[2]
const truth = JSON.parse(await readFile(dir + '/truth.json', 'utf8'))
const normalize = (s) => [...s.normalize('NFKC').replace(/\s/gu, '')]
function errors(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (const [i, c] of a.entries()) {
    const next = [i + 1]
    for (const [j, d] of b.entries())
      next.push(Math.min(row[j] + Number(c !== d), row[j + 1] + 1, next[j] + 1))
    row = next
  }
  return row[b.length]
}
const summary = {}
for (const [name, expected] of Object.entries(truth)) {
  const group = name.split('-')[0]
  const out = { name, expected }
  for (const mode of ['basic', 'enhanced']) {
    const handle = await open(dir + '/' + name)
    const file = { handle, size: (await handle.stat()).size, type: 'image/jpeg' }
    try {
      const stream = offlineOCR.run(
        handle.fd,
        0,
        new AbortController().signal,
        file,
        (fn) => fn(),
        mode === 'enhanced' ? inference : null,
      )
      for await (const e of stream) if ('text' in e) out[mode] = e.text
    } finally {
      await handle.close()
    }
    assert.equal(typeof out[mode], 'string')
    if (!expected) {
      assert.equal(out[mode], '')
      continue
    }
    const stats = (summary[group + '-' + mode] ??= {
      errors: 0,
      characters: 0,
      exact: 0,
      strict: 0,
      count: 0,
    })
    const a = normalize(expected),
      b = normalize(out[mode])
    const distance = errors(a, b)
    stats.errors += distance
    stats.characters += a.length
    stats.exact += Number(distance === 0)
    stats.count++
    stats.strict += Number(out[mode] === expected)
  }
  console.log(JSON.stringify(out))
}
for (const [key, s] of Object.entries(summary))
  console.log(key, JSON.stringify(s), 'CER', ((100 * s.errors) / s.characters).toFixed(2) + '%')
for (const group of ['zh', 'en', 'mixed']) {
  const s = summary[group + '-enhanced']
  assert.ok(s.count === 6 && s.errors / s.characters <= 0.12 && s.exact >= 3, group + ' OCR regression')
}
