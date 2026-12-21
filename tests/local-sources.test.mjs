import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveObjectURL } from 'node:buffer'
import { scanFolder, overlaps, release } from '../src/localSources.ts'

const dir = (name, ...entries) => ({
  name,
  kind: 'directory',
  async *values() {
    yield* entries
  },
  async isSameEntry(other) {
    return this === other
  },
  async resolve(other) {
    return entries.includes(other) ? [other.name] : null
  },
})
const file = (name, type) => ({
  name,
  kind: 'file',
  async getFile() {
    return new File(['test'], name, { type })
  },
})
const noop = () => {}

test('local references reject the same folder and overlapping scopes in both directions', async () => {
  const sub = dir('nested')
  const top = dir('Pictures', sub)
  const siblings = dir('Pictures')
  for (const [handle, candidate, expected] of [
    [top, top, true],
    [top, sub, true],
    [sub, top, true],
    [top, siblings, false],
  ]) {
    assert.equal(await overlaps(candidate, [{ id: '1', handle }]), expected)
  }
})

test('linking reads supported media recursively, skips hidden and unrelated data and preserves stable IDs', async () => {
  const photo = file('IMG.JPG', 'image/jpeg')
  const handle = dir(
    'Pictures',
    photo,
    dir('trip', photo, file('a.mov', 'video/quicktime')),
    dir('.onepic-trash', photo),
    dir('@Recycle', photo),
    dir('$RECYCLE.BIN', photo),
    file('b.png', 'text/plain'),
    { kind: 'file', name: 'unrelated.txt' },
  )
  const read = (id) => scanFolder({ id, handle }, new AbortController().signal, noop)
  const items = await read('1'),
    again = await read('1'),
    second = await read('2')
  try {
    assert.deepEqual(
      items.map((i) => [i.relativeName, i.video]),
      [
        ['IMG.JPG', false],
        ['trip/IMG.JPG', false],
        ['trip/a.mov', true],
      ],
    )
    for (const [i, item] of items.entries()) {
      assert.equal(item.origin, 'linked')
      assert.equal(item.id, again[i].id)
      assert.notEqual(item.id, second[i].id)
      assert.equal(await resolveObjectURL(item.url).text(), 'test')
    }
    assert.notEqual(items[0].id, items[1].id)
  } finally {
    release([...items, ...again, ...second])
  }
  assert.equal(resolveObjectURL(items[0].url), undefined)
})

test('cancelling a local scan stops reading and releases partial results', async (t) => {
  const ctl = new AbortController()
  const revoke = t.mock.method(URL, 'revokeObjectURL')
  const handle = dir('Camera', ...Array.from({ length: 50 }, (_, i) => file(i + '.jpg', 'image/jpeg')))
  await assert.rejects(
    scanFolder({ id: '1', handle }, ctl.signal, (n) => {
      assert.equal(n, 25)
      ctl.abort()
    }),
    { name: 'AbortError' },
  )
  assert.equal(revoke.mock.callCount(), 25)
})
