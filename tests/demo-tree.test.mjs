import { test } from 'node:test'
import assert from 'node:assert/strict'
import { absolutePath, directories, plan, overflow } from '../src/demoTree.ts'
import { createDemo } from '../src/demo.ts'
import { samples } from '../src/library.ts'

const album = (path, access = 'ro', name) => ({ path, role: 'album', access, name })
const inbox = (path) => ({ path, role: 'inbox', access: 'rw' })
const fresh = () => createDemo(samples)

test('each direct file has exactly one independent assignment even in nested paths', () => {
  const demo = fresh()
  const media = demo.items()
  const { pending, groups } = demo.layout()
  assert.equal(pending.length, 8)
  assert.equal(pending.length + Object.keys(groups).length, media.length)
  assert.equal(new Set([...pending, ...Object.keys(groups)]).size, 22)
  for (const f of demo.folders) {
    const report = demo.folderPlan(f.id)
    for (const { path, role, direct } of report.rows.values()) {
      assert.ok(['album', 'inbox'].includes(role))
      for (const id of direct) {
        assert.equal(demo.trees[+f.id].files[id], path)
        if (role === 'album') assert.equal(groups[id], f.id + '/' + path)
        else assert.ok(pending.includes(id))
      }
    }
  }
})
test('loose originals are a separate row, empty source roots are omitted', () => {
  const demo = fresh()
  assert.deepEqual(demo.folderPlan('1').rows.get('').direct, ['s16'])
  assert.equal(demo.folderPlan('0').rows.has(''), false)
  assert.equal(demo.folderPlan('0').rows.get('海边日记/街角散步/六月').direct.length, 0)
  assert.equal(demo.folderPlan('0').rows.get('海边日记').direct.length, 1)
  assert.equal(demo.folderPlan('1').rows.get('意大利/多洛米蒂').direct.length, 2)
})
test('either default expands all levels into separate rows; the preview does not import', () => {
  for (const fn of [(path) => album(path), inbox]) {
    const demo = fresh()
    const paths = demo.available('4')
    assert.equal(paths.length, 4)
    const drafts = paths.map(fn)
    const preview = plan(
      Object.fromEntries(drafts.map((d) => [d.path, d.role])),
      demo.folderFiles('4'),
      paths,
    )
    assert.equal(preview.rows.size, 4)
    assert.equal(preview.total, 7)
    assert.equal(demo.folderPlan('4').total, 0)
    assert.equal(demo.items().length, 22)
    demo.configure('4', drafts)
    assert.equal(demo.items().length, 29)
    assert.equal(demo.folderPlan('4').rows.size, 4)
    for (const [path, row] of demo.folderPlan('4').rows) assert.equal(row.role, fn(path).role)
    assert.deepEqual(demo.available('4'), [])
    for (const id of Object.keys(demo.folderFiles('4'))) {
      assert.ok(demo.run('media/insights', { id }).text)
      assert.ok(samples.some((m) => m.poster === demo.poster(id)))
    }
  }
})
test('parent removal, re-import, rename and permission edits preserve child settings and visibility', () => {
  const demo = fresh()
  const before = { ...demo.trees[4].files }
  demo.configure('4', [album('海边'), inbox('海边/花园')])
  assert.equal(demo.layout().albums.find((a) => a.id === '4/海边').name, '周末看海')
  assert.equal(demo.items().find((m) => m.id === 's0-weekend').writable, false)
  assert.equal(demo.items().find((m) => m.id === 's3-weekend').writable, true)
  assert.equal(demo.hasPending('4', '海边'), false)
  assert.equal(demo.hasPending('4', '海边/花园'), true)
  demo.configure('4', [album('海边', 'rw', '我的海边')])
  demo.configure('4', [], ['海边'])
  assert.deepEqual(demo.folderPlan('4').inbox, ['s3-weekend'])
  assert.ok(demo.available('4').includes('海边'))
  assert.ok(!demo.available('4').includes('海边/花园'))
  demo.configure('4', [album('海边')])
  assert.equal(demo.layout().albums.find((a) => a.id === '4/海边').name, '我的海边')
  demo.configure('4', [inbox('海边'), album('海边/花园')])
  assert.equal(demo.folderPlan('4').inbox.length, 2)
  assert.deepEqual(demo.trees[4].files, before)
  assert.equal(fresh().folderPlan('4').total, 0)
})
test('no partial saves when write permissions, names, duplicates or paths are invalid', () => {
  const demo = fresh()
  const before = structuredClone(demo.trees[4])
  for (const invalid of [
    { ...inbox('山里'), access: 'ro' },
    album('山里', 'rw', '  '),
    album('海边'),
    album('not-found'),
  ]) {
    assert.throws(() => demo.configure('4', [album('海边', 'rw', '新名字'), invalid]))
    assert.deepEqual(demo.trees[4], before)
    assert.equal(demo.folders[4].mode, null)
  }
  assert.throws(() => demo.configure('3', [inbox('旅行照片')]), /仅可读取/)
  demo.configure('3', [album('旅行照片', 'ro', '沿海旅行')])
  assert.equal(demo.layout().albums.find((a) => a.mount === '3').writable, false)
  assert.equal(demo.layout().groups['s7-copy'], '3/旅行照片')
})
test('hidden originals restore to their exact directory without changing the role', () => {
  const demo = fresh()
  demo.trash('s0', true)
  assert.equal(demo.folderPlan('0').total, 8)
  assert.ok(!demo.layout().pending.includes('s0'))
  demo.configure('0', [album('手机备份/小满的 iPhone')])
  demo.trash('s0', false)
  assert.equal(demo.folderPlan('0').total, 9)
  assert.equal(demo.layout().groups.s0, '0/手机备份/小满的 iPhone')
  assert.equal(demo.items().find((m) => m.id === 's0').writable, false)
})
test('1000 subfolders are accepted and 1001 are blocked for both defaults', () => {
  for (const fn of [(path) => album(path), inbox]) {
    const demo = fresh()
    const tree = demo.trees[4]
    for (let i = 0; i < 996; i++) tree.roles['海边/空' + i] = 'inbox'
    const paths = directories(tree)
    assert.equal(paths.length, 1000)
    assert.equal(overflow(['', ...paths]), '')
    demo.configure('4', paths.map(fn))
    tree.roles['空目录'] = 'inbox'
    const before = structuredClone(demo.folders[4])
    assert.match(overflow(directories(tree)), /1001.*1000/)
    assert.throws(() => demo.configure('4', directories(tree).map(fn)), /1001.*1000/)
    assert.deepEqual(demo.folders[4], before)
  }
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
