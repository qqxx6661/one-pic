import { dirname } from 'node:path'
import { readJson } from './route-http.mjs'

const inferenceRoutes = new Set([
  '/api/v1/duplicates/groups',
  '/api/v1/duplicates/batch',
  '/api/v1/scenes/batch',
  '/api/v1/faces/batch',
  '/api/v1/faces/people',
  '/api/v1/faces/media',
  '/api/v1/faces/manage',
  '/api/v1/inference',
  '/api/v1/search/vision',
  '/api/v1/vision/batch',
])

export async function handlePluginRoutes(ctx) {
  const {
    req,
    res,
    path,
    read,
    catalog,
    resources,
    trends,
    ai,
    desktop,
    database,
    maintenanceOptions,
    reader,
    session,
    scope,
    permitted,
    valid,
    send,
    json,
    logger,
  } = ctx
  const { ocr, previews } = catalog
  const progress = () => ocr.status(req.headers['x-onepic-compact'] === '1' ? [] : undefined)

  if (path === '/api/v1/logs') {
    if (reader) return send(403), true
    if (read) {
      const url = new URL(req.url, 'http://localhost')
      const level = url.searchParams.get('level') || undefined
      const module = url.searchParams.get('module') || undefined
      const limit = Number(url.searchParams.get('limit') || 200)
      return json(logger.query({ level, module, limit })), true
    }
    if (req.method !== 'POST') return send(405), true
    if (req.headers['content-type'] !== 'application/json') return send(415), true
    const { data, error } = await readJson(req)
    if (error || !data) return send(error || 400), true
    if (!valid()) return send(401), true
    if (data.action === 'level') {
      if (!logger.setLevel(data.level)) return send(400), true
      return json({ ok: true, level: logger.level() }), true
    }
    if (data.action === 'clear') {
      logger.clear()
      return json({ ok: true, level: logger.level() }), true
    }
    return send(400), true
  }

  if (path === '/api/v1/tasks/failures') {
    if (req.method !== 'POST') return send(405), true
    if (req.headers['content-type'] !== 'application/json') return send(415), true
    const { data, error } = await readJson(req)
    if (error || !data) return send(error || 400), true
    await catalog.prepare(true)
    if (!valid()) return send(401), true
    try {
      const result = await catalog.failures(data)
      if (!valid()) return send(401), true
      json(result)
    } catch (err) {
      send(err.status || 409)
    }
    return true
  }

  if (path === '/api/v1/priority') {
    if (req.method !== 'POST') return send(405), true
    if (req.headers['content-type'] !== 'application/json') return send(415), true
    const { data, error } = await readJson(req)
    if (error || !data) return send(error || 400), true
    if (!valid()) return send(401), true
    try {
      await catalog.reorder(data)
      json(catalog.priorities())
    } catch (err) {
      send(err.status || 409)
    }
    return true
  }

  if (path === '/api/v1/utilities') {
    if (!read) {
      if (req.method !== 'POST') return send(405), true
      if (req.headers['content-type'] !== 'application/json') return send(415), true
      const { data, error } = await readJson(req)
      if (error) return send(error), true
      if (!valid()) return send(401), true
      if (!['install', 'uninstall'].includes(data?.action) || data.confirm !== data.action)
        return send(400), true
      if (data.discard !== undefined && typeof data.discard !== 'boolean') return send(400), true
      if (data.plugin === 'thumbnails' && previews) {
        if (data.discard && (data.action !== 'uninstall' || data.confirmDiscard !== true))
          return send(400), true
        previews.control(data.action, data.discard)
      } else return send(400), true
    }
    json({ thumbnails: previews?.installed })
    return true
  }

  if (path === '/api/v1/resources') {
    if (!read) {
      if (req.method !== 'POST') return send(405), true
      if (req.headers['content-type'] !== 'application/json') return send(415), true
      const { data, error } = await readJson(req)
      if (error) return send(error), true
      if (!valid()) return send(401), true
      if (data?.minutes !== undefined) {
        if (!catalog.schedule.set(data.minutes)) return send(400), true
      } else if (!catalog.workload.set(data?.mode)) return send(400), true
    }
    json({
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
      faces: ai ? catalog.faces.status() : undefined,
      duplicates: catalog.duplicates.status(),
      scenes: catalog.scenes.status(),
      videoVision: ai ? catalog.vision.video.status() : undefined,
    })
    return true
  }

  if (inferenceRoutes.has(path)) {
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
      faces: catalog.faces.status(),
      duplicates: catalog.duplicates.status(),
      scenes: catalog.scenes.status(),
    })
    if (read && path === '/api/v1/inference') {
      const info = await state()
      if (!valid()) return send(401), true
      if (!reader) return json(info), true
      const visible = (index) => ({ installed: index.installed, counts: {} })
      return (
        json({
          configured: info.configured,
          online: info.online,
          ...visible(info),
          video: visible(info.video),
          faces: visible(info.faces),
        }),
        true
      )
    }
    if (req.method !== 'POST') return send(405), true
    if (req.headers['content-type'] !== 'application/json') return send(415), true
    const { data, error } = await readJson(req, 32 * 1024)
    if (error || !data || typeof data !== 'object') return send(error || 400), true
    if (data.target !== undefined && !['photo', 'video', 'duplicates', 'scenes', 'faces'].includes(data.target))
      return send(400), true
    await catalog.prepare(true)
    if (!valid()) return send(401), true
    try {
      if (path === '/api/v1/duplicates/groups') return json(catalog.duplicateGroups(data)), true
      if (path === '/api/v1/duplicates/batch') return json(await catalog.duplicateBatch(data)), true
      if (path === '/api/v1/scenes/batch') return json(await catalog.sceneBatch(data)), true
      if (path === '/api/v1/faces/people')
        return json(catalog.facePeople(session.user.id, scope, data)), true
      if (path === '/api/v1/faces/media')
        return json(catalog.facePersonMedia(session.user.id, scope, data)), true
      if (path === '/api/v1/faces/manage')
        return json(await catalog.faceManage(session.user.id, scope, data)), true
      if (path === '/api/v1/faces/batch') return json(await catalog.faceBatch(data)), true
      const local =
        data.target === 'scenes'
          ? catalog.scenes
          : data.target === 'duplicates'
            ? catalog.duplicates
            : null
      if (path === '/api/v1/inference' && local) {
        if (data.discard !== undefined && typeof data.discard !== 'boolean') return send(400), true
        if (data.discard && (data.action !== 'uninstall' || data.confirm !== 'discard')) return send(400), true
        if (!local.configure(data.action, data.discard)) return send(400), true
        return json(await state()), true
      }
      if (!ai) return send(409), true
      if (
        desktop &&
        !desktop.hasModels() &&
        (path === '/api/v1/vision/batch' || path === '/api/v1/search/vision' || data.action === 'install')
      )
        return send(409), true
      if (local) return send(400), true
      if (path === '/api/v1/search/vision') {
        const stop = new AbortController()
        res.once('close', () => stop.abort())
        try {
          const results = await vision.search(data.query, stop.signal, data.broad, scope)
          if (!valid()) return send(401), true
          return (
            json({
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
            }),
            true
          )
        } catch (err) {
          if (stop.signal.aborted) return true
          if (err?.name === 'AbortError') {
            send(
              409,
              JSON.stringify({ error: '已被新的搜索取代', code: 'superseded' }),
              'application/json',
            )
            return true
          }
          logger?.warn('vision', 'search failed', {
            status: err?.status || 503,
            code: err?.code,
            message: err?.message,
          })
          const status = [400, 409, 503, 504].includes(err?.status) ? err.status : 503
          send(
            status,
            JSON.stringify({
              error: err?.message || '画面检索暂不可用，请检查本地推理服务后重试',
              code: err?.code || 'error',
            }),
            'application/json',
          )
          return true
        }
      }
      if (path === '/api/v1/vision/batch') return json(await catalog.visionBatch(data)), true
      if (data.action === 'enhanced') {
        if (data.target === 'video' || !ocr.setEnhanced(data.enabled)) return send(400), true
      } else {
        if (data.discard && (data.action !== 'uninstall' || data.confirm !== 'discard')) return send(400), true
        if (
          !(
            data.target === 'video'
              ? vision.video
              : data.target === 'faces'
                ? catalog.faces
                : vision
          ).configure(data.action, data.discard)
        )
          return send(400), true
      }
      return json(await state()), true
    } catch (err) {
      send([400, 403, 404, 409].includes(err.status) ? err.status : 503)
      return true
    }
  }

  if (read && path === '/api/v1/ocr') return json(progress()), true
  if (path === '/api/v1/ocr/status' || path === '/api/v1/ocr/batch') {
    if (req.method !== 'POST') return send(405), true
    if (req.headers['content-type'] !== 'application/json') return send(415), true
    const { data, error } = await readJson(req, 32 * 1024)
    if (error) return send(error), true
    if (!valid()) return send(401), true
    if (path.endsWith('/status')) {
      const ids = data?.ids
      if (
        !Array.isArray(ids) ||
        ids.length > 256 ||
        ids.some((id) => typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id))
      )
        return send(400), true
      if (reader) {
        const info = ocr.status(ids.filter(scope.contains))
        return (
          json({
            reader: true,
            engine: info.engine,
            photos: info.photos,
            stepMs: info.stepMs,
            jobs: info.jobs,
            backgroundRevision: catalog.backgroundRevision(),
          }),
          true
        )
      }
      return (
        json({
          ...ocr.status(ids),
          sync: catalog.sync(),
          policy: catalog.queuePolicy(),
          slots: catalog.workload.plan().slots,
          priority: catalog.priorities(),
          hold: catalog.workload.backgroundHold(),
          backgroundRevision: catalog.backgroundRevision(),
        }),
        true
      )
    }
    if (!ocr.enabled) return send(404), true
    try {
      json(await catalog.batch(data))
    } catch (err) {
      send(err.status || 409)
    }
    return true
  }

  if (path === '/api/v1/plugins/ocr/install') {
    if (req.method !== 'POST') return send(405), true
    if (req.headers['content-type'] !== 'application/json') return send(415), true
    const { data, error } = await readJson(req)
    if (error) return send(error), true
    if (!valid()) return send(401), true
    if (!['install', 'uninstall'].includes(data?.action) || data.confirm !== data.action) return send(400), true
    if (data.discard && (data.action !== 'uninstall' || data.confirmDiscard !== true)) return send(400), true
    ocr.configure(data.action, data.discard) ? json(progress()) : send(409)
    return true
  }

  if (
    path === '/api/v1/plugins/ocr' ||
    path === '/api/v1/search/ocr' ||
    path.startsWith('/api/v1/ocr/')
  ) {
    if (!ocr.enabled) return send(404), true
    if (!read && req.headers['content-type'] !== 'application/json') return send(415), true
    if (req.method === 'POST' && path === '/api/v1/plugins/ocr') {
      const { data, error } = await readJson(req)
      if (error || typeof data?.suspended !== 'boolean') return send(error || 400), true
      ocr.suspend(data.suspended)
      return json(progress()), true
    }
    if (req.method === 'POST' && path === '/api/v1/search/ocr') {
      const { data, error } = await readJson(req)
      if (error) return send(error), true
      if (!valid()) return send(401), true
      const result = await ocr.search(data ?? {}, scope)
      if (!valid()) return send(401), true
      if (!result) return send(400), true
      if (data.includeMedia === true) {
        const ids = new Set(result.hits.map((hit) => hit.mediaId))
        result.media = Array.from(ids, (id) => catalog.describe(id, scope)).filter(Boolean)
      }
      return json(result), true
    }
    const preview = path.match(/^\/api\/v1\/ocr\/([a-f0-9]{64})\/(\d{1,8})\.jpg$/)
    if (read && preview) {
      if (!permitted(preview[1])) return send(404), true
      const bytes = await ocr.preview(preview[1], Number(preview[2]))
      if (!valid()) return send(401), true
      if (!permitted(preview[1])) return send(404), true
      if (bytes && bytes.length > 0) return send(200, bytes, 'image/jpeg'), true
      // Slimmed OCR hits reuse the thumbnail cache (photos) or extract the
      // matching video frame on demand without duplicating JPEG BLOBs in SQLite.
      if (bytes && bytes.length === 0 && previews) {
        const item = catalog.describe(preview[1], scope)
        if (item) {
          const controller = new AbortController()
          res.once('close', () => controller.abort())
          const frame = await previews.read(
            item.id,
            item.version,
            controller.signal,
            item.video ? 'scene' : 'thumb',
            false,
            Number(preview[2]),
          )
          if (res.destroyed) return true
          if (!valid()) return send(401), true
          if (!permitted(preview[1])) return send(404), true
          if (frame?.jpeg) return send(200, frame.jpeg, 'image/jpeg'), true
        }
      }
      return send(404), true
    }
    const task = path.match(/^\/api\/v1\/ocr\/([a-f0-9]{64})(\/pause)?$/)
    if (!task) return send(404), true
    const action =
      req.method === 'DELETE' && !task[2]
        ? 'delete'
        : req.method === 'POST'
          ? task[2]
            ? 'pause'
            : 'start'
          : null
    if (!action) return send(405), true
    ocr.change(task[1], action) ? json(progress()) : send(404)
    return true
  }

  return false
}
