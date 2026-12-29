import { sceneModel } from './scenes.mjs'
import terms from './vision-terms.json' with { type: 'json' }

// Same text encoder and generic baseline as vision search. Never run inference
// or read embeddings of other assets when opening a viewer.
const vocabulary = Object.entries(terms.vectors).map(([label, encoded]) => {
  const bytes = new Int8Array(Buffer.from(encoded, 'base64'))
  const length = Math.hypot(...bytes)
  return [label, Float32Array.from(bytes, (v) => v / length)]
})
function labels(bytes) {
  if (bytes?.byteLength !== 768 * 4) return []
  const image = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
  let baseline = 0
  const ranked = []
  for (const [label, term] of vocabulary) {
    let score = 0
    for (let i = 0; i < image.length; i++) score += image[i] * term[i]
    if (label === '通用') baseline = Math.max(0, score) * 0.8
    else if (score >= 0.05) ranked.push({ label, score })
  }
  ranked.sort((a, b) => b.score - a.score)
  return ranked
    .slice(0, 3)
    .filter((x) => x.score - baseline >= Math.max(0.028, (ranked[0].score - baseline) * 0.7))
    .map((x) => x.label)
}

export function createInsights(db, ocr, faces) {
  const installed = db.prepare('SELECT engine FROM plugin_installs WHERE plugin=?')
  const task = db.prepare(
    `SELECT state,suspended FROM tasks LEFT JOIN plugin_settings USING(plugin) WHERE plugin=? AND id=?`,
  )
  function state(plugin, id) {
    const row = task.get(plugin, id)
    return row?.state === 'queued' && row.suspended ? 'paused' : (row?.state ?? 'pending')
  }
  const hits = db.prepare(`SELECT atMs,lastMs,text,confidence,stepMs FROM ocr_hits JOIN ocr_jobs ON mediaId=id
   WHERE mediaId=? AND atMs>? ORDER BY atMs LIMIT 9`)
  const photo = db.prepare('SELECT embedding FROM vision_jobs WHERE id=? AND version=? AND model=?')
  const frames = db.prepare(`SELECT atMs,embedding FROM video_vectors JOIN video_jobs USING(id)
  WHERE id=? AND version=? AND model=? AND atMs>? ORDER BY atMs LIMIT 9`)
  const job = db.prepare('SELECT durationMs,coveredMs FROM scene_jobs WHERE id=? AND version=? AND model=?')
  const cuts =
    db.prepare(`SELECT atMs,(SELECT min(atMs) FROM scene_cuts n WHERE n.id=c.id AND n.atMs>c.atMs) AS endMs
      FROM scene_cuts c WHERE id=? AND atMs>? ORDER BY atMs LIMIT 9`)
  // Use bounded index seeks on each enabled stream. Merging by timestamp before
  // pagination avoids dropping simultaneous OCR, cut and frame events.
  const prior = Object.fromEntries(
    [
      ['scenes', 'scene_cuts', 'id'],
      ['text', 'ocr_hits', 'mediaId'],
      ['vision', 'video_vectors', 'id'],
    ].map(([key, table, column]) => [
      key,
      db.prepare(`SELECT atMs FROM ${table} WHERE ${column}=? AND atMs<=? ORDER BY atMs DESC LIMIT 9`),
    ]),
  )
  const group = db.prepare(
    'SELECT digest,cluster FROM duplicate_jobs JOIN fingerprints USING(digest) WHERE id=? AND version=? AND model=?',
  )
  // Filter the same way as the timeline before pagination. Never send
  // cluster ids, fingerprints, or counts of hidden media to the browser.
  const queries = new Map()
  function matches(scope) {
    const reader = !!scope
    if (!queries.has(reader))
      queries.set(
        reader,
        db.prepare(
          (scope?.withRoots ?? '') +
            `SELECT j.id,j.digest=? AS identical FROM fingerprints f JOIN duplicate_jobs j ON j.digest=f.digest
   JOIN media ON media.id=j.id AND media.version=j.version
   WHERE f.cluster=? AND j.id<>? AND media.parent IS NULL ` +
            (scope ? ' AND ' + scope.visible : '') +
            ' ORDER BY identical DESC,j.id LIMIT 7 OFFSET ?',
        ),
      )
    return queries.get(reader)
  }
  function page(rows, map) {
    return { entries: rows.slice(0, 8).map(map), next: rows.length > 8 ? rows[7].atMs : null }
  }
  return function insights(item, data, scope, describe, thumbnails, owner = '') {
    const { id, video, version } = item
    const {
      textAfter = -1,
      frameAfter = -1,
      sceneAfter = -1,
      offset = 0,
      timelineAt,
      lane = 'all',
      hideText = false,
    } = data
    const result = {}
    const plugin = video ? 'onepic.video' : 'onepic.vision'
    const streams = {}
    if (ocr.enabled && (video || ocr.photos) && !hideText) streams.text = 'onepic.ocr'
    if (installed.get(plugin)?.engine === terms.model) streams.vision = plugin
    if (video && installed.get('onepic.scenes')?.engine === sceneModel) streams.scenes = 'onepic.scenes'
    const timeline = video && timelineAt !== undefined
    const active = (key) => !timeline || lane === 'all' || key === lane
    const before = timeline
      ? [
          ...new Set(
            Object.keys(streams)
              .filter(active)
              .flatMap((key) => prior[key].all(id, timelineAt).map((r) => r.atMs)),
          ),
        ].sort((a, b) => b - a)
      : []
    const after = timeline ? (before[0] ?? 0) - 1 : null
    const times = new Set()
    function stream(key, read, map) {
      const rows = active(key) ? read() : []
      if (timeline) for (const row of rows) times.add(row.atMs)
      result[key] = { state: state(streams[key], id), ...page(rows, map) }
    }
    if (streams.text)
      stream(
        'text',
        () => hits.all(id, after ?? textAfter),
        (row) => ({
          ...row,
          ...(video && { preview: '/api/v1/ocr/' + id + '/' + row.atMs + '.jpg' }),
        }),
      )
    if (streams.vision)
      stream(
        'vision',
        () =>
          video
            ? frames.all(id, version, terms.model, after ?? frameAfter)
            : photo.all(id, version, terms.model).filter((row) => row.embedding),
        ({ atMs, embedding }) => ({ atMs: atMs ?? 0, labels: labels(embedding) }),
      )
    if (streams.scenes) {
      const progress = job.get(id, version, sceneModel)
      stream(
        'scenes',
        () => (progress ? cuts.all(id, after ?? sceneAfter) : []),
        ({ atMs, endMs }) => ({
          atMs,
          endMs: endMs ?? (progress.coveredMs === progress.durationMs ? progress.durationMs : null),
          ...(thumbnails && { preview: '/api/v1/video-frame/' + id + '/' + version + '/' + atMs + '.jpg' }),
        }),
      )
      Object.assign(result.scenes, progress)
    }
    if (timeline) {
      const next = [...times].sort((a, b) => a - b)[8] ?? null
      for (const part of Object.values(result)) {
        if (next !== null) part.entries = part.entries.filter((row) => row.atMs < next)
        part.next = null
      }
      result.timeline = { previous: before.length > 1 ? (before[8] ?? before.at(-1)) : null, next }
    }
    const model = !video && installed.get('onepic.duplicates')?.engine
    if (model) {
      const source = group.get(id, version, model)
      const rows = source
        ? matches(scope).all(...(scope ? [scope.json] : []), source.digest, source.cluster, id, offset)
        : []
      const entries = rows.slice(0, 6).flatMap((row) => {
        const related = describe(row.id, scope)
        return related ? [{ item: related, exact: !!row.identical }] : []
      })
      result.related = {
        state: state('onepic.duplicates', id),
        entries,
        next: rows.length > 6 ? offset + 6 : null,
      }
    }
    if (!video && faces?.enabled()) {
      result.faces = {
        state: state('onepic.faces', id),
        entries: faces.mediaFaces(owner, scope, id, version, thumbnails) ?? [],
        next: null,
      }
    }
    return result
  }
}
