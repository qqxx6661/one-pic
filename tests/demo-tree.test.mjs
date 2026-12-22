import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  absolutePath,
  arrange,
  flatDirectories,
  flatRoles,
  mixedOverflow,
  exampleTrees,
  folderKind,
  plan,
} from '../src/demoTree.ts'
import { createDemo } from '../src/demo.ts'
import { samples } from '../src/library.ts'

function check(report, expected) {
  const ids = [...report.albums.values()].flat().concat(report.inbox)
  assert.equal(ids.length, report.total)
  assert.deepEqual(ids.sort(), expected.sort())
  assert.equal(new Set(ids).size, ids.length)
}

test('flat choices assign just the current directory, including below other albums', () => {
  const { roles, files } = exampleTrees()[0]
  const nested = '海边日记/街角散步'
  const initial = plan(roles, files)
  assert.deepEqual(initial.albums.get('海边日记'), ['s7'])
  assert.equal(initial.rows.get('海边日记').ids.length, 5)
  assert.deepEqual(initial.albums.get(nested), ['s1'])
  const result = plan({ ...roles, [nested]: 'inbox' }, files)
  assert.deepEqual(result.albums.get(files.s3), ['s3'])
  assert.deepEqual(result.albums.get(files.s6), ['s6'])
  assert.equal(result.inbox.length, 5)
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
  assert.deepEqual([...view.albums.keys()], ['海边日记/江之岛'])
  check(view, ['s0', 's5', 's8'])
  const next = arrange(roles, view, scope, 'whole')
  assert.equal(plan(next, files, scope).albums.size, 2)
  assert.equal(next['手机备份/小林的安卓手机'], 'inbox')
  assert.equal(next['海边日记'], 'album')
  assert.equal(next['手机备份'], 'inbox')
})

test('read-only album assignments preserve paths and permissions, including nested locks', () => {
  const demo = createDemo(samples)
  const tree = demo.trees[0]
  const data = demo.folderPlan('0')
  const before = demo.items().map((m) => m.relativeName)
  demo.bind('0', demo.folders[0].selection, 'ro', arrange(tree.roles, data, data.roots, 'whole'))
  assert.deepEqual(
    demo.items().map((m) => m.relativeName),
    before,
  )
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
  assert.equal(createDemo(samples).folderPlan('0').inbox.length, 4)
})

test('bulk changes in a focused subtree leave its ancestors and all siblings alone', () => {
  const { roles, files } = exampleTrees()[0]
  const nested = '海边日记/街角散步'
  const next = arrange(roles, plan(roles, files), [nested], 'inbox')
  const report = plan(next, files)
  assert.deepEqual(report.albums.get('海边日记'), ['s7'])
  assert.deepEqual(report.albums.get('海边日记/江之岛'), ['s8'])
  assert.equal(report.rows.get(nested).pending, 3)
  assert.equal(report.rows.get('手机备份').pending, 4)
  assert.equal(next['手机备份'], roles['手机备份'])
  check(report, Object.keys(files))
})

test('folder list describes the mapping, not present-day occupancy or write access', () => {
  const demo = createDemo(samples)
  const kind = (id) => folderKind(demo.folderPlan(id))
  assert.deepEqual(['0', '1', '2'].map(kind), ['mixed', 'whole', 'inbox'])
  assert.equal(demo.layout().pending.length, 8)
  const tree = demo.trees[1]
  tree.roles['空目录'] = 'inbox'
  assert.equal(kind('1'), 'mixed')
  assert.equal(demo.folderPlan('1').inbox.length, 0)
  tree.roles['空目录'] = 'inherit'
  demo.bind('1', demo.folders[1].selection, 'rw')
  assert.equal(kind('1'), 'whole')
  assert.throws(() => demo.bind('1', demo.browse('1', '').entries, 'ro'), /待整理/)
  demo.bind('1', demo.browse('1', '').entries, 'rw')
  assert.equal(kind('1'), 'inbox')
})

