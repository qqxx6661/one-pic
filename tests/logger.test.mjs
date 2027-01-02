import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createLogger, redact } from '../server/logger.mjs'
import { createApp } from '../server/main.mjs'

test('logger filters by 4 levels, caps ring buffer, redacts secrets and persists level in SQLite', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'onepic-log-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const dbPath = join(dir, 'log.sqlite')
  const db = new DatabaseSync(dbPath)
  const log = createLogger({ level: 'warn', maxEntries: 5, silent: true })
  log.attachDb(db)

  assert.equal(log.level(), 'warn')
  log.debug('http', 'ignored debug')
  log.info('http', 'ignored info')
  log.warn('vision', 'slow model', { ms: 2500, cookie: 'onepic=abc', password: 'secret' })
  log.error('http', 'boom', { token: 'xyz', detail: 'safe' })

  const snap = log.query()
  assert.equal(snap.entries.length, 2)
  assert.equal(snap.entries[0].level, 'error')
  assert.equal(snap.entries[0].meta.token, '[REDACTED]')
  assert.equal(snap.entries[0].meta.detail, 'safe')
  assert.equal(snap.entries[1].level, 'warn')
  assert.equal(snap.entries[1].meta.cookie, '[REDACTED]')
  assert.equal(snap.entries[1].meta.password, '[REDACTED]')

  assert.equal(log.setLevel('debug'), true)
  assert.equal(log.setLevel('invalid'), false)
  for (let i = 0; i < 10; i++) log.debug('scan', 'item ' + i)
  assert.equal(log.query({ limit: 50 }).entries.length, 5)
  assert.equal(log.query({ level: 'debug' }).entries.every((e) => e.level === 'debug'), true)

  // Level persists across restart via SQLite
  db.close()
  const db2 = new DatabaseSync(dbPath)
  const log2 = createLogger({ level: 'error', silent: true })
  log2.attachDb(db2)
  assert.equal(log2.level(), 'debug')
  db2.close()

  assert.deepEqual(redact({ authCode: '123456', ok: 1 }), { authCode: '[REDACTED]', ok: 1 })
})

test('logs HTTP API enforces admin auth, supports hot level switching and clears buffer', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'onepic-log-http-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const photos = join(dir, 'photos')
  await mkdir(photos)
  await writeFile(join(photos, 'a.jpg'), 'data')
  const password = 'test-synthetic-only'
  const app = await createApp({ directory: photos, database: join(dir, 'lib.sqlite'), password })
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve))
  t.after(() => app.close())
  const url = 'http://127.0.0.1:' + app.address().port
  const req = (path, cookie = '', body) =>
    fetch(url + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        ...(cookie ? { cookie } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    })

  // Unauthenticated rejected
  assert.equal((await req('/api/v1/logs')).status, 401)

  const adminCookie = (
    await req('/api/setup', '', { username: 'owner', code: password, password: 'AdminPassword123!' })
  ).headers
    .get('set-cookie')
    .split(';')[0]

  // Create reader account and verify reader is forbidden from reading/changing logs
  const initialPass = 'TempReaderPass123!'
  assert.equal(
    (await req('/api/users', adminCookie, { action: 'create', username: 'member', password: initialPass, grants: [] }))
      .status,
    200,
  )
  const tmpCookie = (
    await req('/api/login', '', { username: 'member', password: initialPass })
  ).headers
    .get('set-cookie')
    .split(';')[0]
  const readerCookie = (
    await req('/api/password', tmpCookie, {
      current: initialPass,
      password: 'ReaderPassword123!',
    })
  ).headers
    .get('set-cookie')
    .split(';')[0]
  assert.equal((await req('/api/v1/logs', readerCookie)).status, 403)
  assert.equal((await req('/api/v1/logs', readerCookie, { action: 'level', level: 'debug' })).status, 403)

  // Admin can query, hot-switch level, reject invalid levels, and clear
  const initial = await (await req('/api/v1/logs', adminCookie)).json()
  assert.equal(initial.level, 'info')
  assert.equal((await req('/api/v1/logs', adminCookie, { action: 'level', level: 'warn' })).status, 200)
  assert.equal((await req('/api/v1/logs', adminCookie, { action: 'level', level: 'trace' })).status, 400)
  const after = await (await req('/api/v1/logs?level=info', adminCookie)).json()
  assert.equal(after.level, 'warn')
  assert.equal((await req('/api/v1/logs', adminCookie, { action: 'clear' })).status, 200)
  const cleared = await (await req('/api/v1/logs', adminCookie)).json()
  assert.equal(cleared.total, 0)
})
