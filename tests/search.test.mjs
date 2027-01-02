import { test } from 'node:test'
import assert from 'node:assert/strict'
import { samples, search, modeList, initialFeatures as flags } from '../src/library.ts'

test('text results point to specific scene times, separate from visual labels', () => {
  const hits = search(samples, '海边', '文字', flags)
  assert.deepEqual(
    hits.map((h) => [h.item.id, h.scene.at]),
    [['s2', 8]],
  )
  assert.ok(search(samples, '海边', '画面', flags).some((h) => h.scene?.at === 4))
  assert.equal(search(samples, '渔船', '文字', flags)[0].scene.at, 12)
  assert.equal(search(samples, '渔船', '文字', { ...flags, ocr: false }).length, 0)
  assert.equal(search(samples, '渔船', '文字', { ...flags, scenes: false }).length, 0)
  assert.equal(search(samples, '渔船', '画面', { ...flags, vision: false }).length, 0)
})

test('video scene search requires matching the terms in the same segment', () => {
  assert.equal(search(samples, '冲浪 夕阳', '画面', flags).length, 0)
  assert.equal(search(samples, '海边 冲浪', '画面', flags).length, 1)
})
test('imports surface filename matches only', () => {
  const personal = [{ id: 'example', title: '海边.JPG', video: false, origin: 'browser' }]
  assert.equal(search(personal, '海边', '全部', flags)[0].channel, '文件名')
  assert.equal(search(personal, '海边', '画面', flags).length, 0)
  assert.equal(search(personal, '海边', '文字', flags).length, 0)
})
test('super search exposes album filter mode and demo samples include synthetic map coordinates', () => {
  assert.ok(modeList.includes('相册'))
  assert.equal(samples.every((s) => typeof s.gps?.lat === 'number' && typeof s.gps?.lon === 'number'), true)
})