test('sample album names are independent from paths and read-only media stay protected', () => {
  const demo = createDemo(samples)
  const card = demo.folders.find((f) => f.id === '3')
  assert.throws(() => demo.bind('3', [demo.browse('3', '').current], 'rw'), /仅可读取/)
  assert.equal(card.mode, null)
  demo.bind('3', [demo.browse('3', '').current], 'ro')
  const before = demo.items()
  const tree = demo.trees[3]
  tree.roles = arrange(tree.roles, demo.folderPlan('3'), [''], 'whole')
  tree.labels.set('', '沿海旅行')
  const album = demo.layout().albums.find((a) => a.mount === '3')
  assert.equal(album.name, '沿海旅行')
  assert.equal(album.writable, false)
  assert.equal(demo.layout().groups['s7-copy'], album.id)
  assert.deepEqual(demo.items(), before)
  assert.equal(card.name, '相机存储卡')
  assert.equal(card.containerPath, '/photos/camera')
})

test('mixed wizard preview leaves unmounted files private until confirmation', () => {
  const demo = createDemo(samples)
  const files = demo.folderFiles('4')
  const roles = { ...demo.trees[4].roles, 海边: 'album', '海边/花园': 'inbox' }
  const preview = plan(roles, files)
  assert.equal(preview.albums.get('海边').length, 2)
  assert.equal(preview.inbox.length, 5)
  assert.equal(demo.folderPlan('4').total, 0)
  assert.equal(demo.items().length, 22)
  demo.trees[4].roles = roles
  demo.bind('4', [demo.browse('4', '').current], 'rw')
  check(demo.folderPlan('4'), Object.keys(files))
  assert.equal(demo.items().length, 29)
  for (const id of Object.keys(files)) {
    assert.ok(demo.run('media/insights', { id }).text)
    assert.ok(samples.some((item) => item.poster === demo.poster(id)))
  }
  assert.equal(demo.layout().pending.length, 13)
})

test('all pending and partially filed folders stay writable, including nested and restored originals', () => {
  const demo = createDemo(samples)
  const root = demo.folders[0]
  const tree = demo.trees[0]
  const before = structuredClone(root)
  const roles = { ...tree.roles }
  assert.equal(demo.folders[2].mode, 'rw')
  assert.equal(root.mode, 'rw')
  assert.equal(demo.hasPending('0', '手机备份'), true)
  assert.equal(demo.hasPending('0', '海边日记'), false)
  assert.throws(() => demo.bind('2', demo.folders[2].selection, 'ro'), /待整理/)
  assert.throws(() => demo.bind('0', root.selection, 'ro'), /待整理/)
  assert.deepEqual(root, before)
  const next = { ...roles, 海边日记: 'inbox' }
  tree.locked.add('海边日记')
  assert.throws(() => demo.bind('0', root.selection, 'rw', next), /只读子目录/)
  assert.deepEqual(tree.roles, roles)
  for (const id of demo.folderPlan('0').inbox) demo.trash(id, true)
  assert.throws(() => demo.bind('0', root.selection, 'ro'), /待整理/)
  const all = arrange(roles, demo.folderPlan('0'), [''], 'children')
  demo.bind('0', root.selection, 'ro', all)
  assert.equal(folderKind(demo.folderPlan('0')), 'mixed')
  assert.equal(root.mode, 'ro')
  demo.trash('s0', false)
  assert.equal(demo.folderPlan('0').inbox.length, 0)
})
test('the platform of the folder determines absolute paths, independently of the browser', () => {
  const demo = createDemo(samples)
  assert.equal(demo.pathFor(demo.folders[0], '海边日记/街角散步'), '/photos/coast/海边日记/街角散步')
  assert.equal(demo.pathFor(demo.folders[1], '意大利/多洛米蒂'), 'D:\\Pictures\\山间徒步\\意大利\\多洛米蒂')
  assert.equal(demo.pathFor(demo.folders[2], '原片副本'), '/Users/demo/Pictures/分享备份/原片副本')
  assert.equal(absolutePath('D:\\', 'a/b'), 'D:\\a\\b')
  assert.equal(absolutePath('\\\\nas01\\Photos', 'a/b'), '\\\\nas01\\Photos\\a\\b')
  assert.equal(absolutePath('/', 'x/y'), '/x/y')
})

