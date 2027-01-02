import { createServer } from 'node:http'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { join } from 'node:path'
import { resourceReport, trendReading, trendRecorder } from './resources.mjs'
import { readerRoute } from './access.mjs'
import { minPasswordLength } from './accounts.mjs'
import { library } from './library.mjs'
import { rapidOCR } from './rapidocr.mjs'
import { localInference } from './inference.mjs'
import { offlineOCR } from './offline-ocr.mjs'
import { applySecurityHeaders, parseOrigin, serveStatic } from './route-http.mjs'
import { handleAuth } from './route-auth.mjs'
import { handlePluginRoutes } from './route-plugins.mjs'
import { handleMediaRoutes } from './route-media.mjs'
import { createLogger, defaultLogger } from './logger.mjs'

const dist = fileURLToPath(new URL('../dist/', import.meta.url))

export async function createApp({
  directory,
  mounts,
  password,
  database,
  recognizer,
  origin,
  scanDelayMs,
  previewOptions,
  livePhotos,
  ai,
  maintenanceOptions,
  desktop,
  logger,
}) {
  if (desktop) {
    if (origin || mounts || !Array.isArray(directory) || !/^[a-f0-9]{64}$/.test(desktop.secret))
      throw Error('Invalid desktop configuration')
    maintenanceOptions = { ...maintenanceOptions, desktop }
  }
  const external = origin === undefined ? null : parseOrigin(origin)
  const cookieFlags =
    '; Path=/; HttpOnly; SameSite=Strict' + (external?.protocol === 'https:' ? '; Secure' : '')
  if (mounts !== undefined) {
    if (directory || !Array.isArray(mounts)) throw Error('Configure one media source list')
    directory = mounts.map(({ path, name, allowWrite, shared }) => ({ path, name, allowWrite, shared }))
  }
  if (external && !directory) throw Error('Network access requires a private directory')
  if (
    directory &&
    password !== undefined &&
    (typeof password !== 'string' || password.length < minPasswordLength)
  )
    throw Error(
      `Set ONEPIC_PASSWORD to at least ${minPasswordLength} characters before opening a private directory.`,
    )
  const log = logger ?? (process.env.NODE_ENV === 'test' || process.argv.some((a) => a.includes('.test.')) ? createLogger({ silent: true }) : defaultLogger)
  const index = await readFile(join(dist, 'index.html'), 'utf8')
  const fresh = !!database && !existsSync(database)
  const catalog = directory
    ? await library(directory, database, recognizer, scanDelayMs, previewOptions, livePhotos, ai, {
        ...maintenanceOptions,
        folderManagement: true,
        logger: log,
      })
    : null
  const resources = catalog && resourceReport(database, catalog.workload.sample, ai)
  const trends = catalog && trendRecorder(() => trendReading(database, catalog.workload.sample))
  let auth
  try {
    auth = catalog?.accounts({ fresh, password })
  } catch (err) {
    catalog?.close()
    throw err
  }
  const mode = catalog?.previews ? 'previews' : 'on'
  const html = catalog ? index.replace('<head>', '<head><meta name="disk" content="' + mode + '">') : index

  async function serve(req, res) {
    if (
      desktop &&
      (req.headers.host !== '127.0.0.1:' + req.socket.localPort ||
        !req.headers.cookie?.split(/;\s*/).includes('onepicDesktop=' + desktop.secret))
    ) {
      res.writeHead(403)
      return res.end()
    }
    applySecurityHeaders(res)
    const startedAt = Date.now()
    const send = (code, body = '', type = 'text/plain') => {
      res.writeHead(code, { 'Content-Type': type })
      res.end(body)
      const ms = Date.now() - startedAt
      if (path.startsWith('/api/') && path !== '/api/v1/logs') {
        if (code >= 500) log.error('http', 'api server error', { method: req.method, path, code, ms })
        else if (code === 401 || code === 403)
          log.warn('http', 'api access denied', { method: req.method, path, code, ms })
        else if (ms >= 2000) log.warn('http', 'slow api request', { method: req.method, path, code, ms })
        else log.debug('http', 'api request', { method: req.method, path, code, ms })
      }
    }
    const path = req.url.split('?')[0]
    const read = req.method === 'GET' || req.method === 'HEAD'
    const host = req.headers.host ?? ''
    const loopback = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host)
    if (read && path === '/healthz' && loopback) return send(200, 'ok')
    if (external ? host !== external.host : !loopback) return send(403)
    if (req.headers.origin && req.headers.origin !== (external?.origin ?? 'http://' + host)) return send(403)
    if (await serveStatic({ req, res, path, read, dist, catalog, desktop, html, send })) return
    if (!catalog || !path.startsWith('/api/')) return send(404)
    const token = req.headers.cookie?.match(/(?:^|;\s*)onepic=([a-f0-9]{64})(?:;|$)/)?.[1]
    const session = auth.session(token)
    const json = (data) => send(200, JSON.stringify(data), 'application/json')
    const baseCtx = {
      req,
      res,
      path,
      read,
      auth,
      token,
      session,
      cookieFlags,
      desktop,
      database,
      catalog,
      resources,
      trends,
      ai,
      maintenanceOptions,
      send,
      json,
      logger: log,
    }
    if (await handleAuth(baseCtx)) return
    if (!session) return send(401)
    if (session.user.temporary) return send(403)
    const reader = session.user.role === 'reader'
    if (reader && !readerRoute(path, req.method)) return send(403)
    const scope = session.scope()
    const ctx = {
      ...baseCtx,
      reader,
      scope,
      permitted: (id) => !scope || scope.allows(id),
      valid: () => session.valid() && (!scope || scope.unchanged()),
    }
    if (await handleMediaRoutes(ctx)) return
    if (path.startsWith('/api/v1/') && (await handlePluginRoutes(ctx))) return
    return send(404)
  }

  const app = createServer((req, res) =>
    serve(req, res).catch((err) => {
      const reqPath = req.url?.split('?')[0]
      log.error('http', 'unhandled request error', {
        method: req.method,
        path: reqPath,
        error: err,
      })
      if (!res.headersSent) res.writeHead(500)
      res.end()
    }),
  )
  app.once('close', () => {
    trends?.close()
    catalog?.close()
  })
  app.warm = () => catalog?.prepare(true)
  return app
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const directory = process.env.ONEPIC_MEDIA
  const mounts = process.env.ONEPIC_MOUNTS ? JSON.parse(process.env.ONEPIC_MOUNTS) : undefined
  const state = process.env.ONEPIC_DATA || '.onepic'
  const origin = process.env.ONEPIC_ORIGIN
  if (process.argv.includes('--nas') && (!origin || process.getuid?.() === 0))
    throw Error('NAS mode requires ONEPIC_ORIGIN and a non-root user')
  let password = process.env.ONEPIC_PASSWORD
  const legacyFile =
    process.env.ONEPIC_PASSWORD_FILE ??
    (process.argv.includes('--nas') && existsSync('/run/secrets/onepic') ? '/run/secrets/onepic' : undefined)
  if (legacyFile) {
    if (password !== undefined) throw Error('Configure only one password source')
    password = (await readFile(legacyFile, 'utf8')).replace(/\r?\n$/, '')
    if (/[\r\n\0]/.test(password) || password.length > 512) throw Error('Invalid ONEPIC_PASSWORD_FILE')
  }
  const app = await createApp({
    directory,
    origin,
    previewOptions:
      process.argv.includes('--nas') || process.env.ONEPIC_PREVIEWS === '1'
        ? {
            limitMiB: Number(process.env.ONEPIC_PREVIEW_CACHE_MB ?? 256),
            delayMs: Number(process.env.ONEPIC_PREVIEW_DELAY_MS ?? 120),
          }
        : undefined,
    ai: process.env.ONEPIC_LOCAL_AI === '1' ? localInference() : undefined,
    maintenanceOptions: {
      containerPaths: process.argv.includes('--nas'),
      reserveMiB: Number(process.env.ONEPIC_RESERVE_MB ?? 512),
    },
    livePhotos: process.env.ONEPIC_LIVE_PHOTOS !== '0',
    scanDelayMs: Number(process.env.ONEPIC_SCAN_DELAY_MS ?? 0),
    mounts,
    password,
    database: join(state, 'library.sqlite'),
    recognizer: process.env.ONEPIC_OCR_PYTHON
      ? rapidOCR(process.env.ONEPIC_OCR_PYTHON)
      : process.env.ONEPIC_BUNDLED_OCR === '1'
        ? offlineOCR
        : undefined,
  })
  process.once('SIGTERM', () => app.close())
  const port = Number(process.env.PORT || 4173)
  app.listen(port, origin ? '0.0.0.0' : '127.0.0.1', () => {
    const line = `One Pic · ${directory || mounts ? '私人图库' : '示例模式'} · ${origin || 'http://127.0.0.1:' + port}`
    console.log(line)
    defaultLogger.info('server', 'listening', {
      mode: directory || mounts ? 'private' : 'demo',
      port,
      logLevel: defaultLogger.level(),
    })
    void app.warm?.()?.catch((err) => defaultLogger.warn('scan', 'startup warm failed', { error: err }))
  })
}
