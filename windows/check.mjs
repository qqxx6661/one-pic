import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { mkdtemp, copyFile, mkdir, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import { realpathSync } from 'node:fs'
import { library } from '../server/library.mjs'
import * as platform from '../macos/runtime/windows.mjs'
import { renderFrame } from '../server/preview-worker.mjs'
const work = await mkdtemp(join(tmpdir(), 'onepic-test-'))
const bin = resolve('dist-win/app'),
  path = join(work, '旅行'),
  state = join(work, 'state')
await mkdir(path)
await mkdir(state)
for (const name of ['0.webp', '2.mp4']) await copyFile('public/demo/' + name, join(path, name))
// Trace failures against disposable fixtures before the HTTP boundary.
const rootPath = realpathSync.native(path)
console.log('Normalized Windows path', rootPath !== path)
const lib = await library(
  [{ path: rootPath, allowWrite: true }],
  join(work, 'check.db'),
  undefined,
  0,
  undefined,
  true,
  undefined,
  { desktop: platform },
)
try {
  process.env.PATH = bin + ';' + process.env.PATH
  for (const row of await lib.scan()) {
    const media = await lib.open(row.id, row.version)
    try {
      const frame = await renderFrame(media, new AbortController().signal, 'thumb')
      assert.ok(frame?.jpeg, row.title)
    } finally {
      await media.handle.close()
    }
  }
} finally {
  lib.close()
}
const server = spawn(join(bin, 'node.exe'), ['runtime/desktop.mjs'], {
  cwd: bin,
  env: { ...process.env, ONEPIC_BIN: bin, PATH: bin + ';' + process.env.SystemRoot + '\\System32' },
  stdio: ['pipe', 'pipe', 'inherit'],
})
const timer = setTimeout(() => server.kill(), 60000)
const input = createInterface({ input: server.stdout })[Symbol.asyncIterator]()
const send = (data) => server.stdin.write(JSON.stringify(data) + '\n')
try {
  send({
    state,
    roots: [{ id: 'first', path, bookmark: Buffer.from(path).toString('base64'), writable: true }],
    offline: [],
  })
  const { port, secret } = JSON.parse((await input.next()).value)
  const origin = 'http://127.0.0.1:' + port
  let cookie = 'onepicDesktop=' + secret
  async function call(p, data) {
    const r = await fetch(origin + p, {
      method: data ? 'POST' : 'GET',
      body: data && JSON.stringify(data),
      headers: { cookie, 'content-type': 'application/json' },
    })
    assert.ok(r.ok, p + ' ' + r.status)
    if (p === '/api/setup') cookie += '; ' + r.headers.get('set-cookie').split(';')[0]
    return r
  }
  assert.equal((await fetch(origin + '/')).status, 403)
  await call('/api/setup', { username: 'owner', password: 'test desktop 123' })
  const items = await (await call('/api/media')).json()
  assert.equal(items.length, 2)
  for (const m of items) assert.ok((await (await call(m.poster)).arrayBuffer()).byteLength > 100)
  await call('/api/v1/desktop', { action: 'hardware', enabled: true })
  const info = await (await call('/api/v1/inference')).json()
  assert.equal(info.hardware.enabled, true)
  assert.equal(info.hardware.preferred, 'DirectML')
  const ort = await import('../dist-win/app/runtime/node_modules/onnxruntime-node/dist/index.js')
  console.log('ONNX backends', ort.listSupportedBackends())
  const [root] = (await (await call('/api/v1/folders')).json()).folders
  await call('/api/v1/folders/' + root.id, {
    mode: 'rw',
    previous: root.mode,
    revision: root.revision,
    confirmWrite: true,
  })
  const filing = async (data) => (await call('/api/v1/filing', data)).json()
  const plan = await filing({ action: 'previewFolders', mount: root.id })
  assert.ok(plan.rows.length)
  await filing({
    action: 'saveFolders',
    mount: root.id,
    base: plan.base,
    revision: plan.root.version,
    confirmWrite: true,
    changes: plan.rows.map((r) => ({ path: r.path, token: r.token, role: 'inbox', access: 'rw' })),
  })
  assert.equal((await filing({ action: 'state' })).count, 2)
  const {
    folders: [{ id: base }],
  } = await filing({ action: 'state' })
  const { id: album } = await filing({ action: 'album', base, name: '家庭' })
  const row = items.find((i) => !i.video)
  const { undo } = await filing({ action: 'move', album, media: row.id, location: row.placement })
  assert.deepEqual(await readFile(join(path, '家庭', '0.webp')), await readFile('public/demo/0.webp'))
  await filing({ action: 'undo', token: undo })
  const { roots } = await filing({ action: 'directories' })
  assert.ok(roots[0].rows.some((r) => r.kind === 'album' && r.name === '家庭'))
  assert.equal((await filing({ action: 'state' })).count, 2)
  console.log('Passed Windows private host, account, folder, image and video preview, move and undo')
} finally {
  server.stdin.end()
  clearTimeout(timer)
}
