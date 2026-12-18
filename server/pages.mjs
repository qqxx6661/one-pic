import { createHmac, randomBytes } from 'node:crypto'

const idPattern = /^[a-f0-9]{64}$/
const cursorPattern = /^[a-f0-9]{64}\.[a-f0-9]{64}$/
const allowed = new Set(['limit', 'cursor', 'query', 'video', 'oldest', 'ids', 'exclude'])
const videos = "type GLOB 'video/*'"

function fail(status = 400) {
  throw Object.assign(Error('Invalid media page'), { status })
}

// Filename searches stay literal, including % and _. SQLite's built-in lower()
// only handles ASCII, so mirror the browser's Unicode case conversion.
export function mediaPages(db, present) {
  db.exec(
    "CREATE INDEX IF NOT EXISTS timeline_video ON media(-sortTime,name,id) WHERE parent IS NULL AND type GLOB 'video/*'",
  )
  db.function('onepic_lower', { deterministic: true }, (s) => s.toLowerCase())
  const anchor = db.prepare('SELECT sortTime,name,id FROM media WHERE id=?')
  const totals = db.prepare(`SELECT (SELECT count(*) FROM media WHERE parent IS NULL) AS total,
    (SELECT count(*) FROM media WHERE parent IS NULL AND ${videos}) AS videos`)
  const secret = randomBytes(32)
  const counts = new Map()

  function page(data, revision) {
    if (
      !data ||
      typeof data !== 'object' ||
      Array.isArray(data) ||
      Object.keys(data).some((k) => !allowed.has(k))
    )
      fail()
    const { limit = 120, cursor, query = '', video = false, oldest = false, ids, exclude = false } = data
    if (
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 120 ||
      typeof video !== 'boolean' ||
      typeof oldest !== 'boolean' ||
      typeof exclude !== 'boolean' ||
      typeof query !== 'string' ||
      query.length > 256 ||
      query.includes('\0') ||
      (cursor !== undefined && (typeof cursor !== 'string' || !cursorPattern.test(cursor))) ||
      (exclude && !ids) ||
      (ids !== undefined &&
        (!Array.isArray(ids) ||
          ids.length > 16384 ||
          ids.some((id) => typeof id !== 'string' || !idPattern.test(id))))
    )
      fail()
    const terms = [...new Set(query.trim().toLowerCase().split(/\s+/).filter(Boolean))]
    const digest = createHmac('sha256', secret)
      .update(JSON.stringify([revision, terms, video, oldest, ids, exclude]))
      .digest('hex')
    const token = (id) =>
      id +
      '.' +
      createHmac('sha256', secret)
        .update(digest + id)
        .digest('hex')
    const filters = ['parent IS NULL']
    const args = []
    if (video) filters.push(videos)
    for (const term of terms) {
      filters.push(`instr(onepic_lower(name || CASE WHEN motion IS NULL THEN '' ELSE
        char(10) || (SELECT clip.name FROM media clip WHERE clip.id=media.motion) END), ?) > 0`)
      args.push(term)
    }
    if (ids) {
      filters.push(
        'id ' +
          (exclude ? 'NOT ' : '') +
          'IN (SELECT coalesce(m.parent,m.id) FROM json_each(?) j JOIN media m ON m.id=j.value)',
      )
      args.push(JSON.stringify(ids))
    }
    let after
    if (cursor) {
      const id = cursor.slice(0, 64)
      if (cursor !== token(id)) fail(409)
      after = anchor.get(id)
      if (!after) fail(409)
    }
    // Only cache small aggregates, never a search string or a list of results.
    const where = () => (filters.length ? ' WHERE ' + filters.join(' AND ') : '')
    let summary = counts.get(digest)
    if (!summary) {
      if (!terms.length && !ids) {
        const all = totals.get()
        summary = video ? { total: all.videos, videos: all.videos } : all
      } else {
        summary = db
          .prepare(
            `SELECT count(*) AS total, count(*) FILTER (WHERE ${videos}) AS videos
          FROM media` + where(),
          )
          .get(...args)
      }
      if (counts.size >= 32) counts.delete(counts.keys().next().value)
      counts.set(digest, summary)
    }
    if (after) {
      // The tuple alone causes a scan of the expression index in SQLite.
      // Give the planner an explicit starting timestamp, including ties.
      const direction = oldest ? '<' : '>'
      filters.push('-sortTime ' + direction + '= ? AND (-sortTime,name,id) ' + direction + ' (?,?,?)')
      args.push(-after.sortTime, -after.sortTime, after.name, after.id)
    }
    const order = oldest ? '-sortTime DESC,name DESC,id DESC' : '-sortTime,name,id'
    const rows = db
      .prepare('SELECT * FROM media' + where() + ' ORDER BY ' + order + ' LIMIT ?')
      .all(...args, limit + 1)
    const more = rows.length > limit
    if (more) rows.pop()
    return { ...summary, items: rows.map(present), nextCursor: more ? token(rows.at(-1).id) : null }
  }
  return { page, totalVideos: () => totals.get().videos }
}
