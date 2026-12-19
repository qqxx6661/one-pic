import { randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { join, dirname } from 'node:path'
import { writeFileSync, unlinkSync } from 'node:fs'
import { digest, newCode } from './recover.mjs'
import { grantsFor, readerScope } from './access.mjs'

const derive = promisify(scrypt)
const sessionLife = 8 * 3600000
export const minPasswordLength = 8
function requireValid(ok, status = 400) {
  if (!ok) throw Object.assign(Error('Account request rejected'), { status })
}
function accountName(value) {
  requireValid(typeof value === 'string')
  const name = value.normalize('NFKC').trim()
  requireValid(/^[\p{L}\p{N}_.-]{1,48}$/u.test(name))
  return name
}
function secret(value) {
  requireValid(
    typeof value === 'string' &&
      value.length <= 256 &&
      [...value.trim()].length >= minPasswordLength &&
      !value.includes('\0'),
  )
  return value
}
function codeMatches(raw, hash) {
  return typeof raw === 'string' && !!hash && timingSafeEqual(digest(raw), hash)
}
async function hashPassword(value, salt = randomBytes(16)) {
  const hash = await derive(value, salt, 32, { N: 32768, r: 8, p: 3, maxmem: 48 * 1024 ** 2 })
  return { salt, hash }
}

export function accounts(db, mounts, get, { database, password, fresh }) {
  db.exec(`CREATE TABLE IF NOT EXISTS users(
    id TEXT PRIMARY KEY, username TEXT NOT NULL, login TEXT NOT NULL UNIQUE,
    role TEXT NOT NULL CHECK(role IN ('admin','reader')),
    salt BLOB NOT NULL, hash BLOB NOT NULL, disabled INTEGER NOT NULL DEFAULT 0,
    temporary INTEGER NOT NULL DEFAULT 0, grants TEXT NOT NULL DEFAULT '[]',
    revision INTEGER NOT NULL DEFAULT 1, created INTEGER NOT NULL);
    CREATE UNIQUE INDEX IF NOT EXISTS one_admin ON users(role) WHERE role='admin';
    CREATE TABLE IF NOT EXISTS recovery(id INTEGER PRIMARY KEY,account TEXT,digest BLOB,expires INTEGER);
    CREATE TABLE IF NOT EXISTS bootstrap(id INTEGER PRIMARY KEY,digest BLOB);
    CREATE TABLE IF NOT EXISTS account_events(at INTEGER NOT NULL,actor TEXT,event TEXT,subject TEXT);`)
  const admin = db.prepare("SELECT * FROM users WHERE role='admin'")
  const find = db.prepare('SELECT * FROM users WHERE id=?')
  const lookup = db.prepare('SELECT * FROM users WHERE login=?')
  const initial = db.prepare('SELECT digest FROM bootstrap WHERE id=1')
  const recovery = db.prepare('SELECT * FROM recovery WHERE id=1')
  const setupFile = join(dirname(database), 'setup-code.txt')
  if (!admin.get() && !password && fresh && database !== ':memory:') {
    const code = newCode()
    writeFileSync(setupFile, code + '\n', { flag: 'wx', mode: 0o600 })
    db.prepare('INSERT INTO bootstrap VALUES(1,?)').run(digest(code))
  }
  const phase = () => (admin.get() ? 'login' : password ? 'migration' : initial.get() ? 'setup' : 'claim')
  const clients = new Map(),
    tickets = new Map()
  const attempts = []
  let hashing = false
  // Only one memory-hard operation at once on small NAS containers.
  async function bounded(work) {
    requireValid(!hashing, 429)
    hashing = true
    try {
      return await work()
    } finally {
      hashing = false
    }
  }
  function transaction(work) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = work()
      db.exec('COMMIT')
      return result
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
  }
  function log(actor, event, id) {
    db.prepare('INSERT INTO account_events VALUES(?,?,?,?)').run(Date.now(), actor, event, id)
  }
  function revoke(id, except) {
    tickets.delete(id)
    for (const [key, client] of clients) if (client.id === id) drop(key, except)
  }
  function drop(key, except) {
    const client = clients.get(key)
    if (!client) return
    clients.delete(key)
    if (tickets.get(client.id)?.source === key) tickets.delete(client.id)
    for (const response of client.streams) if (response !== except) response.destroy()
  }
  function cleanup() {
    const now = Date.now()
    for (const [key, client] of clients) if (client.end <= now) drop(key)
    for (const [id, t] of tickets) if (t.expires <= now) tickets.delete(id)
    while (attempts.length && attempts[0] < now - 60000) attempts.shift()
  }
  function session(key) {
    cleanup()
    const client = clients.get(key)
    if (!client) return
    const user = find.get(client.id)
    if (!user || user.disabled || user.revision !== client.rev) {
      drop(key)
      return
    }
    const valid = () => clients.has(key) && client.end > Date.now()
    return {
      user,
      valid,
      paired: client.paired,
      scope: () => (user.role === 'admin' ? undefined : readerScope(mounts, get, user)),
      watch(res) {
        client.streams.add(res)
        res.once('close', () => client.streams.delete(res))
      },
    }
  }
  function grant(id, paired = false) {
    const user = find.get(id)
    const token = randomBytes(32).toString('hex')
    if (clients.size >= 256) drop(clients.keys().next().value)
    clients.set(token, { id, rev: user.revision, end: Date.now() + sessionLife, paired, streams: new Set() })
    return token
  }
  function profile(session) {
    const u = session?.user
    return {
      phase: phase(),
      user: u
        ? { id: u.id, username: u.username, role: u.role, temporary: !!u.temporary, paired: session.paired }
        : null,
    }
  }
  function list() {
    return db
      .prepare('SELECT id,username,role,disabled,temporary,grants,revision FROM users ORDER BY created')
      .all()
      .map((row) => ({
        ...row,
        disabled: !!row.disabled,
        temporary: !!row.temporary,
        grants: JSON.parse(row.grants),
      }))
  }
  function validRecovery(value, account) {
    const rec = recovery.get()
    return rec?.account === account && rec.expires > Date.now() && codeMatches(value, rec.digest)
  }
  async function verify(user, value) {
    const usable = typeof value === 'string' && value.length <= 256
    const result = await hashPassword(usable ? value : '', user?.salt)
    requireValid(usable && user && !user.disabled && timingSafeEqual(result.hash, user.hash), 401)
  }
  function create(name, role, creds, grants, actor) {
    const id = randomUUID()
    requireValid(!lookup.get(name.toLowerCase()), 409)
    db.prepare(
      'INSERT INTO users(id,username,login,role,salt,hash,temporary,grants,created) VALUES(?,?,?,?,?,?,?,?,?)',
    ).run(
      id,
      name,
      name.toLowerCase(),
      role,
      creds.salt,
      creds.hash,
      Number(role === 'reader'),
      JSON.stringify(grants),
      Date.now(),
    )
    if (role === 'reader') db.prepare('INSERT INTO collections(id,name) VALUES(?,NULL)').run('user:' + id)
    log(actor ?? id, 'create', id)
    return id
  }
  function reset(id, creds, temporary) {
    db.prepare('UPDATE users SET salt=?,hash=?,temporary=?,revision=revision+1 WHERE id=?').run(
      creds.salt,
      creds.hash,
      Number(temporary),
      id,
    )
  }
  async function authenticate(action, data, key) {
    cleanup()
    requireValid(attempts.length < 8, 429)
    return bounded(async () => {
      try {
        if (action === 'setup') {
          requireValid(!admin.get(), 409)
          const name = accountName(data.username)
          const proof = () =>
            validRecovery(data.code, 'setup') ||
            (password
              ? codeMatches(data.code, digest(password))
              : codeMatches(data.code, initial.get()?.digest))
          requireValid(proof(), 401)
          requireValid(data.password !== data.code && data.password !== password)
          const creds = await hashPassword(secret(data.password))
          const file = !!initial.get()
          const id = transaction(() => {
            requireValid(!admin.get() && proof(), 409)
            const id = create(name, 'admin', creds, [])
            db.exec('DELETE FROM bootstrap; DELETE FROM recovery')
            return id
          })
          password = undefined
          if (file)
            try {
              unlinkSync(setupFile)
            } catch {
              /* Already invalidated in SQLite. */
            }
          return grant(id)
        }
        const owner = admin.get()
        requireValid(owner, 401)
        if (action === 'recover') {
          requireValid(validRecovery(data.code, owner.id), 401)
          requireValid(data.password !== data.code)
          const creds = await hashPassword(secret(data.password))
          transaction(() => {
            requireValid(validRecovery(data.code, owner.id), 401)
            reset(owner.id, creds, false)
            db.exec('DELETE FROM recovery')
            log(owner.id, 'recover', owner.id)
          })
          revoke(owner.id)
          return grant(owner.id)
        }
        if (action === 'password') {
          const current = session(key)
          requireValid(current, 401)
          const user = current.user
          await verify(user, data.current)
          requireValid(data.password !== data.current)
          const creds = await hashPassword(secret(data.password))
          requireValid(current.valid(), 401)
          transaction(() => {
            reset(user.id, creds, false)
            if (user.role === 'admin') db.exec('DELETE FROM recovery')
            log(user.id, 'password', user.id)
          })
          revoke(user.id)
          return grant(user.id)
        }
        requireValid(typeof data.username === 'string', 401)
        const user = lookup.get(accountName(data.username).toLowerCase())
        if (data.code !== undefined) {
          const ticket = tickets.get(user?.id)
          requireValid(
            ticket &&
              ticket.expires > Date.now() &&
              clients.has(ticket.source) &&
              !user.disabled &&
              codeMatches(data.code, ticket.hash),
            401,
          )
          tickets.delete(user.id)
          return grant(user.id, true)
        }
        await verify(user, data.password)
        requireValid(find.get(user.id)?.revision === user.revision, 401)
        return grant(user.id)
      } catch (e) {
        if (e.status === 401) attempts.push(Date.now())
        throw e
      }
    })
  }
  function pairing(key) {
    const current = session(key)
    requireValid(current && !current.user.temporary && !current.paired, 403)
    const code = randomBytes(6).toString('hex')
    tickets.set(current.user.id, { source: key, hash: digest(code), expires: Date.now() + 300000 })
    return { code }
  }
  async function manage(current, data) {
    requireValid(current?.user.role === 'admin' && current.valid(), 403)
    const actor = current.user.id
    const { action, id, revision } = data
    if (action === 'create') {
      const name = accountName(data.username)
      const creds = await bounded(() => hashPassword(secret(data.password)))
      requireValid(current.valid(), 401)
      transaction(() => create(name, 'reader', creds, grantsFor(mounts, data.grants ?? []), actor))
    } else {
      requireValid(typeof id === 'string')
      const row = find.get(id)
      requireValid(row?.role === 'reader', 403)
      requireValid(row.revision === revision, 409)
      const creds = action === 'reset' ? await bounded(() => hashPassword(secret(data.password))) : null
      requireValid(current.valid(), 401)
      transaction(() => {
        requireValid(find.get(id)?.revision === revision, 409)
        if (action === 'access') {
          const grants = grantsFor(mounts, data.grants)
          db.prepare('UPDATE users SET grants=?,revision=revision+1 WHERE id=?').run(
            JSON.stringify(grants),
            id,
          )
        } else if (action === 'disable' || action === 'enable') {
          db.prepare('UPDATE users SET disabled=?,revision=revision+1 WHERE id=?').run(
            Number(action === 'disable'),
            id,
          )
        } else if (action === 'reset') reset(id, creds, true)
        else requireValid(false)
        log(actor, action, id)
      })
      revoke(id)
    }
    return list()
  }
  return { session, profile, authenticate, manage, list, pairing, drop }
}
