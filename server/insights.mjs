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

export function createInsights(db, ocr) {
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
  return function insights(item, { textAfter = -1, frameAfter = -1, offset = 0 }, scope, describe) {
    const { id, video, version } = item
    const result = {}
    if (ocr.enabled && (video || ocr.photos)) {
      result.text = {
        state: state('onepic.ocr', id),
        ...page(hits.all(id, textAfter), (row) => ({
          ...row,
          ...(video && { preview: '/api/v1/ocr/' + id + '/' + row.atMs + '.jpg' }),
        })),
      }
    }
    const plugin = video ? 'onepic.video' : 'onepic.vision'
    if (installed.get(plugin)?.engine === terms.model) {
      const rows = video
        ? frames.all(id, version, terms.model, frameAfter)
        : photo.all(id, version, terms.model).filter((row) => row.embedding)
      result.vision = {
        state: state(plugin, id),
        ...page(rows, ({ atMs, embedding }) => ({ atMs: atMs ?? 0, labels: labels(embedding) })),
      }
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
    return result
  }
}
