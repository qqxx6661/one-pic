import { test } from 'node:test'
import assert from 'node:assert/strict'
import { queueSummary } from '../src/queueSummary.ts'

test('the queue badge distinguishes manual pause, missing inference, resource limits and individual pauses', () => {
  const index = { installed: true, configured: true, online: true, counts: { queued: 3, paused: 1 } }
  assert.equal(queueSummary(index).status, '排队中')
  assert.match(queueSummary(index).summary, /剩余 3 · 单项暂停 1/)
  assert.equal(queueSummary(index, 'disk').status, '等待资源')
  assert.equal(queueSummary({ ...index, online: false }).status, '等待推理服务')
  assert.equal(queueSummary({ ...index, online: false, suspended: true }, 'memory').status, '手动暂停')
  assert.equal(queueSummary({ ...index, configured: false }).status, '未配置推理')
  assert.equal(queueSummary({ ...index, counts: { paused: 1 } }).status, '有单项暂停')
})

test('an empty queue can still be watching a folder and does not inherit a hold from another plugin', () => {
  const text = { engine: 'test', jobs: [], counts: { complete: 4 } }
  assert.equal(queueSummary(text, 'disk').status, '空闲')
  const watching = queueSummary({ ...text, automatic: { scope: 'all' } }, 'memory')
  assert.equal(watching.status, '等待新内容')
  assert.match(watching.summary, /已完成 4 · 剩余 0 · 自动加入/)
  assert.equal(queueSummary({ ...text, counts: { running: 1 } }).status, '处理中')
  assert.equal(queueSummary({ ...text, counts: { failed: 1 } }).status, '有失败项')
})