test('flat list includes empty subdirectories and loose files but never counts an original twice', () => {
  const demo = createDemo(samples)
  const view = demo.folderPlan('0')
  const each = flatDirectories(view)
  assert.equal(each.length, 9)
  assert.equal(
    each.reduce((total, r) => total + r.direct.length, 0),
    view.total,
  )
  assert.equal(each.find((r) => r.path.endsWith('绣球小径')).album, '海边日记/街角散步/六月/长谷寺/绣球小径')
  assert.equal(each.find((r) => r.path.endsWith('小满的 iPhone')).album, null)
  assert.equal(each.find((r) => r.path.endsWith('六月')).direct.length, 0)
  const { roles, files } = demo.trees[1]
  const split = plan(flatRoles(roles), files)
  assert.deepEqual(flatDirectories(split).find((r) => !r.path).direct, ['s16'])
  assert.equal(split.inbox.length, 8)
  assert.equal(demo.folderPlan('1').albums.get('').length, 9)
})

test('mixed import counts empty and nested directories, accepts 1000 and refuses 1001 atomically', () => {
  const demo = createDemo(samples)
  const tree = demo.trees[4]
  const root = demo.folders[4]
  const selected = [demo.browse('4', '').current]
  for (let i = 0; i < 996; i++) tree.roles['海边/空' + i] = 'inbox'
  const roles = { ...flatRoles(tree.roles), 海边: 'album' }
  const before = plan(roles, tree.files)
  assert.equal(flatDirectories(before).length, 1000)
  assert.equal(mixedOverflow(before), '')
  demo.bind('4', selected, 'rw', roles)
  assert.equal(demo.folderPlan('4').inbox.length, 5)
  tree.roles['空目录'] = 'inbox'
  const saved = structuredClone(root)
  const prior = { ...tree.roles }
  const next = { ...prior, 山里: 'album' }
  assert.match(mixedOverflow(plan(next, tree.files)), /1001.*1000/)
  assert.throws(() => demo.bind('4', selected, 'rw', next), /1001.*1000/)
  assert.deepEqual(root, saved)
  assert.deepEqual(tree.roles, prior)
  assert.equal(mixedOverflow(plan(next, tree.files, ['海边'])), '')
  demo.bind('4', [demo.browse('4', '海边').current], 'rw', next)
  assert.equal(demo.folderPlan('4').total, 3)
  assert.equal(tree.roles.山里, prior.山里)
})

test('remembered album at this path is linked without moving or merging its child', () => {
  const demo = createDemo(samples)
  const tree = demo.trees[4]
  const roles = flatRoles(tree.roles)
  roles.海边 = 'album'
  const before = { ...tree.files }
  demo.bind('4', [demo.browse('4', '').current], 'rw', roles)
  const album = demo.layout().albums.find((a) => a.id === '4/海边')
  assert.equal(album.name, '周末看海')
  assert.equal(demo.layout().groups['s3-weekend'], undefined)
  assert.equal(demo.layout().groups['s0-weekend'], album.id)
  assert.deepEqual(tree.files, before)
})

test('matching display names retain separate album identities, paths, permissions and membership', () => {
  const demo = createDemo(samples)
  const before = demo.items()
  const groups = demo.layout().groups
  demo.trees[0].labels.set('海边日记', '旅行')
  demo.trees[1].labels.set('', '旅行')
  const matches = demo.layout().albums.filter((a) => a.name === '旅行')
  assert.deepEqual(
    matches.map((a) => [a.id, a.context, a.writable]),
    [
      ['0/海边日记', '/photos/coast/海边日记', true],
      ['1/', String.raw`D:\Pictures\山间徒步`, false],
    ],
  )
  assert.deepEqual(demo.layout().groups, groups)
  assert.deepEqual(demo.items(), before)
  demo.trees[0].labels.set('海边日记', '假期')
  assert.equal(demo.layout().albums.find((a) => a.name === '旅行').context, undefined)
})
