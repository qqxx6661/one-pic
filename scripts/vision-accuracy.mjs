// Search an untagged mix of 18 demo WebPs and OCR test cards by pixels alone.
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
const { library } = await import(pathToFileURL(resolve('server/library.mjs')))
const { localInference } = await import(pathToFileURL(resolve('server/inference.mjs')))
const ai = localInference(process.env.ONEPIC_SOCKET)
const catalog = await library(process.argv[2], ':memory:', undefined, 0, undefined, true, ai)
const queries = [
  ['一只狗', [6]],
  ['a dog', [6]],
  ['帐篷', [10, 17]],
  ['a tent', [10, 17]],
  ['海边的火车', [0]],
  ['a train', [0]],
  ['蓝色的花', [3]],
  ['blue flowers', [3]],
  ['咖啡', [1]],
  ['coffee', [1]],
  ['公路', [14]],
  ['a winding road', [14]],
]
try {
  const files = await catalog.scan()
  const count = files.length
  assert.equal(files.filter((f) => f.title.endsWith('.webp')).length, 18)
  const { vision } = catalog
  assert.ok(vision.configure('install'))
  assert.deepEqual(vision.batch({ scope: 'all', action: 'start' }), { added: count })
  const deadline = Date.now() + 180000
  while (vision.status().counts.complete !== count) {
    assert.ok(
      !vision.status().counts.failed && !vision.status().suspended && Date.now() < deadline,
      JSON.stringify(vision.status()),
    )
    await wait(200)
  }
  assert.equal(catalog.pluginBytes().vision, count * 768 * 4)
  let first = 0,
    topThree = 0
  for (const [query, expected] of queries) {
    const hits = await vision.search(query, new AbortController().signal)
    if (query === '一只狗' || query === '蓝色的花')
      assert.deepEqual(
        hits.map((hit) => catalog.describe(hit.id).title).filter((name) => !name.endsWith('.webp')),
        [],
        query + ' matched OCR cards',
      )
    const ids = hits.slice(0, 3).map((hit) => parseInt(catalog.describe(hit.id).title, 10))
    console.log(query, ids)
    first += Number(expected.includes(ids[0]))
    topThree += Number(ids.some((id) => expected.includes(id)))
  }
  console.log('Semantic search', JSON.stringify({ first, topThree, total: queries.length, count }))
  assert.ok(first >= 8 && topThree >= 10)
  // No related subjects in the travel demo. A nearest-neighbor list alone
  // would always return every photo, even when there isn't a single match.
  const negatives = [
    '潜水员和鲨鱼在珊瑚礁里游泳',
    'an astronaut walking on the moon',
    '一匹白马',
    'a red piano',
    '大熊猫吃竹子',
    'the Eiffel tower',
    '冰球比赛',
    'a zebra in a field',
    '一只在冰上行走的企鹅',
    'a helicopter over a stadium',
    '一辆黄色的校车',
    'a violin in a concert hall',
  ]
  let empty = 0
  for (const query of negatives) {
    const hits = await vision.search(query, new AbortController().signal)
    console.log(query, hits.length)
    if (query === negatives[0] || query === negatives[1]) assert.equal(hits.length, 0)
    if (!hits.length) empty++
  }
  console.log('Semantic search negatives', JSON.stringify({ empty, total: negatives.length }))
  assert.ok(empty >= 10)
  console.log('Inference meters', JSON.stringify(await ai.status()))
} finally {
  catalog.close()
}
