import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { parseReport, sampleHashes } from '../src/colabReport.ts'

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
const raw = read('../src/colab-example.json')
test('the example uses reviewed fixtures and contains a timed OCR match', () => {
  const manifest = read('../scripts/demo.sha256')
  for (const [id, sha] of Object.entries(sampleHashes)) assert.ok(manifest.includes(sha + '  ' + id + '.mp4'))
  const result = parseReport(raw)
  assert.equal(result.exact, 16)
  assert.deepEqual(result.text.find((t) => t.text.includes('海边')).points, [{ clip: '2', atMs: 8000 }])
})
test('reject wrong hashes, non-sample IDs, unbounded timestamps and malformed results', () => {
  const rejects = (edit) => {
    const data = JSON.parse(raw)
    edit(data)
    assert.throws(() => parseReport(JSON.stringify(data)))
  }
  rejects((d) => (d.schema = 'v2'))
  rejects((d) => (d.samples['2'] = 'modified'))
  rejects((d) => (d.ocr['../not-public'] = []))
  rejects((d) => (d.ocr['2'][0].atMs = 16000))
  rejects((d) => (d.ocr['2'][0].text = { html: 'unsafe' }))
  rejects((d) => (d.search = [{ query: 'a', hits: [{ clip: 'https://invalid.example', atMs: 0 }] }]))
  rejects((d) => (d.summaries = { 5: { text: 'example', evidenceMs: [2000, 6000, 6000, 14000] } }))
  assert.throws(() => parseReport(' '.repeat(65537) + raw))
})
test('partial and untrusted reports cannot supply media URLs or modify the public sample data', () => {
  const data = JSON.parse(raw)
  data.errors = { search: 'RuntimeError' }
  delete data.search
  data.metrics.top1 = data.metrics.queries = 0
  data.ocr['2'][0].url = 'https://invalid.example'
  const checked = parseReport(JSON.stringify(data))
  assert.equal(checked.incomplete, true)
  assert.equal(checked.vision.length, 0)
  assert.ok(!JSON.stringify(checked).includes('invalid.example'))
  assert.equal(parseReport(raw).incomplete, false)
})

test('the summarizer exposes each evidence caption independently from its video overview', () => {
  const data = JSON.parse(raw)
  const captions = ['开头', '片段二', '片段三', '结尾']
  data.summaries = { 11: { text: '段落概述', evidenceMs: [2000, 6000, 10000, 14000], captions } }
  data.metrics.summaries = 1
  const [summary] = parseReport(JSON.stringify(data)).summaries
  assert.equal(summary.text, '段落概述')
  assert.deepEqual(summary.points.at(-1), { clip: '11', atMs: 14000, caption: '结尾' })
  data.summaries['11'].captions.pop()
  assert.throws(() => parseReport(JSON.stringify(data)))
})
