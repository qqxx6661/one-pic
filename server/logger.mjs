// Lightweight structured 4-level logger (error / warn / info / debug) with
// strict sensitive-field redaction, bounded in-memory ring buffer, and optional
// SQLite level persistence for live runtime hot-switching without restart.

export const LOG_LEVELS = ['error', 'warn', 'info', 'debug']
const RANK = Object.fromEntries(LOG_LEVELS.map((l, i) => [l, i]))
const SENSITIVE_KEY = /pass|secret|token|cookie|auth|code|key|hash|salt|grant|credential|session/i

function normalizeLevel(value, fallback = 'info') {
  if (typeof value !== 'string') return fallback
  const lower = value.trim().toLowerCase()
  return lower in RANK ? lower : fallback
}

export function redact(value, depth = 0) {
  if (value == null) return value
  if (typeof value === 'string') return value.length > 300 ? value.slice(0, 300) + '…' : value
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (value instanceof Error) {
    return {
      name: value.name,
      message: redact(value.message, depth + 1),
      ...(value.code !== undefined ? { code: value.code } : {}),
      ...(value.status !== undefined ? { status: value.status } : {}),
    }
  }
  if (depth >= 3) return '[…]'
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => redact(item, depth + 1))
  if (typeof value === 'object') {
    const out = {}
    for (const [k, v] of Object.entries(value).slice(0, 30)) {
      if (v === undefined) continue
      out[k] = SENSITIVE_KEY.test(k) ? '[REDACTED]' : redact(v, depth + 1)
    }
    return out
  }
  return String(value).slice(0, 120)
}

export function createLogger({
  level = process.env.ONEPIC_LOG_LEVEL || 'info',
  maxEntries = 1000,
  sink,
  silent = false,
} = {}) {
  let current = normalizeLevel(level, 'info')
  let seq = 0
  let db = null
  const buffer = []

  function attachDb(database) {
    db = database
    db.exec(
      'CREATE TABLE IF NOT EXISTS log_settings(id INTEGER PRIMARY KEY CHECK(id=1), level TEXT NOT NULL)',
    )
    const saved = db.prepare('SELECT level FROM log_settings WHERE id=1').get()?.level
    if (saved && saved in RANK) current = saved
  }

  function setLevel(next) {
    if (typeof next !== 'string' || !(next.trim().toLowerCase() in RANK)) return false
    const normalized = next.trim().toLowerCase()
    current = normalized
    if (db) {
      db.prepare('INSERT OR REPLACE INTO log_settings(id, level) VALUES(1, ?)').run(normalized)
    }
    write('info', 'logger', 'log level updated', { level: normalized }, true)
    return true
  }

  function write(lvl, module, message, meta, force = false) {
    if (!(lvl in RANK)) return
    if (!force && RANK[lvl] > RANK[current]) return
    const entry = {
      seq: ++seq,
      at: new Date().toISOString(),
      level: lvl,
      module: String(module || 'app').slice(0, 32),
      message: redact(String(message ?? '')),
      ...(meta !== undefined ? { meta: redact(meta) } : {}),
    }
    buffer.push(entry)
    if (buffer.length > maxEntries) buffer.splice(0, buffer.length - maxEntries)
    if (!silent) {
      const line =
        `[${entry.at}] [${lvl.toUpperCase()}] [${entry.module}] ${entry.message}` +
        (entry.meta !== undefined ? ' ' + JSON.stringify(entry.meta) : '')
      if (sink) sink(lvl, line, entry)
      else if (lvl === 'error' || lvl === 'warn') console.error(line)
      else console.log(line)
    }
  }

  function query({ level: filterLevel, module: filterModule, limit = 200 } = {}) {
    const cap = Math.max(1, Math.min(maxEntries, Number(limit) || 200))
    const wantLevel = filterLevel && filterLevel in RANK ? filterLevel : null
    const wantMod = typeof filterModule === 'string' && filterModule.trim() ? filterModule.trim() : null
    const entries = []
    for (let i = buffer.length - 1; i >= 0 && entries.length < cap; i--) {
      const row = buffer[i]
      if (wantLevel && row.level !== wantLevel) continue
      if (wantMod && row.module !== wantMod) continue
      entries.push(row)
    }
    return {
      level: current,
      levels: LOG_LEVELS,
      total: buffer.length,
      entries,
    }
  }

  function clear() {
    buffer.length = 0
  }

  return {
    attachDb,
    level: () => current,
    setLevel,
    query,
    clear,
    log: (lvl, mod, msg, meta) => write(lvl, mod, msg, meta),
    error: (mod, msg, meta) => write('error', mod, msg, meta),
    warn: (mod, msg, meta) => write('warn', mod, msg, meta),
    info: (mod, msg, meta) => write('info', mod, msg, meta),
    debug: (mod, msg, meta) => write('debug', mod, msg, meta),
  }
}

export const defaultLogger = createLogger({
  silent: process.env.NODE_ENV === 'test' || process.argv.some((a) => a.includes('.test.')),
})
