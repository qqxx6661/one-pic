import { resourceReport, trendReading, trendRecorder } from './resources.mjs'
import { createServer } from 'node:http'
import { existsSync } from 'node:fs'
import { readerRoute } from './access.mjs'
import { minPasswordLength } from './accounts.mjs'
import { readFile } from 'node:fs/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { library, byteRange } from './library.mjs'
import { rapidOCR } from './rapidocr.mjs'
import { localInference } from './inference.mjs'
import { offlineOCR } from './offline-ocr.mjs'

const dist = fileURLToPath(new URL('../dist/', import.meta.url))

async function readJson(req, limit = 4096) {
  let body = ''
  req.setEncoding('utf8')
  for await (const chunk of req) {
    body += chunk
    if (body.length > limit) return { error: 413 }
  }
  try {
    return { data: JSON.parse(body) }
  } catch {
    return { error: 400 }
  }
}

// Never infer a trusted public origin from Host or X-Forwarded-*.
function parseOrigin(value) {
  const url = new URL(value)
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.origin !== value ||
    !/^[a-z0-9.-]+$/.test(url.hostname) ||
    url.hostname === '0.0.0.0'
  )
    throw Error('Set ONEPIC_ORIGIN to a single exact http(s) origin without a path or trailing slash')
  return url
}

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
  const index = await readFile(join(dist, 'index.html'), 'utf8')
  const fresh = !!database && !existsSync(database)
  const catalog = directory
    ? await library(directory, database, recognizer, scanDelayMs, previewOptions, livePhotos, ai, {
        ...maintenanceOptions,
        folderManagement: true,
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
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; frame-ancestors 'none'; media-src 'self' blob:; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; base-uri 'none'",
    )
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    const send = (code, body = '', type = 'text/plain') => {
      res.writeHead(code, { 'Content-Type': type })
      res.end(body)
    }
    const path = req.url.split('?')[0]
    const read = req.method === 'GET' || req.method === 'HEAD'
    const host = req.headers.host ?? ''
    const loopback = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host)
    if (read && path === '/healthz' && loopback) return send(200, 'ok')
    if (external ? host !== external.host : !loopback) return send(403)
    if (req.headers.origin && req.headers.origin !== (external?.origin ?? 'http://' + host)) return send(403)
    if (read && path === '/')
      return send(
        200,
        desktop
          ? html.replace(
              '<head>',
              '<head><meta name="desktop" content="' + (process.platform === 'win32' ? 'win' : 'mac') + '">',
            )
          : html,
        'text/html; charset=utf-8',
      )
    const type = { js: 'text/javascript', css: 'text/css', webp: 'image/webp', mp4: 'video/mp4' }[
      path.split('.').pop()
    ]
    if (
      read &&
      (/^\/assets\/[\w-]+\.(js|css)$/.test(path) || (!catalog && /^\/demo\/\d+\.(webp|mp4)$/.test(path)))
    ) {
      const bytes = await readFile(join(dist, path))
      if (type !== 'video/mp4') return send(200, bytes, type)
      res.setHeader('Accept-Ranges', 'bytes')
      const range = req.headers.range
      if (!range) return send(200, bytes, type)
      const part = byteRange(range, bytes.length)
      if (!part) {
        res.setHeader('Content-Range', 'bytes */' + bytes.length)
        return send(416)
      }
      res.setHeader('Content-Range', `bytes ${part.start}-${part.end}/${bytes.length}`)
      return send(206, bytes.subarray(part.start, part.end + 1), type)
    }
    if (!catalog || !path.startsWith('/api/')) return send(404)
    const token = req.headers.cookie?.match(/(?:^|;\s*)onepic=([a-f0-9]{64})(?:;|$)/)?.[1]
    const session = auth.session(token)
    const json = (data) => send(200, JSON.stringify(data), 'application/json')
    if (path === '/api/auth' && read) return json(auth.profile(session))
    const action = path.slice(5)
    if (['login', 'setup', 'recover', 'password', 'pair', 'logout', 'users'].includes(action)) {
      if (action === 'logout' && req.method === 'POST') {
        auth.drop(token)
        res.setHeader('Set-Cookie', 'onepic=' + cookieFlags + '; Max-Age=0')
        return send(204)
      }
      if (action === 'users') {
        if (!session) return send(401)
        if (session.user.role !== 'admin') return send(403)
        if (read) return json(auth.list())
      }
      if (req.method !== 'POST') return send(405)
      if (req.headers['content-type'] !== 'application/json') return send(415)
      const { data, error } = await readJson(req, action === 'users' ? 640 * 1024 : 4096)
      if (error || !data || typeof data !== 'object' || Array.isArray(data)) return send(error || 400)
      try {
        if (action === 'users') return json(await auth.manage(session, data))
        if (action === 'pair') return json(auth.pairing(token))
        if (desktop && action === 'setup' && auth.profile().phase === 'setup')
          data.code = (await readFile(join(dirname(database), 'setup-code.txt'), 'utf8')).trim()
        const freshToken = await auth.authenticate(action, data, token)
        auth.drop(token)
        res.setHeader('Set-Cookie', 'onepic=' + freshToken + cookieFlags + '; Max-Age=28800')
        return send(204)
      } catch (e) {
        return send([400, 401, 403, 404, 409, 429].includes(e.status) ? e.status : 500)
      }
    }
    if (!session) return send(401)
    if (session.user.temporary) return send(403)
    const reader = session.user.role === 'reader'
    if (reader && !readerRoute(path, req.method)) return send(403)
    const scope = session.scope()
    const permitted = (id) => !scope || scope.allows(id)
    const valid = () => session.valid() && (!scope || scope.unchanged())
    if (desktop && path === '/api/v1/desktop') {
      if (reader || req.method !== 'POST' || req.headers['content-type'] !== 'application/json')
        return send(403)
      const { data } = await readJson(req)
      if (data?.action === 'hardware' && typeof data.enabled === 'boolean' && desktop.enable && valid())
        return json(desktop.enable(data.enabled))
      if (data?.action === 'download' && desktop.download && !desktop.picking && valid()) {
        void desktop.download()
        return json(desktop.downloadStatus())
      }
      if (!data || Object.keys(data).length !== 1 || !['add', 'select', 'models'].includes(data.action))
        return send(400)
      if (desktop.picking || desktop.downloadStatus?.().phase === 'loading') return send(409)
      desktop.picking = true
      try {
        const config = await desktop.pick(data.action === 'select' ? 'add' : data.action)
        if (!config) return send(204)
        if (!valid()) return send(401)
        if (data.action === 'models') {
          await desktop.models(config)
          return json({ installed: true })
        }
        const id = await catalog.attach(config, valid, data.action === 'select')
        desktop.remember(config.nativeId)
        return json({ id })
      } catch (error) {
        return send(error.status || 409)
      } finally {
        desktop.picking = false
      }
    }
    if (path.startsWith('/api/v1/')) {
      const { ocr, previews } = catalog
      if (path === '/api/v1/tasks/failures') {
        if (req.method !== 'POST') return send(405)
        if (req.headers['content-type'] !== 'application/json') return send(415)
        const { data, error } = await readJson(req)
        if (error || !data) return send(error || 400)
        await catalog.prepare(true)
        if (!valid()) return send(401)
        try {
          const result = await catalog.failures(data)
          if (!valid()) return send(401)
          return json(result)
        } catch (err) {
          return send(err.status || 409)
        }
      }
      if (path === '/api/v1/priority') {
        if (req.method !== 'POST') return send(405)
        if (req.headers['content-type'] !== 'application/json') return send(415)
        const { data, error } = await readJson(req)
        if (error || !data) return send(error || 400)
        if (!valid()) return send(401)
        try {
          await catalog.reorder(data)
          return json(catalog.priorities())
        } catch (err) {
          return send(err.status || 409)
        }
      }
      if (path === '/api/v1/utilities') {
        if (!read) {
          if (req.method !== 'POST') return send(405)
          if (req.headers['content-type'] !== 'application/json') return send(415)
          const { data, error } = await readJson(req)
          if (error) return send(error)
          if (!valid()) return send(401)
          if (!['install', 'uninstall'].includes(data?.action) || data.confirm !== data.action)
            return send(400)
          if (data.discard !== undefined && typeof data.discard !== 'boolean') return send(400)
          if (data.plugin === 'thumbnails' && previews) {
            if (data.discard && (data.action !== 'uninstall' || data.confirmDiscard !== true))
              return send(400)
            previews.control(data.action, data.discard)
          } else return send(400)
        }
        return json({ thumbnails: previews?.installed })
      }
      if (path === '/api/v1/resources') {
        if (!read) {
          if (req.method !== 'POST') return send(405)
          if (req.headers['content-type'] !== 'application/json') return send(415)
          const { data, error } = await readJson(req)
          if (error) return send(error)
          if (!valid()) return send(401)
          if (data?.minutes !== undefined) {
            if (!catalog.schedule.set(data.minutes)) return send(400)
          } else if (!catalog.workload.set(data?.mode)) return send(400)
        }
        return json({
          ...(await resources()),
          locations: catalog.locations(),
          history: trends.samples(),
          dataPath: desktop
            ? process.platform === 'win32'
              ? '%LOCALAPPDATA%/One Pic/Data'
              : '~/Library/Containers/local.onepic.desktop/Data/Library/Application Support/One Pic'
            : maintenanceOptions?.containerPaths
              ? dirname(database)
              : undefined,
          modelBytes: desktop?.modelBytes?.(),
          previews: previews?.status(),
          workload: catalog.workload.status(),
          schedule: catalog.schedule.status(),
          pluginBytes: catalog.pluginBytes(),
          vision: ai ? catalog.vision.status() : undefined,
          duplicates: catalog.duplicates.status(),
          scenes: catalog.scenes.status(),
          videoVision: ai ? catalog.vision.video.status() : undefined,
        })
      }
      if (
        path === '/api/v1/duplicates/groups' ||
        path === '/api/v1/duplicates/batch' ||
        path === '/api/v1/scenes/batch' ||
        path === '/api/v1/inference' ||
        path === '/api/v1/search/vision' ||
        path === '/api/v1/vision/batch'
      ) {
        const { vision } = catalog
        const state = async () => ({
          configured: !!ai,
          desktopModels: desktop ? desktop.hasModels() : undefined,
          hardware: desktop?.hardware?.(),
          download: desktop?.downloadStatus?.(),
          online: !!(await ai?.status()),
          enhanced: ocr.enhanced,
          ...vision.status(),
          video: vision.video.status(),
          duplicates: catalog.duplicates.status(),
          scenes: catalog.scenes.status(),
        })
        if (read && path === '/api/v1/inference') {
          const info = await state()
          if (!valid()) return send(401)
          if (!reader) return json(info)
          const visible = (index) => ({ installed: index.installed, counts: {} })
          return json({
            configured: info.configured,
            online: info.online,
            ...visible(info),
            video: visible(info.video),
          })
        }
        if (req.method !== 'POST') return send(405)
        if (req.headers['content-type'] !== 'application/json') return send(415)
        const { data, error } = await readJson(req, 32 * 1024)
        if (error || !data || typeof data !== 'object') return send(error || 400)
        if (data.target !== undefined && !['photo', 'video', 'duplicates', 'scenes'].includes(data.target))
          return send(400)
        await catalog.prepare(true)
        if (!valid()) return send(401)
        try {
          if (path === '/api/v1/duplicates/groups') return json(catalog.duplicateGroups(data))
          if (path === '/api/v1/duplicates/batch') return json(await catalog.duplicateBatch(data))
          if (path === '/api/v1/scenes/batch') return json(await catalog.sceneBatch(data))
          const local =
            data.target === 'scenes'
              ? catalog.scenes
              : data.target === 'duplicates'
                ? catalog.duplicates
                : null
          if (path === '/api/v1/inference' && local) {
            if (data.discard !== undefined && typeof data.discard !== 'boolean') return send(400)
            if (data.discard && (data.action !== 'uninstall' || data.confirm !== 'discard')) return send(400)
            if (!local.configure(data.action, data.discard)) return send(400)
            return json(await state())
          }
          if (!ai) return send(409)
          if (
            desktop &&
            !desktop.hasModels() &&
            (path === '/api/v1/vision/batch' || path === '/api/v1/search/vision' || data.action === 'install')
          )
            return send(409)
          if (local) return send(400)
          if (path === '/api/v1/search/vision') {
            const stop = new AbortController()
            res.once('close', () => stop.abort())
            const results = await vision.search(data.query, stop.signal, data.broad, scope)
            if (!valid()) return send(401)
            return json({
              media: results
                .map(({ id, version, atMs }) => {
                  const item = catalog.describe(id, scope)
                  if (item?.version !== version) return null
                  return atMs == null
                    ? item
                    : {
                        ...item,
                        atMs,
                        poster: previews
                          ? '/api/v1/video-frame/' + id + '/' + version + '/' + atMs + '.jpg'
                          : item.poster,
                      }
                })
                .filter(Boolean),
            })
          }
          if (path === '/api/v1/vision/batch') return json(await catalog.visionBatch(data))
          if (data.action === 'enhanced') {
            if (data.target === 'video' || !ocr.setEnhanced(data.enabled)) return send(400)
          } else {
            if (data.discard && (data.action !== 'uninstall' || data.confirm !== 'discard')) return send(400)
            if (!(data.target === 'video' ? vision.video : vision).configure(data.action, data.discard))
              return send(400)
          }
          return json(await state())
        } catch (err) {
          return send([400, 403, 409].includes(err.status) ? err.status : 503)
        }
      }
      const progress = () => ocr.status(req.headers['x-onepic-compact'] === '1' ? [] : undefined)
      if (path === '/api/v1/upload') {
        if (req.method !== 'POST') return send(405)
        let data
        if (req.headers['content-type'] === 'application/octet-stream') {
          const buffers = []
          let n = 0
          for await (const buf of req) {
            if ((n += buf.length) > 2097152) return send(413)
            buffers.push(buf)
          }
          data = {
            action: 'chunk',
            chunk: Buffer.concat(buffers),
            offset: Number(req.headers['x-onepic-offset']),
            id: req.headers['x-onepic-upload'],
          }
        } else {
          if (req.headers['content-type'] !== 'application/json') return send(415)
          const body = await readJson(req)
          if (!body.data || !['preflight', 'start', 'finish', 'cancel', 'sync'].includes(body.data.action))
            return send(400)
          data = body.data
        }
        try {
          return json(await catalog.upload(data, scope, session.user.id, valid))
        } catch (e) {
          return send(
            e.status || 409,
            JSON.stringify({ error: e.status ? e.message : '写入失败，请检查存储位置和权限' }),
            'application/json',
          )
        }
      }
      if (path === '/api/v1/filing') {
        if (req.method !== 'POST' || req.headers['content-type'] !== 'application/json') return send(415)
        const { data, error } = await readJson(req, reader ? 65536 : 6 * 1024 * 1024)
        if (error || !data) return send(error || 400)
        try {
          if (data.action === 'trash') {
            const completed = await catalog.modify(
              data.media,
              'trash',
              { ...data, confirm: data.confirm },
              scope,
              valid,
            )
            return json({ ok: true, completed })
          }
          return json(await catalog.organize(data, scope, session.user.id, valid))
        } catch (e) {
          const code = e.status || (['EPERM', 'EACCES', 'EROFS'].includes(e.code) ? 403 : 409)
          return send(
            code,
            JSON.stringify({
              error: e.status
                ? e.message
                : code === 403
                  ? '没有写入权限'
                  : '无法操作，请检查目录、文件名和磁盘是否支持硬链接',
            }),
            'application/json',
          )
        }
      }
      if (path === '/api/v1/collections') {
        if (!read && req.method !== 'POST') return send(405)
        if (!read && req.headers['content-type'] !== 'application/json') return send(415)
        const body = read ? null : await readJson(req, 1152 * 1024)
        if (body?.error) return send(body.error)
        await catalog.prepare(true)
        if (!valid()) return send(401)
        try {
          if (
            !scope &&
            !read &&
            (body.data?.action === 'create' ||
              (body.data?.action === 'set' && body.data.album !== 'favorites'))
          )
            return send(409)
          return json(read ? catalog.collections.list(scope) : catalog.collections.update(body.data, scope))
        } catch (err) {
          if ([400, 403, 404, 409, 413].includes(err.status)) return send(err.status)
          throw err
        }
      }
      if (path === '/api/v1/media/insights') {
        if (req.method !== 'POST') return send(405)
        if (req.headers['content-type'] !== 'application/json') return send(415)
        const { data, error } = await readJson(req, 1024)
        if (error) return send(error)
        if (
          ![data?.id, data?.version].every((s) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s)) ||
          (data.timelineAt !== undefined &&
            (!Number.isSafeInteger(data.timelineAt) || data.timelineAt < 0 || data.timelineAt > 86400000)) ||
          (data.lane !== undefined && !['all', 'scenes', 'text', 'vision'].includes(data.lane)) ||
          (data.hideText !== undefined && typeof data.hideText !== 'boolean') ||
          ![data.textAfter, data.frameAfter, data.sceneAfter, data.offset].every(
            (n) => n === undefined || (Number.isSafeInteger(n) && n >= 0),
          )
        )
          return send(400)
        await catalog.prepare(true)
        if (!valid()) return send(401)
        const result = await catalog.insights(data, scope)
        if (!valid()) return send(401)
        return result ? json(result) : send(404)
      }
      if (path === '/api/v1/media/query') {
        if (req.method !== 'POST') return send(405)
        if (req.headers['content-type'] !== 'application/json') return send(415)
        const { data, error } = await readJson(req, 1152 * 1024)
        if (error) return send(error)
        await catalog.prepare(true)
        if (!valid()) return send(401)
        try {
          if (data?.ocr && !ocr.enabled) return send(404)
          return json(catalog.page(data, scope))
        } catch (err) {
          if (err.status === 400 || err.status === 409) return send(err.status)
          throw err
        }
      }
      if (previews && path === '/api/v1/previews') {
        if (read) return json(previews.status())
        if (req.method !== 'POST') return send(405)
        if (req.headers['content-type'] !== 'application/json') return send(415)
        const { data, error } = await readJson(req)
        if (error) return send(error)
        if (data?.action === 'clear' && data.confirm !== true) return send(400)
        if (['install', 'uninstall'].includes(data?.action)) return send(400)
        const state = previews.control(data?.action)
        return state ? json(state) : send(400)
      }
      const matchFrame = path.match(
        /^\/api\/v1\/video-frame\/([a-f0-9]{64})\/([a-f0-9]{64})\/(\d{1,8})\.jpg$/,
      )
      if (previews && matchFrame) {
        if (req.method !== 'GET') return send(405)
        const [, id, version, ms] = matchFrame
        const scene = () =>
          previews.installed && previews.mode !== 'paused' && catalog.scenes.hasFrame(id, version, Number(ms))
        const active = () => permitted(id) && (catalog.vision.hasFrame(id, version, Number(ms)) || scene())
        if (!active()) return send(404)
        const controller = new AbortController()
        res.once('close', () => controller.abort())
        const frame = await previews.read(
          id,
          version,
          controller.signal,
          scene() ? 'scene' : 'videoVision',
          false,
          Number(ms),
        )
        if (res.destroyed) return
        if (!valid()) return send(401)
        if (!active()) return send(404)
        return frame.status ? send(frame.status) : send(200, frame.jpeg, 'image/jpeg')
      }
      const cover = path.match(
        /^\/api\/v1\/(previews|display|motion)\/([a-f0-9]{64})\/([a-f0-9]{64})\.(jpg|mp4)$/,
      )
      if (previews && cover) {
        if (!permitted(cover[2])) return send(404)
        if ((cover[1] === 'motion') !== (cover[4] === 'mp4')) return send(404)
        if (req.method !== 'GET') return send(405)
        const controller = new AbortController()
        res.once('close', () => controller.abort())
        const frame = await previews.read(
          cover[2],
          cover[3],
          controller.signal,
          cover[1] === 'previews' ? 'thumb' : cover[1],
        )
        if (res.destroyed) return
        if (!valid()) return send(401)
        if (!permitted(cover[2])) return send(404)
        if (frame.status === 503) res.setHeader('Retry-After', '2')
        if (frame.status) return send(frame.status)
        res.setHeader('X-OnePic-Cache', frame.cache)
        if (frame.seconds) res.setHeader('X-OnePic-Duration', String(frame.seconds))
        return frame.mp4 ? send(200, frame.mp4, 'video/mp4') : send(200, frame.jpeg, 'image/jpeg')
      }
      if (read && path === '/api/v1/folders') return json({ ...catalog.folders(), offline: desktop?.offline })
      const browse = path.match(/^\/api\/v1\/folders\/([a-f0-9]{64})\/browse$/)
      if (browse) {
        if (req.method !== 'POST') return send(405)
        if (req.headers['content-type'] !== 'application/json') return send(415)
        const { data, error } = await readJson(req, 8192)
        if (error) return send(error)
        try {
          const entries = await catalog.browse(browse[1], data)
          if (!valid()) return send(401)
          return json(entries)
        } catch (err) {
          return send(err.status || (['EACCES', 'EPERM'].includes(err.code) ? 403 : 404))
        }
      }
      const folder = path.match(/^\/api\/v1\/folders\/([a-f0-9]{64})$/)
      const trash = path.match(/^\/api\/v1\/media\/([a-f0-9]{64})\/trash$/)
      const bin = path.match(/^\/api\/v1\/trash\/([a-f0-9-]{36})\/(restore|purge)$/)
      if (folder || trash || bin) {
        if (req.method !== 'POST') return send(405)
        if (req.headers['content-type'] !== 'application/json') return send(415)
        const { data, error } = await readJson(req, folder ? 640 * 1024 : 4096)
        if (error) return send(error)
        if (!valid()) return send(401)
        try {
          if (folder) await catalog.mount(folder[1], data, false)
          else if (trash) await catalog.modify(trash[1], 'trash', data)
          else await catalog.modify(bin[1], bin[2], data)
          return send(204)
        } catch (err) {
          if (['EACCES', 'EPERM', 'EROFS'].includes(err.code)) return send(403)
          return send(err.status || 409)
        }
      }
      if (read && path === '/api/v1/ocr') return json(progress())
      if (path === '/api/v1/ocr/status' || path === '/api/v1/ocr/batch') {
        if (req.method !== 'POST') return send(405)
        if (req.headers['content-type'] !== 'application/json') return send(415)
        const { data, error } = await readJson(req, 32 * 1024)
        if (error) return send(error)
        if (!valid()) return send(401)
        if (path.endsWith('/status')) {
          const ids = data?.ids
          if (
            !Array.isArray(ids) ||
            ids.length > 256 ||
            ids.some((id) => typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id))
          )
            return send(400)
          if (reader) {
            const info = ocr.status(ids.filter(scope.contains))
            return json({
              reader: true,
              engine: info.engine,
              photos: info.photos,
              stepMs: info.stepMs,
              jobs: info.jobs,
              backgroundRevision: catalog.backgroundRevision(),
            })
          }
          return json({
            ...ocr.status(ids),
            sync: catalog.sync(),
            policy: catalog.queuePolicy(),
            slots: catalog.workload.plan().slots,
            priority: catalog.priorities(),
            hold: catalog.workload.backgroundHold(),
            backgroundRevision: catalog.backgroundRevision(),
          })
        }
        if (!ocr.enabled) return send(404)
        try {
          return json(await catalog.batch(data))
        } catch (err) {
          return send(err.status || 409)
        }
      }
      if (path === '/api/v1/plugins/ocr/install') {
        if (req.method !== 'POST') return send(405)
        if (req.headers['content-type'] !== 'application/json') return send(415)
        const { data, error } = await readJson(req)
        if (error) return send(error)
        if (!valid()) return send(401)
        if (!['install', 'uninstall'].includes(data?.action) || data.confirm !== data.action) return send(400)
        if (data.discard && (data.action !== 'uninstall' || data.confirmDiscard !== true)) return send(400)
        return ocr.configure(data.action, data.discard) ? json(progress()) : send(409)
      }
      if (!ocr.enabled) return send(404)
      if (!read && req.headers['content-type'] !== 'application/json') return send(415)
      if (req.method === 'POST' && path === '/api/v1/plugins/ocr') {
        const { data, error } = await readJson(req)
        if (error || typeof data?.suspended !== 'boolean') return send(error || 400)
        ocr.suspend(data.suspended)
        return json(progress())
      }
      if (req.method === 'POST' && path === '/api/v1/search/ocr') {
        const { data, error } = await readJson(req)
        if (error) return send(error)
        if (!valid()) return send(401)
        const result = await ocr.search(data ?? {}, scope)
        if (!valid()) return send(401)
        if (!result) return send(400)
        if (data.includeMedia === true) {
          const ids = new Set(result.hits.map((hit) => hit.mediaId))
          result.media = Array.from(ids, (id) => catalog.describe(id, scope)).filter(Boolean)
        }
        return json(result)
      }
      const preview = path.match(/^\/api\/v1\/ocr\/([a-f0-9]{64})\/(\d{1,8})\.jpg$/)
      if (read && preview) {
        if (!permitted(preview[1])) return send(404)
        const bytes = await ocr.preview(preview[1], Number(preview[2]))
        if (!valid()) return send(401)
        if (!permitted(preview[1])) return send(404)
        return bytes ? send(200, bytes, 'image/jpeg') : send(404)
      }
      const task = path.match(/^\/api\/v1\/ocr\/([a-f0-9]{64})(\/pause)?$/)
      if (!task) return send(404)
      const action =
        req.method === 'DELETE' && !task[2]
          ? 'delete'
          : req.method === 'POST'
            ? task[2]
              ? 'pause'
              : 'start'
            : null
      if (!action) return send(405)
      return ocr.change(task[1], action) ? json(progress()) : send(404)
    }
    if (!read) return send(405)
    if (path === '/api/media') {
      if (reader) {
        if (req.headers['x-onepic-catalog'] !== 'cached') return send(403)
        await catalog.prepare(true)
        if (!valid()) return send(401)
        const counts = catalog.page({ limit: 1 }, scope)
        res.setHeader('X-OnePic-Background', String(catalog.backgroundRevision()))
        res.setHeader('X-OnePic-Videos', String(counts.videos))
        res.setHeader('X-OnePic-Items', String(counts.total))
        return res.end()
      }
      const cached = req.headers['x-onepic-catalog'] === 'cached'
      if (req.method === 'HEAD' && !cached) {
        if (!(await catalog.manual())) {
          res.setHeader(
            'Retry-After',
            String(Math.max(1, Math.ceil((catalog.sync().retryAt - Date.now()) / 1000))),
          )
          return send(429)
        }
      } else await catalog.prepare(cached)
      res.setHeader('X-OnePic-Sync', JSON.stringify(catalog.sync()))
      res.setHeader('X-OnePic-Background', String(catalog.backgroundRevision()))
      res.setHeader('X-OnePic-Scan', JSON.stringify(catalog.scanStats()))
      res.setHeader('Content-Type', 'application/json')
      if (req.method === 'HEAD') {
        const counts = catalog.counts()
        res.setHeader('X-OnePic-Videos', String(counts.videos))
        res.setHeader('X-OnePic-Items', String(counts.total))
        return res.end()
      }
      return pipeline(catalog.json(), res)
    }
    if (!/^\/api\/file\/[a-f0-9]{64}$/.test(path)) return send(404)
    if (!permitted(path.slice(10))) return send(404)
    const file = await catalog.open(path.slice(10)).catch(() => null)
    if (!file) return send(404)
    const { handle, size } = file
    try {
      if (!valid()) return send(401)
      if (!permitted(path.slice(10))) return send(404)
      session.watch(res)
      res.setHeader('Accept-Ranges', 'bytes')
      const range = req.headers.range
      const part = range ? byteRange(range, size) : undefined
      if (range && !part) {
        res.setHeader('Content-Range', 'bytes */' + size)
        return send(416)
      }
      if (part) res.setHeader('Content-Range', `bytes ${part.start}-${part.end}/${size}`)
      res.writeHead(part ? 206 : 200, {
        'Content-Type': file.type,
        'Content-Length': part ? part.end - part.start + 1 : size,
      })
      if (req.method === 'HEAD' || !size) {
        res.end()
        return
      }
      await pipeline(handle.createReadStream({ ...part, autoClose: false }), res)
    } finally {
      await handle.close()
    }
  }
  const app = createServer((req, res) =>
    serve(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500)
      res.end()
    }),
  )
  app.once('close', () => {
    trends?.close()
    catalog?.close()
  })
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
  app.listen(port, origin ? '0.0.0.0' : '127.0.0.1', () =>
    console.log(
      `One Pic · ${directory || mounts ? '私人图库' : '示例模式'} · ${origin || 'http://127.0.0.1:' + port}`,
    ),
  )
}
