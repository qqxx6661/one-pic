import { pipeline } from 'node:stream/promises'
import { byteRange } from './library.mjs'
import { readJson } from './route-http.mjs'

export async function handleMediaRoutes(ctx) {
  const { req, res, path, read, catalog, desktop, session, reader, scope, permitted, valid, send, json } = ctx
  const { ocr, previews } = catalog

  if (desktop && path === '/api/v1/desktop') {
    if (reader || req.method !== 'POST' || req.headers['content-type'] !== 'application/json')
      return send(403), true
    const { data } = await readJson(req)
    if (data?.action === 'hardware' && typeof data.enabled === 'boolean' && desktop.enable && valid())
      return json(desktop.enable(data.enabled)), true
    if (data?.action === 'download' && desktop.download && !desktop.picking && valid()) {
      void desktop.download()
      return json(desktop.downloadStatus()), true
    }
    if (!data || Object.keys(data).length !== 1 || !['add', 'select', 'models'].includes(data.action))
      return send(400), true
    if (desktop.picking || desktop.downloadStatus?.().phase === 'loading') return send(409), true
    desktop.picking = true
    try {
      const config = await desktop.pick(data.action === 'select' ? 'add' : data.action)
      if (!config) return send(204), true
      if (!valid()) return send(401), true
      if (data.action === 'models') {
        await desktop.models(config)
        return json({ installed: true }), true
      }
      const id = await catalog.attach(config, valid, data.action === 'select')
      desktop.remember(config.nativeId)
      return json({ id }), true
    } catch (error) {
      return send(error.status || 409), true
    } finally {
      desktop.picking = false
    }
  }

  if (path === '/api/v1/upload') {
    if (req.method !== 'POST') return send(405), true
    let data
    if (req.headers['content-type'] === 'application/octet-stream') {
      const buffers = []
      let n = 0
      for await (const buf of req) {
        if ((n += buf.length) > 2097152) return send(413), true
        buffers.push(buf)
      }
      data = {
        action: 'chunk',
        chunk: Buffer.concat(buffers),
        offset: Number(req.headers['x-onepic-offset']),
        id: req.headers['x-onepic-upload'],
      }
    } else {
      if (req.headers['content-type'] !== 'application/json') return send(415), true
      const body = await readJson(req)
      if (!body.data || !['preflight', 'start', 'finish', 'cancel', 'sync'].includes(body.data.action))
        return send(400), true
      data = body.data
    }
    try {
      json(await catalog.upload(data, scope, session.user.id, valid))
    } catch (e) {
      send(
        e.status || 409,
        JSON.stringify({ error: e.status ? e.message : '写入失败，请检查存储位置和权限' }),
        'application/json',
      )
    }
    return true
  }

  if (path === '/api/v1/filing') {
    if (req.method !== 'POST' || req.headers['content-type'] !== 'application/json') return send(415), true
    const { data, error } = await readJson(req, reader ? 65536 : 6 * 1024 * 1024)
    if (error || !data) return send(error || 400), true
    try {
      if (data.action === 'trash') {
        const completed = await catalog.modify(
          data.media,
          'trash',
          { ...data, confirm: data.confirm },
          scope,
          valid,
        )
        return json({ ok: true, completed }), true
      }
      json(await catalog.organize(data, scope, session.user.id, valid))
    } catch (e) {
      const code = e.status || (['EPERM', 'EACCES', 'EROFS'].includes(e.code) ? 403 : 409)
      send(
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
    return true
  }

  if (path === '/api/v1/collections') {
    if (!read && req.method !== 'POST') return send(405), true
    if (!read && req.headers['content-type'] !== 'application/json') return send(415), true
    const body = read ? null : await readJson(req, 1152 * 1024)
    if (body?.error) return send(body.error), true
    await catalog.prepare(true)
    if (!valid()) return send(401), true
    try {
      if (
        !scope &&
        !read &&
        (body.data?.action === 'create' ||
          (body.data?.action === 'set' && body.data.album !== 'favorites'))
      )
        return send(409), true
      json(read ? catalog.collections.list(scope) : catalog.collections.update(body.data, scope))
    } catch (err) {
      if ([400, 403, 404, 409, 413].includes(err.status)) return send(err.status), true
      throw err
    }
    return true
  }

  if (path === '/api/v1/media/insights') {
    if (req.method !== 'POST') return send(405), true
    if (req.headers['content-type'] !== 'application/json') return send(415), true
    const { data, error } = await readJson(req, 1024)
    if (error) return send(error), true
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
      return send(400), true
    await catalog.prepare(true)
    if (!valid()) return send(401), true
    const result = await catalog.insights(data, scope, session.user.id)
    if (!valid()) return send(401), true
    result ? json(result) : send(404)
    return true
  }

  if (path === '/api/v1/map/points') {
    if (req.method !== 'POST') return send(405), true
    await catalog.prepare(true)
    if (!valid()) return send(401), true
    json(catalog.mapPoints(scope))
    return true
  }

  if (path === '/api/v1/map/backfill') {
    if (reader) return send(403), true
    if (req.method !== 'POST') return send(405), true
    await catalog.prepare(true)
    if (!valid()) return send(401), true
    json(catalog.startMapBackfill())
    return true
  }

  if (path === '/api/v1/media/query') {
    if (req.method !== 'POST') return send(405), true
    if (req.headers['content-type'] !== 'application/json') return send(415), true
    const { data, error } = await readJson(req, 1152 * 1024)
    if (error) return send(error), true
    await catalog.prepare(true)
    if (!valid()) return send(401), true
    try {
      if (data?.ocr && !ocr.enabled) return send(404), true
      json(catalog.page(data, scope))
    } catch (err) {
      if (err.status === 400 || err.status === 409) return send(err.status), true
      throw err
    }
    return true
  }

  if (previews && path === '/api/v1/previews') {
    if (read) return json(previews.status()), true
    if (req.method !== 'POST') return send(405), true
    if (req.headers['content-type'] !== 'application/json') return send(415), true
    const { data, error } = await readJson(req)
    if (error) return send(error), true
    if (data?.action === 'clear' && data.confirm !== true) return send(400), true
    if (['install', 'uninstall'].includes(data?.action)) return send(400), true
    const state = previews.control(data?.action)
    state ? json(state) : send(400)
    return true
  }

  const matchFrame = path.match(/^\/api\/v1\/video-frame\/([a-f0-9]{64})\/([a-f0-9]{64})\/(\d{1,8})\.jpg$/)
  if (previews && matchFrame) {
    if (req.method !== 'GET') return send(405), true
    const [, id, version, ms] = matchFrame
    const scene = () =>
      previews.installed && previews.mode !== 'paused' && catalog.scenes.hasFrame(id, version, Number(ms))
    const active = () => permitted(id) && (catalog.vision.hasFrame(id, version, Number(ms)) || scene())
    if (!active()) return send(404), true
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
    if (res.destroyed) return true
    if (!valid()) return send(401), true
    if (!active()) return send(404), true
    frame.status ? send(frame.status) : send(200, frame.jpeg, 'image/jpeg')
    return true
  }

  const cover = path.match(/^\/api\/v1\/(previews|display|motion)\/([a-f0-9]{64})\/([a-f0-9]{64})\.(jpg|mp4)$/)
  if (previews && cover) {
    if (!permitted(cover[2])) return send(404), true
    if ((cover[1] === 'motion') !== (cover[4] === 'mp4')) return send(404), true
    if (req.method !== 'GET') return send(405), true
    const controller = new AbortController()
    res.once('close', () => controller.abort())
    const frame = await previews.read(
      cover[2],
      cover[3],
      controller.signal,
      cover[1] === 'previews' ? 'thumb' : cover[1],
    )
    if (res.destroyed) return true
    if (!valid()) return send(401), true
    if (!permitted(cover[2])) return send(404), true
    if (frame.status === 503) res.setHeader('Retry-After', '2')
    if (frame.status) return send(frame.status), true
    res.setHeader('X-OnePic-Cache', frame.cache)
    if (frame.seconds) res.setHeader('X-OnePic-Duration', String(frame.seconds))
    frame.mp4 ? send(200, frame.mp4, 'video/mp4') : send(200, frame.jpeg, 'image/jpeg')
    return true
  }

  if (read && path === '/api/v1/folders')
    return json({ ...catalog.folders(), offline: desktop?.offline }), true

  const browse = path.match(/^\/api\/v1\/folders\/([a-f0-9]{64})\/browse$/)
  if (browse) {
    if (req.method !== 'POST') return send(405), true
    if (req.headers['content-type'] !== 'application/json') return send(415), true
    const { data, error } = await readJson(req, 8192)
    if (error) return send(error), true
    try {
      const entries = await catalog.browse(browse[1], data)
      if (!valid()) return send(401), true
      json(entries)
    } catch (err) {
      send(err.status || (['EACCES', 'EPERM'].includes(err.code) ? 403 : 404))
    }
    return true
  }

  const folder = path.match(/^\/api\/v1\/folders\/([a-f0-9]{64})$/)
  const trash = path.match(/^\/api\/v1\/media\/([a-f0-9]{64})\/trash$/)
  const bin = path.match(/^\/api\/v1\/trash\/([a-f0-9-]{36})\/(restore|purge)$/)
  if (folder || trash || bin) {
    if (req.method !== 'POST') return send(405), true
    if (req.headers['content-type'] !== 'application/json') return send(415), true
    const { data, error } = await readJson(req, folder ? 640 * 1024 : 4096)
    if (error) return send(error), true
    if (!valid()) return send(401), true
    try {
      if (folder) await catalog.mount(folder[1], data, false)
      else if (trash) await catalog.modify(trash[1], 'trash', data)
      else await catalog.modify(bin[1], bin[2], data)
      send(204)
    } catch (err) {
      if (['EACCES', 'EPERM', 'EROFS'].includes(err.code)) return send(403), true
      send(err.status || 409)
    }
    return true
  }

  if (path.startsWith('/api/v1/')) return false
  if (!read) return send(405), true

  if (path === '/api/media') {
    if (reader) {
      if (req.headers['x-onepic-catalog'] !== 'cached') return send(403), true
      await catalog.prepare(true)
      if (!valid()) return send(401), true
      const counts = catalog.page({ limit: 1 }, scope)
      res.setHeader('X-OnePic-Background', String(catalog.backgroundRevision()))
      res.setHeader('X-OnePic-Videos', String(counts.videos))
      res.setHeader('X-OnePic-Items', String(counts.total))
      res.end()
      return true
    }
    const cached = req.headers['x-onepic-catalog'] === 'cached'
    if (req.method === 'HEAD' && !cached) {
      if (!(await catalog.manual())) {
        res.setHeader(
          'Retry-After',
          String(Math.max(1, Math.ceil((catalog.sync().retryAt - Date.now()) / 1000))),
        )
        return send(429), true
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
      res.end()
      return true
    }
    await pipeline(catalog.json(), res)
    return true
  }

  if (!/^\/api\/file\/[a-f0-9]{64}$/.test(path)) return send(404), true
  if (!permitted(path.slice(10))) return send(404), true
  const file = await catalog.open(path.slice(10)).catch(() => null)
  if (!file) return send(404), true
  const { handle, size } = file
  try {
    if (!valid()) return send(401), true
    if (!permitted(path.slice(10))) return send(404), true
    session.watch(res)
    res.setHeader('Accept-Ranges', 'bytes')
    const range = req.headers.range
    const part = range ? byteRange(range, size) : undefined
    if (range && !part) {
      res.setHeader('Content-Range', 'bytes */' + size)
      return send(416), true
    }
    if (part) res.setHeader('Content-Range', `bytes ${part.start}-${part.end}/${size}`)
    res.writeHead(part ? 206 : 200, {
      'Content-Type': file.type,
      'Content-Length': part ? part.end - part.start + 1 : size,
    })
    if (req.method === 'HEAD' || !size) {
      res.end()
      return true
    }
    await pipeline(handle.createReadStream({ ...part, autoClose: false }), res)
  } finally {
    await handle.close()
  }
  return true
}
