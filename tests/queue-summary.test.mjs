import { test } from 'node:test'
import assert from 'node:assert/strict'
import { queueSummary, queueRows } from '../src/queueSummary.ts'

test('the queue badge distinguishes manual pause, missing inference, resource limits and individual pauses', () => {
  const index = { installed: true, configured: true, online: true, counts: { queued: 3, paused: 1 } }
  assert.equal(queueSummary(index).status, '排队中')
  assert.equal(queueSummary(index).pending, 4)
  assert.equal(queueSummary(index, 'disk').status, '等待资源')
  assert.equal(queueSummary({ ...index, online: false }).status, '等待推理服务')
  assert.equal(queueSummary({ ...index, online: false, suspended: true }, 'memory').status, '手动暂停')
  assert.equal(queueSummary({ ...index, configured: false }).status, '未配置推理')
  assert.equal(queueSummary({ ...index, counts: { paused: 1 } }).status, '有单项暂停')
})

test('totals include historical gaps and pauses, never double count failures or go negative on refresh', () => {
  const info = { engine: 'test', jobs: [], counts: { complete: 235, failed: 1 } }
  assert.deepEqual(queueSummary(info, 'disk', 283, true), {
    total: 283,
    complete: 235,
    failed: 1,
    pending: 47,
    unqueued: 47,
    status: '待入队',
    tone: 'quiet',
  })
  assert.equal(queueSummary(info, null, 234).pending, 0)
  const row = queueSummary(
    { ...info, counts: { ...info.counts, paused: 1, running: 1, queued: 20 } },
    null,
    283,
  )
  assert.equal(row.pending, 47)
  assert.equal(row.unqueued, 25)
  const text = { engine: 'test', jobs: [], counts: { complete: 4 } }
  assert.equal(queueSummary(text, 'disk').status, '空闲')
  assert.equal(queueSummary(text, 'memory', 4, true).status, '等待新内容')
  assert.equal(queueSummary({ ...text, counts: { running: 1 } }).status, '处理中')
  assert.equal(queueSummary(info).status, '有失败项')
})
test('both queue displays follow the same plugin order and eligible library counts', () => {
  const policy = { order: ['onepic.video', 'onepic.ocr', 'onepic.vision'], automatic: true }
  const ocr = { status: { engine: 'test', photos: true, policy, counts: { complete: 235, failed: 1 } } }
  const status = { installed: true, online: true, configured: true, counts: { complete: 223 } }
  const ai = { status, clips: { video: true, status: { ...status, counts: { complete: 60, failed: 1 } } } }
  const rows = () =>
    queueRows(ocr, ai, 223, 61).map(({ key, total, complete, pending, failed }) => [
      key,
      total,
      complete,
      pending,
      failed,
    ])
  assert.deepEqual(rows(), [
    ['video', 61, 60, 0, 1],
    ['text', 284, 235, 48, 1],
    ['photo', 223, 223, 0, 0],
  ])
  ocr.status = { engine: 'legacy', photos: false, policy }
  ai.clips.status.installed = false
  assert.deepEqual(rows(), [
    ['text', 61, 0, 61, 0],
    ['photo', 223, 223, 0, 0],
  ])
  assert.equal(queueRows(ocr, ai, 0, 0)[0].total, 0)
})
