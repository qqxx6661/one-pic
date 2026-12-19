import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { setImmediate as tick } from 'node:timers/promises'
import { builtin, trendRecorder } from '../server/utilities.mjs'

test('trends are opt-in, bounded, volatile and independent of the saved installation flag', async (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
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
  const record = () => trendRecorder(builtin(db, 'onepic.trends'), report, timer)
  const trends = record()
  assert.equal(trends.samples(), undefined)
  assert.equal(count, 0)
  trends.set(true)
  trends.set(true)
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
  restarted.set(false)
  assert.equal(restarted.samples(), undefined)
  assert.equal(record().samples(), undefined)
})

test('uninstall during a pending sample cannot resurrect a timer or inject an old sample', async (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const gate = Promise.withResolvers()
  let timers = 0
  const trends = trendRecorder(
    builtin(db, 'onepic.trends'),
    () => gate.promise,
    () => {
      timers++
    },
  )
  trends.set(true)
  trends.set(false)
  gate.resolve({ host: {}, container: {} })
  await tick()
  assert.equal(timers, 0)
  trends.set(true)
  await tick()
  assert.equal(timers, 1)
  assert.equal(trends.samples().length, 1)
  assert.equal(trends.samples()[0].memory, null)
  assert.equal(trends.samples()[0].disk, null)
  trends.close()
})
