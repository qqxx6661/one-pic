import { renderFrame } from './preview-worker.mjs'
import { mediaIndex } from './media-index.mjs'

export const faceModel = 'yunet-2023mar-sface-2021dec'
const dimension = 128
// Conservative cosine threshold for SFace (official 1:1 threshold is 0.363).
// Higher threshold strongly prefers splitting over false merges across relatives.
const clusterThreshold = 0.48

function normalizeVector(values) {
  if (!Array.isArray(values) || values.length !== dimension || !values.every(Number.isFinite))
    throw Error('Invalid face embedding')
  let sum = 0
  for (let i = 0; i < dimension; i++) sum += values[i] * values[i]
  const norm = Math.sqrt(sum)
  if (!Number.isFinite(norm) || norm <= 0) throw Error('Invalid face embedding')
  const out = new Float32Array(dimension)
  for (let i = 0; i < dimension; i++) out[i] = values[i] / norm
  return out
}

function readEmbedding(bytes) {
  if (!bytes || bytes.byteLength !== dimension * 4) return null
  return bytes.byteOffset % 4 === 0
    ? new Float32Array(bytes.buffer, bytes.byteOffset, dimension)
    : new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
}

function validateFace(raw) {
  if (!raw || typeof raw !== 'object') throw Error('Invalid face entry')
  const { box, score, embedding } = raw
  if (!Array.isArray(box) || box.length !== 4 || !box.every(Number.isFinite)) throw Error('Invalid face box')
  const [x, y, w, h] = box
  if (x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > 1.01 || y + h > 1.01) throw Error('Invalid face box')
  if (!Number.isFinite(score) || score < 0 || score > 1) throw Error('Invalid face score')
  return {
    x: Math.max(0, Math.min(1, x)),
    y: Math.max(0, Math.min(1, y)),
    w: Math.max(0.001, Math.min(1, w)),
    h: Math.max(0.001, Math.min(1, h)),
    score,
    embedding: normalizeVector(embedding),
  }
}

