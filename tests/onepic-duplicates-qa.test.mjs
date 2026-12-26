import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { uploads } from '../server/uploads.mjs'
import { version, mountStore } from '../server/mounts.mjs'
import { lstatSync, realpathSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { signature, similar, meanRgb } from '../server/duplicates.mjs'

test('upload deduplicates against historical scanned library, respects space/album/scope and replaced files', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'onepic-qa-'))
  const db = new DatabaseSync(':memory:')
  t.after(async () => {
    db.close()
    await rm(dir, { recursive: true, force: true })
  })
  const base = realpathSync(dir)
  const spaceA = join(base, 'spaceA')
  const albumA = join(spaceA, 'albumA')
  const albumB = join(spaceA, 'albumB')
  const spaceB = join(base, 'spaceB')
  await mkdir(albumA, { recursive: true })
  await mkdir(albumB, { recursive: true })
  await mkdir(spaceB, { recursive: true })
  const chunk = await readFile(new URL('../public/demo/1.webp', import.meta.url))
  const otherChunk = await readFile(new URL('../public/demo/4.webp', import.meta.url))
  const digest = createHash('sha256').update(chunk).digest('hex')
  const existingPath = join(spaceA, 'existing.webp')
  await writeFile(existingPath, chunk)
  db.exec(
    'CREATE TABLE media(id TEXT, mount TEXT, path TEXT, version TEXT, parent TEXT); CREATE TABLE duplicate_jobs(id TEXT, version TEXT, model TEXT, digest TEXT)',
  )
  const scanned = (p) =>
    db.prepare('INSERT INTO media VALUES(?,?,?,?,NULL)').run(p, 'mnt', p, version(lstatSync(p, { bigint: true })))
  scanned(existingPath)
  db.prepare("INSERT INTO duplicate_jobs SELECT id,version,'sha256-dhash-rgb-v1',? FROM media").run(digest)

  const dirs = {
    spaceA,
    spaceB,
    albumA,
    albumB,
  }
  const filing = {
    destination: (d) => ({
      path: d.album ? dirs[d.album] : dirs[d.space],
      root: { id: 'mnt' },
    }),
    logical: (_, v) => v,
    imported: () => {},
  }
  const service = uploads(db, filing, new Map([['.webp', 'image/webp']]), { diskLow: () => false })
  const upload = (d, scope) => service.apply(d, scope, 'admin', () => true)
  const send = async (name, bytes, opts = {}) => {
    const { id } = await upload(
      { action: 'start', space: opts.space ?? 'spaceA', album: opts.album, name, bytes: bytes.length, client: name },
      opts.scope,
    )
    await upload({ action: 'chunk', id, offset: 0, chunk: bytes }, opts.scope)
    return upload({ action: 'finish', id }, opts.scope)
  }

  // 1. Renamed identical file in same space inbox is immediately deduplicated against historical index.
  const first = await send('renamed.webp', chunk)
  assert.equal(first.duplicate, true)
  assert.equal(first.existing?.id, existingPath)

  // 2. Preflight reports duplicate for authorized user, and does not leak to unauthorized scope.
  assert.equal((await upload({ action: 'preflight', space: 'spaceA', digest })).duplicate, true)
  assert.equal(
    (await upload({ action: 'preflight', space: 'spaceA', digest }, { allows: () => false })).duplicate,
    false,
  )

  // 3. Different space never leaks existence and saves independently.
  const crossSpace = await send('copy-in-b.webp', chunk, { space: 'spaceB' })
  assert.equal(crossSpace.saved, true)

  // 4. Same filename with different content is rejected with 409.
  await assert.rejects(() => send('existing.webp', otherChunk), { status: 409 })

  // 5. If historical file on disk was replaced, upload is NOT falsely skipped.
  await writeFile(existingPath, otherChunk)
  const afterReplace = await send('fresh-copy.webp', chunk)
  assert.equal(afterReplace.saved, true)
  scanned(join(spaceA, 'fresh-copy.webp'))
  service.reconcile()

  // 6. Explicit target album preserves cross-album filing intent when copy is outside that album.
  const toAlbumA = await send('in-album-a.webp', chunk, { space: 'spaceA', album: 'albumA' })
  assert.equal(toAlbumA.saved, true)
  scanned(join(albumA, 'in-album-a.webp'))
  service.reconcile()
  // Uploading again to the same album A is deduplicated.
  const dupAlbumA = await send('dup-in-album-a.webp', chunk, { space: 'spaceA', album: 'albumA' })
  assert.equal(dupAlbumA.duplicate, true)
  // Uploading to a different album B preserves user's filing intent.
  const toAlbumB = await send('in-album-b.webp', chunk, { space: 'spaceA', album: 'albumB' })
  assert.equal(toAlbumB.saved, true)
})

