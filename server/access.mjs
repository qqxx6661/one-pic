import { sep } from 'node:path'
import { matchesScope, target } from './directories.mjs'

function check(ok) {
  if (!ok) throw Object.assign(Error('Invalid library permission'), { status: 400 })
}
function prefix(mounts, grant) {
  const root = mounts.get(grant.mount)
  const path = target(root, grant) + sep
  check(matchesScope(root, path))
  return { mount: root.id, path }
}
export function grantsFor(mounts, input) {
  check(Array.isArray(input) && input.length <= 128)
  return input.map((g) => {
    check(typeof g?.mount === 'string' && typeof g.token === 'string')
    try {
      prefix(mounts, g)
    } catch (error) {
      if (error.status === 400) throw error
      throw Object.assign(Error('Directory has changed'), { status: 409 })
    }
    return { mount: g.mount, relative: g.relative, token: g.token }
  })
}

// A paired photo and movie may reside in different folders. Both must be
// visible before exposing either file, its related filename, or its metadata.
// Materialize only the few directory grants. A timeline page can keep its
// indexed cursor without first building a list of every visible media id.
const withRoots = `WITH visible_roots AS MATERIALIZED (
  SELECT json_extract(value,'$.mount') AS root,json_extract(value,'$.path') AS base, json_extract(value,'$.hidden') AS hidden FROM json_each(?)
) `
const inside = (alias) => `EXISTS (SELECT 1 FROM visible_roots
  WHERE root=${alias}.mount AND instr(${alias}.path,base)=1 AND NOT EXISTS (SELECT 1 FROM json_each(hidden) WHERE instr(${alias}.path,value)=1))`
const paired = (column) => `(media.${column} IS NULL OR EXISTS (
  SELECT 1 FROM media partner WHERE partner.id=media.${column} AND ${inside('partner')}))`
const visible = `${inside('media')} AND ${paired('motion')} AND ${paired('parent')}`
const ids = withRoots + 'SELECT id FROM media WHERE ' + visible

export function readerScope(mounts, get, user) {
  const grants = JSON.parse(user.grants)
  function paths() {
    const personal = mounts.personal?.() ?? []
    const assigned = personal
      .filter((p) => p.owner === user.id && p.active)
      .map(({ mount, path }) => ({ mount, path }))
    return assigned.concat(
      grants.flatMap((grant) => {
        try {
          const row = prefix(mounts, grant)
          return [{ ...row, hidden: personal.filter((p) => p.mount === row.mount).map((p) => p.path) }]
        } catch {
          return []
        }
      }),
    )
  }
  const active = paths()
  const json = JSON.stringify(active)
  function permitted(id, roots) {
    const row = get.get(id)
    const visible = (file) =>
      file &&
      roots.some(
        (g) =>
          file.mount === g.mount &&
          file.path.startsWith(g.path) &&
          !g.hidden?.some((h) => file.path.startsWith(h)),
      )
    return (
      visible(row) &&
      (!row.motion || visible(get.get(row.motion))) &&
      (!row.parent || visible(get.get(row.parent)))
    )
  }
  return {
    user: user.id,
    ids,
    withRoots,
    visible,
    json,
    key: [user.id, json],
    favorites: 'user:' + user.id,
    contains: (id) => permitted(id, active),
    allows: (id) => permitted(id, paths()),
    unchanged: () => JSON.stringify(paths()) === json,
  }
}

// Ordinary accounts have an explicit allowlist, including methods. New
// administration or plugin endpoints stay private by default.
export function readerRoute(path, method) {
  if (method === 'POST')
    return [
      '/api/v1/filing',
      '/api/v1/upload',
      '/api/v1/media/query',
      '/api/v1/media/insights',
      '/api/v1/map/points',
      '/api/v1/search/vision',
      '/api/v1/search/ocr',
      '/api/v1/ocr/status',
      '/api/v1/collections',
      '/api/v1/faces/people',
      '/api/v1/faces/media',
      '/api/v1/faces/manage',
    ].includes(path)
  if (!['GET', 'HEAD'].includes(method)) return false
  return (
    (method === 'HEAD' && path === '/api/media') ||
    ['/api/v1/inference', '/api/v1/collections'].includes(path) ||
    /^\/api\/file\/[0-9a-f]{64}$/.test(path) ||
    /^\/api\/v1\/(previews|display|motion)\/[0-9a-f]{64}\/[0-9a-f]{64}\.(jpg|mp4)$/.test(path) ||
    /^\/api\/v1\/ocr\/[0-9a-f]{64}\/\d{1,8}\.jpg$/.test(path) ||
    /^\/api\/v1\/video-frame\/[0-9a-f]{64}\/[0-9a-f]{64}\/\d{1,8}\.jpg$/.test(path)
  )
}