export function createFaces(db, open, registry, mounts, workload, ai, render = renderFrame) {
  db.exec(`CREATE TABLE IF NOT EXISTS face_jobs(
    id TEXT PRIMARY KEY,
    version TEXT NOT NULL,
    model TEXT NOT NULL,
    faceCount INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS faces(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    mediaId TEXT NOT NULL REFERENCES face_jobs(id) ON DELETE CASCADE,
    x REAL NOT NULL,
    y REAL NOT NULL,
    w REAL NOT NULL,
    h REAL NOT NULL,
    score REAL NOT NULL,
    embedding BLOB NOT NULL
  );
  CREATE INDEX IF NOT EXISTS faces_media ON faces(mediaId);
  CREATE TABLE IF NOT EXISTS face_people(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    hidden INTEGER NOT NULL DEFAULT 0,
    coverFaceId INTEGER,
    updatedAt INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS face_people_owner ON face_people(owner, hidden);
  CREATE TABLE IF NOT EXISTS face_assignments(
    owner TEXT NOT NULL,
    faceId INTEGER NOT NULL REFERENCES faces(id) ON DELETE CASCADE,
    personId INTEGER NOT NULL REFERENCES face_people(id) ON DELETE CASCADE,
    manual INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(owner, faceId)
  );
  CREATE INDEX IF NOT EXISTS face_assignments_person ON face_assignments(owner, personId);
  CREATE TRIGGER IF NOT EXISTS drop_face_task AFTER DELETE ON face_jobs BEGIN
    DELETE FROM tasks WHERE plugin='onepic.faces' AND id=OLD.id;
  END;`)

  const plugin = 'onepic.faces'
  const queue = registry.register({ id: plugin, apiVersion: 1, provides: 'image.faces.v1' })
  const jobRow = db.prepare('SELECT version FROM face_jobs WHERE id=? AND model=?')
  const clearMediaFaces = db.prepare('DELETE FROM faces WHERE mediaId=?')
  const insertFace = db.prepare(
    'INSERT INTO faces(mediaId,x,y,w,h,score,embedding) VALUES (?,?,?,?,?,?,?)',
  )
  const updateJobCount = db.prepare('UPDATE face_jobs SET faceCount=? WHERE id=? AND version=?')

  async function run(lease) {
    const { id, signal } = lease
    const row = jobRow.get(id, faceModel)
    if (!row) throw Error('Unknown model')
    await workload.run(
      'vision',
      signal,
      async () => {
        if (lease.yieldIfNeeded()) return
        const file = await open(id, row.version)
        if (!file) throw Error('Media changed')
        let frame
        try {
          frame = await render(file, signal, 'faces')
        } finally {
          await file.handle.close()
        }
        if (!lease.valid()) return
        if (!frame || frame.eof) throw Error('No preview')
        let detected
        try {
          const response = await ai.run('faces', frame.jpeg, signal)
          if (!response || !Array.isArray(response.faces)) throw Error('Invalid faces payload')
          detected = response.faces.slice(0, 24).map(validateFace)
        } catch (error) {
          if (lease.valid() && !(await ai.status()) && lease.valid()) queue.waitFor(() => ai.status())
          throw error
        }
        if (!lease.valid()) return
        const current = await open(id, row.version)
        if (!current) throw Error('Media changed')
        await current.handle.close()
        if (
          !lease.checkpoint(0, () => {
            clearMediaFaces.run(id)
            for (const f of detected) {
              insertFace.run(id, f.x, f.y, f.w, f.h, f.score, Buffer.from(f.embedding.buffer))
            }
            updateJobCount.run(detected.length, id, row.version)
          })
        )
          throw Error('Expired')
      },
      () => lease.heartbeat(0),
      lease.rank,
    )
  }

  if (ai) queue.connect('cpu', run)
  const index = mediaIndex(db, mounts, queue, {
    plugin,
    table: 'face_jobs',
    model: faceModel,
    isVideo: false,
    available: !!ai,
    estimateBytes: dimension * 4 + 96,
  })

  const createPerson = db.prepare(
    'INSERT INTO face_people(owner,name,hidden,coverFaceId,updatedAt) VALUES (?,?,?,?,?)',
  )
  const assignFace = db.prepare(
    'INSERT OR REPLACE INTO face_assignments(owner,faceId,personId,manual) VALUES (?,?,?,?)',
  )
  const pruneEmptyPeople = db.prepare(
    `DELETE FROM face_people WHERE owner=? AND NOT EXISTS(
      SELECT 1 FROM face_assignments a WHERE a.owner=face_people.owner AND a.personId=face_people.id
    )`,
  )

  const queries = new Map()
  function scopeSql(key, build, scope) {
    const k = key + ':' + (scope ? '1' : '0')
    if (!queries.has(k)) queries.set(k, db.prepare(build(scope)))
    return queries.get(k)
  }

  function clusterFor(owner, scope) {
    const unassignedStmt = scopeSql(
      'unassigned',
      (s) =>
        (s?.withRoots ?? '') +
        `SELECT f.id,f.mediaId,f.x,f.y,f.w,f.h,f.score,f.embedding
         FROM faces f
         JOIN face_jobs j ON j.id=f.mediaId AND j.model=?
         JOIN media ON media.id=f.mediaId AND media.version=j.version AND media.parent IS NULL
         WHERE NOT EXISTS(SELECT 1 FROM face_assignments a WHERE a.owner=? AND a.faceId=f.id)` +
        (s ? ' AND ' + s.visible : '') +
        ' ORDER BY f.score DESC, (f.w * f.h) DESC, f.id ASC LIMIT 1000',
      scope,
    )
    const pending = scope
      ? unassignedStmt.all(scope.json, faceModel, owner)
      : unassignedStmt.all(faceModel, owner)
    if (!pending.length) return

    const existingStmt = scopeSql(
      'existing',
      (s) =>
        (s?.withRoots ?? '') +
        `SELECT a.personId,f.embedding
         FROM face_assignments a
         JOIN faces f ON f.id=a.faceId
         JOIN face_jobs j ON j.id=f.mediaId AND j.model=?
         JOIN media ON media.id=f.mediaId AND media.version=j.version AND media.parent IS NULL
         WHERE a.owner=?` +
        (s ? ' AND ' + s.visible : ''),
      scope,
    )
    const assigned = scope
      ? existingStmt.all(scope.json, faceModel, owner)
      : existingStmt.all(faceModel, owner)

    // Accumulate running normalized centroids per person in memory.
    const clusters = new Map()
    for (const row of assigned) {
      const vec = readEmbedding(row.embedding)
      if (!vec) continue
      let c = clusters.get(row.personId)
      if (!c) {
        c = { sum: new Float32Array(dimension), unit: new Float32Array(dimension), count: 0 }
        clusters.set(row.personId, c)
      }
      for (let i = 0; i < dimension; i++) c.sum[i] += vec[i]
      c.count++
    }
    const recomputeUnit = (c) => {
      let norm = 0
      for (let i = 0; i < dimension; i++) norm += c.sum[i] * c.sum[i]
      norm = Math.sqrt(norm) || 1
      for (let i = 0; i < dimension; i++) c.unit[i] = c.sum[i] / norm
    }
    for (const c of clusters.values()) recomputeUnit(c)

    const now = Date.now()
    db.exec('BEGIN IMMEDIATE')
    try {
      for (const row of pending) {
        const vec = readEmbedding(row.embedding)
        if (!vec) continue
        let bestId = null
        let bestScore = clusterThreshold
        for (const [personId, c] of clusters.entries()) {
          let dot = 0
          for (let i = 0; i < dimension; i++) dot += vec[i] * c.unit[i]
          if (dot >= bestScore) {
            bestScore = dot
            bestId = personId
          }
        }
        if (bestId === null) {
          bestId = Number(createPerson.run(owner, '', 0, row.id, now).lastInsertRowid)
          const c = { sum: Float32Array.from(vec), unit: Float32Array.from(vec), count: 1 }
          clusters.set(bestId, c)
        } else {
          const c = clusters.get(bestId)
          for (let i = 0; i < dimension; i++) c.sum[i] += vec[i]
          c.count++
          recomputeUnit(c)
        }
        assignFace.run(owner, row.id, bestId, 0)
      }
      db.exec('COMMIT')
    } catch (err) {
      db.exec('ROLLBACK')
      throw err
    }
  }

  function people(owner, scope, data = {}, thumbnails = true) {
    if (!index.enabled()) {
      return {
        installed: false,
        people: [],
        summary: { named: 0, unnamed: 0, hidden: 0, totalFaces: 0 },
      }
    }
    clusterFor(owner, scope)
    const mode = data.hidden ?? 'visible'
    if (!['visible', 'hidden', 'all'].includes(mode)) throw Object.assign(Error('Invalid filter'), { status: 400 })
    const query = typeof data.query === 'string' ? data.query.trim().toLowerCase() : ''

    const rowsStmt = scopeSql(
      'peopleRows',
      (s) =>
        (s?.withRoots ?? '') +
        `SELECT p.id AS personId,p.name,p.hidden,p.coverFaceId,p.updatedAt,
                f.id AS faceId,f.mediaId,f.x,f.y,f.w,f.h,f.score,media.version
         FROM face_people p
         JOIN face_assignments a ON a.owner=p.owner AND a.personId=p.id
         JOIN faces f ON f.id=a.faceId
         JOIN face_jobs j ON j.id=f.mediaId AND j.model=?
         JOIN media ON media.id=f.mediaId AND media.version=j.version AND media.parent IS NULL
         WHERE p.owner=?` +
        (s ? ' AND ' + s.visible : ''),
      scope,
    )
    const rows = scope
      ? rowsStmt.all(scope.json, faceModel, owner)
      : rowsStmt.all(faceModel, owner)

    const byPerson = new Map()
    let totalFaces = 0
    for (const r of rows) {
      totalFaces++
      let entry = byPerson.get(r.personId)
      if (!entry) {
        entry = {
          id: r.personId,
          name: r.name,
          hidden: !!r.hidden,
          updatedAt: r.updatedAt,
          coverFaceId: r.coverFaceId,
          mediaIds: new Set(),
          faceCount: 0,
          bestFace: null,
          bestRank: -1,
        }
        byPerson.set(r.personId, entry)
      }
      entry.mediaIds.add(r.mediaId)
      entry.faceCount++
      const area = Math.sqrt(Math.max(0.0001, r.w * r.h))
      const rank = r.faceId === r.coverFaceId ? 1e9 : r.score * area
      if (rank > entry.bestRank) {
        entry.bestRank = rank
        entry.bestFace = r
      }
    }

    let named = 0
    let unnamed = 0
    let hiddenCount = 0
    const list = []
    for (const p of byPerson.values()) {
      if (p.hidden) hiddenCount++
      else if (p.name) named++
      else unnamed++
      if (mode === 'visible' && p.hidden) continue
      if (mode === 'hidden' && !p.hidden) continue
      if (query && !p.name.toLowerCase().includes(query)) continue
      const f = p.bestFace
      list.push({
        id: p.id,
        name: p.name,
        hidden: p.hidden,
        photoCount: p.mediaIds.size,
        faceCount: p.faceCount,
        cover: f
          ? {
              faceId: f.faceId,
              mediaId: f.mediaId,
              poster: thumbnails ? `/api/v1/previews/${f.mediaId}/${f.version}.jpg` : `/api/file/${f.mediaId}`,
              box: [f.x, f.y, f.w, f.h],
            }
          : null,
      })
    }
    list.sort((a, b) => {
      const an = a.name ? 1 : 0
      const bn = b.name ? 1 : 0
      if (an !== bn) return bn - an
      if (a.photoCount !== b.photoCount) return b.photoCount - a.photoCount
      return a.id - b.id
    })
    return {
      installed: true,
      people: list,
      summary: { named, unnamed, hidden: hiddenCount, totalFaces },
    }
  }

  function personMedia(owner, scope, data, describe) {
    if (!index.enabled()) throw Object.assign(Error(), { status: 409 })
    const personId = Number(data?.personId)
    const offset = Number(data?.offset ?? 0)
    const limit = Math.min(120, Math.max(1, Number(data?.limit ?? 60)))
    if (!Number.isSafeInteger(personId) || personId < 1 || !Number.isSafeInteger(offset) || offset < 0)
      throw Object.assign(Error('Invalid query'), { status: 400 })
    const person = db.prepare('SELECT id,name,hidden FROM face_people WHERE id=? AND owner=?').get(personId, owner)
    if (!person) throw Object.assign(Error('Person not found'), { status: 404 })

    const stmt = scopeSql(
      'personMedia',
      (s) =>
        (s?.withRoots ?? '') +
        `SELECT f.id AS faceId,f.mediaId,f.x,f.y,f.w,f.h,f.score
         FROM face_assignments a
         JOIN faces f ON f.id=a.faceId
         JOIN face_jobs j ON j.id=f.mediaId AND j.model=?
         JOIN media ON media.id=f.mediaId AND media.version=j.version AND media.parent IS NULL
         WHERE a.owner=? AND a.personId=?` +
        (s ? ' AND ' + s.visible : '') +
        ' ORDER BY -media.sortTime,media.name,media.id LIMIT ? OFFSET ?',
      scope,
    )
    const rows = scope
      ? stmt.all(scope.json, faceModel, owner, personId, limit + 1, offset)
      : stmt.all(faceModel, owner, personId, limit + 1, offset)
    const hasMore = rows.length > limit
    const seen = new Set()
    const items = []
    for (const r of rows.slice(0, limit)) {
      const item = describe(r.mediaId, scope)
      if (!item) continue
      items.push({
        faceId: r.faceId,
        box: [r.x, r.y, r.w, r.h],
        score: r.score,
        duplicateInPhoto: seen.has(r.mediaId),
        item,
      })
      seen.add(r.mediaId)
    }
    return {
      person: { id: person.id, name: person.name, hidden: !!person.hidden },
      entries: items,
      next: hasMore ? offset + limit : null,
    }
  }

  function manage(owner, scope, data) {
    if (!index.enabled()) throw Object.assign(Error(), { status: 409 })
    const action = data?.action
    const now = Date.now()
    const ownPerson = db.prepare('SELECT id,name,hidden FROM face_people WHERE id=? AND owner=?')

    if (action === 'rename') {
      const personId = Number(data.personId)
      if (!Number.isSafeInteger(personId) || personId < 1 || typeof data.name !== 'string')
        throw Object.assign(Error('Invalid rename'), { status: 400 })
      const name = data.name.trim()
      if (name.length > 40 || /[\x00-\x1f]/.test(name))
        throw Object.assign(Error('Invalid name'), { status: 400 })
      const p = ownPerson.get(personId, owner)
      if (!p) throw Object.assign(Error('Person not found'), { status: 404 })
      db.prepare('UPDATE face_people SET name=?,updatedAt=? WHERE id=? AND owner=?').run(
        name,
        now,
        personId,
        owner,
      )
      return { ok: true, id: personId, name }
    }

    if (action === 'hide' || action === 'unhide') {
      const ids = Array.isArray(data.personIds) ? data.personIds.map(Number) : [Number(data.personId)]
      if (!ids.length || ids.length > 200 || !ids.every((n) => Number.isSafeInteger(n) && n > 0))
        throw Object.assign(Error('Invalid personIds'), { status: 400 })
      const flag = action === 'hide' ? 1 : 0
      const upd = db.prepare('UPDATE face_people SET hidden=?,updatedAt=? WHERE id=? AND owner=?')
      db.exec('BEGIN IMMEDIATE')
      try {
        for (const id of ids) upd.run(flag, now, id, owner)
        db.exec('COMMIT')
      } catch (err) {
        db.exec('ROLLBACK')
        throw err
      }
      return { ok: true }
    }

    if (action === 'merge') {
      const targetId = Number(data.targetId)
      const sourceIds = Array.isArray(data.sourceIds)
        ? [...new Set(data.sourceIds.map(Number))].filter((id) => id !== targetId)
        : []
      if (
        !Number.isSafeInteger(targetId) ||
        targetId < 1 ||
        !sourceIds.length ||
        sourceIds.length > 100 ||
        !sourceIds.every((n) => Number.isSafeInteger(n) && n > 0)
      )
        throw Object.assign(Error('Invalid merge'), { status: 400 })
      const target = ownPerson.get(targetId, owner)
      if (!target) throw Object.assign(Error('Target not found'), { status: 404 })
      let fallbackName = target.name
      for (const sid of sourceIds) {
        const src = ownPerson.get(sid, owner)
        if (!src) throw Object.assign(Error('Source not found'), { status: 404 })
        if (!fallbackName && src.name) fallbackName = src.name
      }
      const move = db.prepare(
        'UPDATE face_assignments SET personId=?,manual=1 WHERE owner=? AND personId=?',
      )
      const del = db.prepare('DELETE FROM face_people WHERE id=? AND owner=?')
      db.exec('BEGIN IMMEDIATE')
      try {
        for (const sid of sourceIds) {
          move.run(targetId, owner, sid)
          del.run(sid, owner)
        }
        db.prepare('UPDATE face_people SET name=?,hidden=0,updatedAt=? WHERE id=? AND owner=?').run(
          fallbackName,
          now,
          targetId,
          owner,
        )
        db.exec('COMMIT')
      } catch (err) {
        db.exec('ROLLBACK')
        throw err
      }
      return { ok: true, targetId, name: fallbackName }
    }

    if (action === 'split') {
      const faceIds = Array.isArray(data.faceIds) ? [...new Set(data.faceIds.map(Number))] : []
      if (!faceIds.length || faceIds.length > 200 || !faceIds.every((n) => Number.isSafeInteger(n) && n > 0))
        throw Object.assign(Error('Invalid faceIds'), { status: 400 })
      const name = typeof data.name === 'string' ? data.name.trim().slice(0, 40) : ''
      const checkFace = db.prepare('SELECT mediaId FROM faces WHERE id=?')
      for (const fid of faceIds) {
        const row = checkFace.get(fid)
        if (!row || (scope && !scope.allows(row.mediaId)))
          throw Object.assign(Error('Face not accessible'), { status: 404 })
      }
      db.exec('BEGIN IMMEDIATE')
      let newPersonId
      try {
        newPersonId = Number(createPerson.run(owner, name, 0, faceIds[0], now).lastInsertRowid)
        for (const fid of faceIds) assignFace.run(owner, fid, newPersonId, 1)
        pruneEmptyPeople.run(owner)
        db.exec('COMMIT')
      } catch (err) {
        db.exec('ROLLBACK')
        throw err
      }
      return { ok: true, personId: newPersonId }
    }

    if (action === 'recluster') {
      db.exec('BEGIN IMMEDIATE')
      try {
        db.prepare('DELETE FROM face_assignments WHERE owner=? AND manual=0').run(owner)
        pruneEmptyPeople.run(owner)
        db.exec('COMMIT')
      } catch (err) {
        db.exec('ROLLBACK')
        throw err
      }
      clusterFor(owner, scope)
      return { ok: true }
    }

    throw Object.assign(Error('Unknown face action'), { status: 400 })
  }

  function mediaFaces(owner, scope, mediaId, version, thumbnails = true) {
    if (!index.enabled()) return null
    clusterFor(owner, scope)
    const rows = db
      .prepare(
        `SELECT f.id AS faceId,f.x,f.y,f.w,f.h,f.score,a.personId,p.name,p.hidden
         FROM faces f
         JOIN face_jobs j ON j.id=f.mediaId AND j.version=? AND j.model=?
         LEFT JOIN face_assignments a ON a.owner=? AND a.faceId=f.id
         LEFT JOIN face_people p ON p.id=a.personId AND p.owner=?
         WHERE f.mediaId=?
         ORDER BY (f.w * f.h) DESC, f.id ASC`,
      )
      .all(version, faceModel, owner, owner, mediaId)
    return rows.map((r) => ({
      faceId: r.faceId,
      personId: r.personId ?? null,
      name: r.name ?? '',
      hidden: !!r.hidden,
      box: [r.x, r.y, r.w, r.h],
      score: r.score,
      poster: thumbnails ? `/api/v1/previews/${mediaId}/${version}.jpg` : `/api/file/${mediaId}`,
    }))
  }

  return {
    ...index,
    people,
    personMedia,
    manage,
    mediaFaces,
  }
}
