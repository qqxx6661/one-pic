// Run in the release container. Measure process starts using the service's
// own meters, not a wall-clock throughput threshold specific to one machine.
import assert from 'node:assert/strict'
import { setTimeout as pause } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
const { library } = await import(pathToFileURL(resolve('server/library.mjs')))
const { localInference } = await import(pathToFileURL(resolve('server/inference.mjs')))
const { offlineOCR } = await import(pathToFileURL(resolve('server/offline-ocr.mjs')))
const service = localInference(process.env.ONEPIC_SOCKET)
const starts = new Set()
let calls = 0
const ai = {
  status: service.status,
  async run(kind, ...args) {
    const result = await service.run(kind, ...args)
    const meter = (await service.status())[kind === 'ocr' ? 'enhanced' : 'vision']
    assert.ok(meter.startedAt)
    starts.add(kind + '-' + meter.startedAt)
    calls++
    return result
  },
}
const lib = await library(process.argv[2], ':memory:', offlineOCR, 0, undefined, true, ai)
try {
  assert.equal((await lib.scan()).length, 6)
  assert(lib.ocr.configure('install') && lib.ocr.setEnhanced(true) && lib.vision.configure('install'))
  const start = performance.now()
  await lib.batch({ action: 'start', kind: 'photo', scope: 'all', auto: false })
  await lib.visionBatch({ action: 'start', scope: 'all' })
  while (true) {
    const ocr = lib.ocr.status([])
    const vision = lib.vision.status()
    if (ocr.counts.complete === 6 && vision.counts.complete === 6) break
    assert(!ocr.counts.failed && !vision.counts.failed && performance.now() - start < 180000)
    await pause(50)
  }
  assert.equal(calls, 12)
  assert.ok(lib.pluginBytes().ocr > 0)
  assert.equal(lib.pluginBytes().vision, 6 * 768 * 4)
  console.log(
    'Mixed queues',
    JSON.stringify({ calls, starts: starts.size, seconds: +((performance.now() - start) / 1000).toFixed(2) }),
  )
  // A very busy runner can also hit the 15-second fairness limit.
  assert.ok(starts.size <= 6)
} finally {
  lib.close()
}