function fp(rgb) {
  const [a, b, c, d] = signature(rgb)
  return { a, b, c, d, rgb }
}

test('low-contrast rejection is symmetric regardless of argument order', () => {
  const flat = Buffer.alloc(216, 100)
  const colored = Buffer.from(Array.from({ length: 216 }, (_, i) => [90, 105, 100, 110, 95, 100][i % 6]))
  assert.equal(similar(flat, signature(flat), fp(colored)), false)
  assert.equal(similar(colored, signature(colored), fp(flat)), false)
})

test('crowded band with 48 unrelated leaders still finds the 49th real match via luma-indexed candidate query', async (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec(`CREATE TABLE fingerprints(
    digest TEXT PRIMARY KEY, cluster TEXT NOT NULL, leader INTEGER NOT NULL,
    a INTEGER NOT NULL,b INTEGER NOT NULL,c INTEGER NOT NULL,d INTEGER NOT NULL,rgb BLOB NOT NULL,luma INTEGER);
    CREATE INDEX fp_a_luma ON fingerprints(a,luma) WHERE leader=1;
    CREATE INDEX fp_b_luma ON fingerprints(b,luma) WHERE leader=1;
    CREATE INDEX fp_c_luma ON fingerprints(c,luma) WHERE leader=1;
    CREATE INDEX fp_d_luma ON fingerprints(d,luma) WHERE leader=1;`)
  const add = (i, rgb) =>
    db
      .prepare('INSERT INTO fingerprints VALUES(?,?,?,?,?,?,?,?,?)')
      .run(String(i), String(i), 1, ...signature(rgb), rgb, meanRgb(rgb))
  for (let i = 1; i <= 48; i++) add(i, Buffer.alloc(216, i))
  const ref = Buffer.from(Array.from({ length: 216 }, (_, i) => 100 + (Math.floor(i / 3) % 9) * 9))
  add(49, ref)
  const incoming = ref.map((v) => v + 1)
  const bands = signature(incoming)
  const luma = meanRgb(incoming)
  const found = ['a', 'b', 'c', 'd'].some((key, i) =>
    db
      .prepare(
        `SELECT cluster,a,b,c,d,rgb FROM fingerprints INDEXED BY fp_${key}_luma
         WHERE leader=1 AND ${key}=? AND luma BETWEEN ? AND ? LIMIT 257`,
      )
      .all(bands[i], luma - 13, luma + 13)
      .some((c) => similar(incoming, bands, c)),
  )
  assert.equal(found, true)
})

test('shared mount guard persists and exposes shared flag', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'onepic-shared-'))
  const db = new DatabaseSync(':memory:')
  t.after(async () => {
    db.close()
    await rm(dir, { recursive: true, force: true })
  })
  const photos = join(realpathSync(dir), 'shared-lib')
  await mkdir(photos)
  const store = mountStore(db, [{ path: photos, name: 'Shared', allowWrite: true, shared: true }], ':memory:')
  assert.equal(store.roots[0].shared, true)
  assert.equal(store.status().folders[0].shared, true)
  store.persist(store.roots[0])
  const reloaded = mountStore(db, [{ path: photos, name: 'Shared', allowWrite: true }], ':memory:')
  assert.equal(reloaded.roots[0].shared, true)
})
