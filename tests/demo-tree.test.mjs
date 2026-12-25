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
  assert.equal(pending.length, 7)
  assert.equal(pending.length + Object.keys(groups).length, media.length)
  assert.equal(new Set([...pending, ...Object.keys(groups)]).size, 22)
  for (const f of demo.folders) {
    const report = demo.folderPlan(f.id)
    for (const { path, role, direct } of report.rows.values()) {
      assert.ok(['album', 'inbox'].includes(role))
      for (const id of direct) {
        assert.equal(demo.trees[+f.id].files[id], path)
        if (role === 'album') assert.equal(groups[id], f.id + '/' + path)
        else if (id === 's10-copy') assert.equal(groups[id], demo.oldAlbum.id)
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

const weekend = '手机备份/周末随拍'
const snow = '意大利/雪山旧照'

test('manual rescan adds one inbox and leaves read-only media invisible until album confirmation', () => {
  const demo = fresh()
  const jobs = () => demo.run('ocr/status').jobs.map((j) => j.id)
  const diff = demo.rescan()
  assert.equal(diff.added, 1)
  assert.equal(diff.addedFolders, 1)
  assert.equal(diff.readOnlyFolders, 1)
  assert.equal(demo.items().length, 23)
  assert.equal(demo.hasPending('0', weekend), true)
  assert.equal(demo.hasPending('1', snow), false)
  assert.deepEqual(
    demo.notices().map((n) => [n.path, n.readonly]),
    [
      [weekend, false],
      [snow, true],
    ],
  )
  assert.ok(demo.layout().pending.includes('s7-scan'))
  assert.ok(jobs().includes('s7-scan'))
  assert.ok(!jobs().includes('s10-scan'))
  assert.throws(
    () => demo.run('media/insights', { id: 's10-scan' }),
    (e) => e === 404,
  )
  assert.ok(!demo.available('1').includes(snow))
  assert.throws(() => demo.configure('1', [inbox(snow)]), /仅可读取/)
  assert.throws(() => demo.configure('1', [album(snow, 'rw')]), /仅可读取/)
  assert.deepEqual(demo.rescan(), { added: 0, updated: 0, removed: 0, addedFolders: 0, readOnlyFolders: 0 })
  assert.equal(demo.notices().length, 2)
  demo.configure('1', [album(snow, 'ro', '我的雪山')])
  demo.dismiss('0', weekend)
  demo.rescan()
  assert.equal(demo.notices().length, 0)
  assert.equal(demo.layout().groups['s10-scan'], '1/' + snow)
  assert.equal(demo.layout().albums.find((a) => a.name === '我的雪山').canEnable, false)
  assert.equal(demo.items().find((m) => m.id === 's10-scan').writable, false)
  assert.ok(jobs().includes('s10-scan'))
  assert.throws(() => demo.configure('1', [inbox(snow)]), /仅可读取/)
})

test('filing the last item keeps the empty folder and the next arrival follows its saved role', () => {
  const demo = fresh()
  demo.rescan()
  const files = demo.trees[0].files
  files['s7-scan'] = '海边日记'
  demo.rescan()
  assert.deepEqual(demo.folderPlan('0').rows.get(weekend).direct, [])
  assert.equal(demo.layout().groups['s7-scan'], '0/海边日记')
  assert.equal(demo.hasPending('0', weekend), true)
  files.s7 = weekend
  assert.equal(demo.scan().addedFolders, 0)
  assert.ok(demo.layout().pending.includes('s7'))
  assert.deepEqual(demo.folderPlan('0').rows.get(weekend).direct, ['s7'])
  demo.configure('0', [album(weekend, 'rw', '周末旅行')])
  demo.rescan()
  assert.equal(demo.layout().groups.s7, '0/' + weekend)
  assert.ok(!demo.layout().pending.includes('s7'))
})

test('removed and ignored directories stay excluded across disappearance and recreation until manual import', () => {
  const demo = fresh()
  demo.rescan()
  demo.configure('0', [], [weekend])
  demo.configure('1', [], [snow])
  assert.equal(demo.items().length, 22)
  assert.equal(demo.notices().length, 0)
  demo.rescan()
  delete demo.trees[0].roles[weekend]
  delete demo.trees[1].roles[snow]
  demo.scan()
  demo.trees[0].roles[weekend] = 'inbox'
  demo.trees[1].roles[snow] = 'album'
  demo.rescan()
  assert.equal(demo.items().length, 22)
  assert.equal(demo.notices().length, 0)
  assert.ok(demo.available('0').includes(weekend))
  assert.ok(demo.available('1').includes(snow))
  assert.throws(() => demo.configure('1', [inbox(snow)]), /仅可读取/)
  demo.configure('0', [inbox(weekend)])
  demo.configure('1', [album(snow)])
  demo.rescan()
  assert.equal(demo.items().length, 24)
  assert.equal(demo.notices().length, 0)
})

test('excluded subtrees stop at an independently managed child and never affect sibling paths or mounts', () => {
  const demo = fresh()
  demo.configure('0', [], ['海边日记'])
  demo.trees[0].roles['海边日记/新建'] = 'album'
  demo.trees[0].roles['海边日记/江之岛/新建'] = 'album'
  demo.trees[0].roles['海边日记二'] = 'album'
  demo.trees[2].roles['海边日记'] = 'album'
  assert.equal(demo.scan().addedFolders, 3)
  const rows = demo.folderPlan('0').rows
  assert.ok(!rows.has('海边日记/新建'))
  assert.equal(rows.get('海边日记/江之岛').role, 'album')
  assert.equal(rows.get('海边日记/江之岛/新建').role, 'inbox')
  assert.equal(rows.get('海边日记二').role, 'inbox')
  assert.equal(demo.folderPlan('2').rows.get('海边日记').role, 'inbox')
})

test('scheduled discovery respects per-directory permissions and ignores unmounted sources', () => {
  let now = 1_000_000
  const demo = createDemo(samples, () => now)
  demo.configure('0', [album('海边日记')])
  demo.trees[0].roles['海边日记/新照片'] = 'inbox'
  demo.trees[0].roles['手机备份/新手机'] = 'album'
  demo.trees[1].roles['新照片'] = 'inbox'
  demo.trees[4].roles['未挂载'] = 'inbox'
  now += 3_600_001
  demo.run('ocr/status')
  assert.equal(demo.hasPending('0', '手机备份/新手机'), true)
  assert.equal(demo.hasPending('4', '未挂载'), false)
  assert.equal(demo.notices().length, 3)
  assert.ok(!demo.folderPlan('0').rows.has('海边日记/新照片'))
  assert.ok(!demo.folderPlan('1').rows.has('新照片'))
  assert.throws(() => demo.configure('0', [inbox('海边日记/新照片')]), /仅可读取/)
  demo.configure('0', [album('海边日记/新照片')])
  assert.equal(demo.folderPlan('0').rows.get('海边日记/新照片').role, 'album')
  delete demo.trees[1].roles['新照片']
  demo.scan()
  assert.equal(demo.notices().length, 1)
})

test('discovery refuses oversized batches without swallowing paths on the next scan', () => {
  const demo = fresh()
  const before = demo.folderPlan('0').rows.size
  for (let i = 0; i <= 1000; i++) demo.trees[0].roles['新增' + i] = 'album'
  assert.equal(demo.scan().addedFolders, 0)
  assert.match(demo.scanWarnings()[0], /1001.*1000/)
  assert.equal(demo.folderPlan('0').rows.size, before)
  delete demo.trees[0].roles['新增1000']
  assert.equal(demo.scan().addedFolders, 1000)
  assert.equal(demo.scanWarnings().length, 0)
  assert.equal(demo.folderPlan('0').rows.size, before + 1000)
  assert.equal(demo.scan().addedFolders, 0)
})

test('completion is local to one inbox and detaching it preserves albums, siblings and children', () => {
  const demo = fresh()
  demo.rescan()
  const tree = demo.trees[0]
  const child = weekend + '/精选'
  tree.roles[child] = 'album'
  demo.configure('0', [album(child, 'rw', '精选')])
  assert.equal(demo.completedFolder('0', weekend), undefined)
  assert.equal(demo.completedFolder('0', child), undefined)
  tree.files['s7-scan'] = '海边日记'
  const completed = demo.completedFolder('0', weekend)
  assert.deepEqual(completed, {
    mount: '0',
    path: weekend,
    name: '周末随拍',
    absolute: '/photos/coast/' + weekend,
  })
  const media = demo.items()
  const layout = demo.layout()
  assert.ok(layout.pending.length > 0)
  assert.equal(layout.groups['s7-scan'], '0/海边日记')
  assert.equal(demo.removeCompleted(completed), true)
  assert.equal(demo.removeCompleted(completed), false)
  demo.rescan()
  assert.equal(demo.folderPlan('0').rows.has(weekend), false)
  assert.equal(demo.folderPlan('0').rows.get(child).role, 'album')
  assert.ok(demo.available('0').includes(weekend))
  assert.ok(!demo.notices().some((n) => n.path === weekend))
  assert.deepEqual(demo.items(), media)
  assert.deepEqual(demo.layout(), layout)
})

test('undo, a new arrival or a change to album prevents detachment from an outdated completion prompt', () => {
  const demo = fresh()
  demo.rescan()
  const files = demo.trees[0].files
  files['s7-scan'] = '海边日记'
  const completed = demo.completedFolder('0', weekend)
  files['s7-scan'] = weekend
  assert.equal(demo.removeCompleted(completed), false)
  files['s7-scan'] = '海边日记'
  files.s0 = weekend
  demo.scan()
  assert.equal(demo.removeCompleted(completed), false)
  assert.deepEqual(demo.folderPlan('0').rows.get(weekend).direct, ['s0'])
  files.s0 = '手机备份/小满的 iPhone'
  demo.configure('0', [album(weekend, 'ro', '周末')])
  assert.equal(demo.removeCompleted(completed), false)
  assert.equal(demo.folderPlan('0').rows.get(weekend).role, 'album')
})

test('only the last item completes a directory and restoring a trashed item cancels completion', () => {
  const demo = fresh()
  const path = '手机备份/小满的 iPhone'
  demo.trees[0].files.s0 = '海边日记'
  assert.equal(demo.completedFolder('0', path), undefined)
  demo.trash('s5', true)
  const completed = demo.completedFolder('0', path)
  assert.equal(completed.name, '小满的 iPhone')
  demo.trash('s5', false)
  assert.equal(demo.removeCompleted(completed), false)
  assert.ok(demo.layout().pending.includes('s5'))
})

test('the public upgrade example detaches just one old membership without replacing media or indexes', () => {
  const demo = fresh(),
    before = demo.items()
  const link = demo.legacyFor('2', '原片副本')
  assert.equal(link.count, 1)
  assert.equal(demo.layout().groups['s10-copy'], demo.oldAlbum.id)
  const indexed = demo.indexed('onepic.vision', 's10-copy')
  assert.throws(() => demo.detachLegacy('2', '原片副本', 'stale'))
  assert.deepEqual(demo.detachLegacy('2', '原片副本', link.stamp), { detached: 1, added: 1 })
  assert.equal(demo.legacyFor('2', '原片副本'), undefined)
  assert.ok(demo.layout().pending.includes('s10-copy'))
  assert.equal(demo.layout().groups['s10-copy'], undefined)
  assert.deepEqual(demo.items(), before)
  assert.equal(demo.indexed('onepic.vision', 's10-copy'), indexed)
})
