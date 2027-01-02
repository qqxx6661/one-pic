import { setImmediate as yieldTurn } from 'node:timers/promises'
import { renderFrame } from './preview-worker.mjs'
import { mediaIndex } from './media-index.mjs'
import { defaultLogger } from './logger.mjs'

const stepMs = 5000
const model = 'siglip-multilingual-256-int8-443f7a60'
const dimension = 768

function vector(values) {
  if (
    !Array.isArray(values) ||
    values.length !== dimension ||
    !values.every(Number.isFinite) ||
    Math.abs(Math.hypot(...values) - 1) > 0.001
  )
    throw Error('Invalid embedding')
  return Float32Array.from(values)
}

export function createVision(db, open, registry, mounts, workload, ai, render = renderFrame) {
  db.exec(`CREATE TABLE IF NOT EXISTS vision_jobs(
    id TEXT PRIMARY KEY, version TEXT NOT NULL, model TEXT NOT NULL, embedding BLOB
  );
  CREATE TRIGGER IF NOT EXISTS drop_vision_task AFTER DELETE ON vision_jobs BEGIN
    DELETE FROM tasks WHERE plugin='onepic.vision' AND id=OLD.id;
  END;`)

  db.exec(`CREATE TABLE IF NOT EXISTS video_jobs(
    id TEXT PRIMARY KEY, version TEXT NOT NULL, model TEXT NOT NULL, durationMs INTEGER
  );
  CREATE TABLE IF NOT EXISTS video_vectors(
    id TEXT NOT NULL REFERENCES video_jobs(id) ON DELETE CASCADE,
    atMs INTEGER NOT NULL, embedding BLOB NOT NULL, UNIQUE(id,atMs)
  );
  CREATE TRIGGER IF NOT EXISTS drop_video_task AFTER DELETE ON video_jobs BEGIN
    DELETE FROM tasks WHERE plugin='onepic.video' AND id=OLD.id;
  END;`)
  const frameAt = db.prepare(
    'SELECT 1 FROM video_vectors v JOIN video_jobs j ON j.id=v.id WHERE v.id=? AND j.version=? AND v.atMs=?',
  )
  const photos = makeIndex(false)
  const video = makeIndex(true)
  const enabled = () => photos.enabled() || video.enabled()
  function makeIndex(isVideo) {
    const plugin = isVideo ? 'onepic.video' : 'onepic.vision'
    const type = isVideo ? 'video' : 'image'
    const table = isVideo ? 'video_jobs' : 'vision_jobs'
    const queue = registry.register({ id: plugin, apiVersion: 1, provides: type + '.embedding.v1' })
    const jobs = db.prepare(
      `SELECT version${isVideo ? ',durationMs' : ''} FROM ${table} WHERE id=? AND model=?`,
    )
    const save = db.prepare(
      isVideo
        ? 'INSERT INTO video_vectors (embedding,id,atMs) VALUES (?,?,?)'
        : 'UPDATE vision_jobs SET embedding=? WHERE id=? AND version=?',
    )
    const duration = db.prepare('UPDATE video_jobs SET durationMs=? WHERE id=?')
    const active = db.prepare(
      "SELECT t.done,j.durationMs FROM tasks t JOIN video_jobs j ON j.id=t.id WHERE plugin='onepic.video' AND state='running' LIMIT 1",
    )
    async function run(lease) {
      const { id, signal } = lease
      const row = jobs.get(id, model)
      if (!row) throw Error('Unknown model')
      let done = lease.done
      let total = isVideo && row.durationMs ? Math.ceil(row.durationMs / stepMs) : 1
      // Each sample reopens a pinned descriptor, and yields its model slot.
      // A restart resumes at the first uncommitted timestamp.
      while (done < total && lease.valid()) {
        const atMs = done * stepMs
        await workload.run(
          'vision',
          signal,
          async () => {
            if (lease.yieldIfNeeded()) return
            const file = await open(id, row.version)
            if (!file) throw Error('Media changed')
            let frame
            try {
              frame = await render(file, signal, isVideo ? 'videoVision' : 'vision', atMs)
            } finally {
              await file.handle.close()
            }
            if (!lease.valid()) return
            if (isVideo && done > 0 && frame?.eof) {
              total = done
              return
            }
            if (!frame || frame.eof) throw Error('No preview')
            if (isVideo && !done) {
              row.durationMs = Math.round(frame.seconds * 1000)
              if (!Number.isSafeInteger(row.durationMs) || row.durationMs < 1 || row.durationMs > 86400000)
                throw Error('Invalid duration')
              total = Math.ceil(row.durationMs / stepMs)
            }
            let embedding
            try {
              embedding = vector(await ai.run('vision', frame.jpeg, signal, isVideo))
            } catch (error) {
              if (lease.valid() && !(await ai.status()) && lease.valid()) queue.waitFor(() => ai.status())
              throw error
            }
            if (!lease.valid()) return
            const current = await open(id, row.version)
            if (!current) throw Error('Media changed')
            await current.handle.close()
            if (
              !lease.checkpoint(done, () => {
                if (isVideo && !done) duration.run(row.durationMs, id)
                save.run(Buffer.from(embedding.buffer), id, isVideo ? atMs : row.version)
              })
            )
              throw Error('Expired')
            done++
          },
          () => lease.heartbeat(done),
          lease.rank,
        )
        if (done < total && lease.yieldIfNeeded()) return
      }
    }
    if (ai) queue.connect('cpu', run)
    return {
      jobs,
      ...mediaIndex(db, mounts, queue, {
        plugin,
        table,
        model,
        isVideo,
        available: !!ai,
        estimateBytes: dimension * 4,
        extra: () => (isVideo ? { stepMs, current: active.get() } : {}),
      }),
    }
  }

  let activeSearch = null
  let searchTail = Promise.resolve()
  const photoChunk = db.prepare(`SELECT rowid,id,version,embedding FROM vision_jobs
    WHERE rowid>? AND model=? AND embedding IS NOT NULL ORDER BY rowid LIMIT 128`)
  const videoChunk = db.prepare(`SELECT v.rowid,v.id,j.version,v.atMs,v.embedding FROM video_vectors v
    JOIN video_jobs j ON v.id=j.id WHERE v.rowid>? AND j.model=? ORDER BY v.rowid LIMIT 128`)
  const reference = new Map()
  async function search(query, signal, broad = false, scope) {
    if (!enabled())
      throw Object.assign(Error('尚未安装或启用画面检索插件'), { status: 409, code: 'disabled' })
    if (
      typeof broad !== 'boolean' ||
      typeof query !== 'string' ||
      !query.trim() ||
      query.length > 256 ||
      query.includes('\0')
    )
      throw Object.assign(Error('搜索关键词无效'), { status: 400, code: 'invalid' })

    // Supersede any previous in-flight semantic search instead of rejecting the
    // newest query with 409 Conflict while the single-threaded AI worker finishes.
    if (activeSearch) {
      defaultLogger.debug('vision', 'superseding previous search')
      activeSearch.abort()
    }
    const localAbort = new AbortController()
    activeSearch = localAbort
    const onExternalAbort = () => localAbort.abort()
    if (signal?.aborted) localAbort.abort()
    else signal?.addEventListener('abort', onExternalAbort, { once: true })

    const prev = searchTail
    let release
    searchTail = new Promise((r) => {
      release = r
    })

    const started = Date.now()
    try {
      await prev
      localAbort.signal.throwIfAborted()
      if (!enabled())
        throw Object.assign(Error('尚未安装或启用画面检索插件'), { status: 409, code: 'disabled' })
      const effectiveSignal = localAbort.signal
      const trimmed = query.trim()
      const label = /\p{Script=Han}/u.test(trimmed) ? '一张图片' : 'an image'
      defaultLogger.debug('vision', 'search start', { len: trimmed.length, broad })
      let embedding
      try {
        embedding = await workload.run('query', effectiveSignal, async () => {
          if (!broad && !reference.has(label))
            reference.set(label, vector(await ai.run('text', Buffer.from(label), effectiveSignal)))
          return vector(await ai.run('text', Buffer.from(trimmed), effectiveSignal))
        })
      } catch (err) {
        if (effectiveSignal.aborted) throw err
        if (err?.code === 'ETIMEDOUT') {
          throw Object.assign(Error('画面检索推理超时，AI 模型可能正在加载或繁忙，请稍后重试'), {
            status: 504,
            code: 'timeout',
          })
        }
        throw Object.assign(Error('本地推理服务暂不可用，请检查 AI 容器状态后重试'), {
          status: 503,
          code: 'offline',
        })
      }
      const baseline = broad ? null : reference.get(label)
      const top = []
      for (const [source, chunk] of [
        [photos, photoChunk],
        [video, videoChunk],
      ]) {
        let cursor = 0
        while (source.enabled()) {
          effectiveSignal.throwIfAborted()
          const rows = chunk.all(cursor, model)
          if (!rows.length) break
          // Filter before scoring. Keep at most one frame batch of permission
          // decisions, even if the reader can see the entire library.
          const allowed = scope ? new Map() : null
          for (const row of rows) {
            cursor = row.rowid
            if (allowed) {
              if (!allowed.has(row.id)) allowed.set(row.id, scope.contains(row.id))
              if (!allowed.get(row.id)) continue
            }
            const bytes = row.embedding
            if (bytes.byteLength !== dimension * 4) continue
            const values =
              bytes.byteOffset % 4 === 0
                ? new Float32Array(bytes.buffer, bytes.byteOffset, dimension)
                : new Float32Array(
                    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
                  )
            let score = 0
            for (let i = 0; i < dimension; i++) score += values[i] * embedding[i]
            // Calibrated for this quantized SigLIP model. Cosines are not probabilities.
            if (!Number.isFinite(score) || score < (broad ? 0.035 : 0.05)) continue
            if (baseline) {
              let generic = 0
              for (let i = 0; i < dimension; i++) generic += values[i] * baseline[i]
              // Rank by the same adjusted score used for admission. A card with
              // a high generic score should not displace a specific match.
              score -= 0.8 * Math.max(0, generic)
              if (score < 0.028) continue
            }
            if (top.length < 24 || score > top.at(-1).score) {
              // A long video can occupy at most one of the 24 results.
              if (row.atMs != null) {
                const old = top.findIndex((hit) => hit.id === row.id)
                if (old >= 0) {
                  if (top[old].score >= score) continue
                  top.splice(old, 1)
                }
              }
              top.push({ id: row.id, version: row.version, score, atMs: row.atMs })
              top.sort((a, b) => b.score - a.score)
              if (top.length > 24) top.pop()
            }
          }
          await yieldTurn()
        }
      }
      const results = []
      for (const { id, version, atMs } of top) {
        if (!enabled() || effectiveSignal.aborted) return []
        const file = await open(id, version).catch(() => null)
        if (!file) continue
        await file.handle.close()
        const valid =
          atMs == null
            ? photos.enabled() && photos.jobs.get(id, model)?.version === version
            : hasFrame(id, version, atMs)
        if (valid) results.push(atMs == null ? { id, version } : { id, version, atMs })
      }
      defaultLogger.info('vision', 'search completed', {
        hits: results.length,
        broad,
        ms: Date.now() - started,
      })
      return enabled() ? results : []
    } finally {
      signal?.removeEventListener('abort', onExternalAbort)
      if (activeSearch === localAbort) activeSearch = null
      release()
    }
  }

  function hasFrame(id, version, atMs) {
    return video.enabled() && !!frameAt.get(id, version, atMs)
  }
  return {
    status: photos.status,
    configure: photos.configure,
    batch: photos.batch,
    video,
    search,
    hasFrame,
    onScan(automatic) {
      photos.onScan(automatic)
      video.onScan(automatic)
    },
    reconcile(pruned) {
      photos.reconcile(pruned)
      video.reconcile(pruned)
    },
    close() {
      photos.close()
      video.close()
    },
  }
}
