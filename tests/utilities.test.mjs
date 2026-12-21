import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import { trendRecorder } from '../server/resources.mjs'

test('resource history starts automatically, is bounded and restarts empty', async () => {
  let next,
    count = 0
  const timer = (fn, ms) => {
    assert.equal(ms, 5000)
    next = fn
  }
  const report = async () => ({
    host: { cpu: 0.42, cores: 4, memory: { used: 100, total: 400 } },
    container: { cores: 2, cpu: ++count / 200, memory: { used: 3, total: 5 } },
    disk: { used: 10, total: 20 },
  })
  const record = () => trendRecorder(report, timer)
  const trends = record()
  assert.equal(trends.set, undefined)
  await tick()
  assert.equal(count, 1)
  for (let i = 0; i < 124; i++) await next()
  const points = trends.samples()
  assert.equal(points.length, 120)
  assert.equal(points[0].cpu, 6 / 200)
  const { time, ...last } = points.at(-1)
  assert.ok(time > 0)
  assert.deepEqual(last, { cpu: 125 / 200, memory: 0.6, hostCpu: 0.42, hostMemory: 0.25, disk: 0.5 })
  trends.close()
  const restarted = record()
  await tick()
  assert.equal(restarted.samples().length, 1)
  restarted.close()
  assert.deepEqual(restarted.samples(), [])
})

test('closing during a pending sample cannot resurrect the recording timer', async () => {
  const gate = Promise.withResolvers()
  let timers = 0
  const trends = trendRecorder(
    () => gate.promise,
    () => {
      timers++
    },
  )
  trends.close()
  gate.resolve({ host: {}, container: {} })
  await tick()
  assert.equal(timers, 0)
  assert.deepEqual(trends.samples(), [])
})

test('missing counters remain unknown', async () => {
  const trends = trendRecorder(async () => ({ host: {}, container: {} }))
  await tick()
  assert.equal(trends.samples().length, 1)
  assert.equal(trends.samples()[0].memory, null)
  assert.equal(trends.samples()[0].disk, null)
  trends.close()
})
