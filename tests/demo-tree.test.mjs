import { test } from 'node:test'
import assert from 'node:assert/strict'
import { arrange, exampleTrees, plan } from '../src/demoTree.ts'
import { createDemo } from '../src/demo.ts'
import { samples } from '../src/library.ts'

function check(report, expected) {
  const ids = [...report.albums.values()].flat().concat(report.inbox)
  assert.equal(ids.length, report.total)
  assert.deepEqual(ids.sort(), expected.sort())
  assert.equal(new Set(ids).size, ids.length)
}

test('nested album boundaries override inheritance, pending can be overridden again', () => {
  const { roles, files } = exampleTrees()[0]
  const nested = '海边日记/街角散步'
  const initial = plan(roles, files)
  assert.deepEqual(initial.albums.get('海边日记'), ['s7', 's8'])
  assert.equal(initial.rows.get('海边日记').ids.length, 5)
  assert.equal(initial.albums.get(nested).length, 3)
  const merged = plan({ ...roles, [nested]: 'inherit' }, files)
  assert.equal(merged.albums.get('海边日记').length, 5)
  const result = plan({ ...roles, [nested]: 'inbox', [files.s3]: 'album' }, files)
  assert.deepEqual(result.albums.get(files.s3), ['s3'])
  assert.equal(result.rows.get(nested).pending, 2)
  assert.equal(result.inbox.length, 6)
  check(result, Object.keys(files))
})

test('all bulk plans partition every file once, including loose originals at the root', () => {
  const { roles, files } = exampleTrees()[1]
  const initial = plan(roles, files)
  const preset = (key) => plan(arrange(roles, initial, initial.roots, key), files)
  assert.deepEqual(preset('children').inbox, ['s16'])
  assert.equal(preset('whole').albums.get('').length, 9)
  assert.deepEqual(preset('auto').albums.get(''), ['s16'])
  assert.equal(preset('auto').albums.has('意大利'), false)
  assert.equal(preset('auto').albums.size, 5)
  assert.equal(preset('inbox').inbox.length, 9)
  for (const key of ['whole', 'children', 'auto', 'inbox']) check(preset(key), Object.keys(files))
  assert.deepEqual(roles, exampleTrees()[1].roles)
})

test('selected branches exclude siblings and parents, changes do not escape their scope', () => {
  const { roles, files } = exampleTrees()[0]
  const scope = ['海边日记/江之岛', '手机备份/小满的 iPhone']
  const view = plan(roles, files, scope)
  assert.deepEqual(view.albums.size, 0)
  check(view, ['s0', 's5', 's8'])
  const next = arrange(roles, view, scope, 'whole')
  assert.equal(plan(next, files, scope).albums.size, 2)
  assert.equal(next['手机备份/小林的安卓手机'], 'inherit')
  assert.equal(next['海边日记'], 'album')
  assert.equal(next['手机备份'], 'inbox')
})

test('read-only album assignments preserve paths and permissions, including nested locks', () => {
  const demo = createDemo(samples)
  const before = demo.items()
  const tree = demo.trees[0]
  const data = demo.folderPlan('0')
  tree.roles = arrange(tree.roles, data, data.roots, 'whole')
  assert.deepEqual(demo.items(), before)
  assert.equal(demo.layout().groups.s0, '0/')
  assert.equal(demo.layout().albums.find((a) => a.id === '0/').writable, false)
  tree.locked.add('海边日记')
  demo.bind('0', demo.folders[0].selection, 'rw')
  assert.equal(demo.items().find((m) => m.id === 's3').writable, false)
  assert.equal(demo.items().find((m) => m.id === 's0').writable, true)
  demo.trash('s0', true)
  assert.equal(demo.folderPlan('0').total, 8)
  assert.equal(demo.layout().groups.s0, undefined)
  demo.trash('s0', false)
  assert.equal(demo.layout().groups.s0, '0/')
  assert.equal(createDemo(samples).layout().pending.length, 4)
})

test('bulk changes in a focused subtree leave its ancestors and all siblings alone', () => {
  const { roles, files } = exampleTrees()[0]
  const nested = '海边日记/街角散步'
  const next = arrange(roles, plan(roles, files), [nested], 'inbox')
  const report = plan(next, files)
  assert.deepEqual(report.albums.get('海边日记'), ['s7', 's8'])
  assert.equal(report.rows.get(nested).pending, 3)
  assert.equal(report.rows.get('手机备份').pending, 4)
  assert.equal(next['手机备份'], roles['手机备份'])
  check(report, Object.keys(files))
})
