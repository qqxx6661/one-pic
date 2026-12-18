import { createHash } from 'node:crypto'
import { accessSync, constants, lstatSync, realpathSync } from 'node:fs'
import { opendir } from 'node:fs/promises'
import { join, sep } from 'node:path'

const maxSelected = 128
const pageSize = 100
const hash = (value) => createHash('sha256').update(value).digest('hex')
const reserved = new Set(['@Recycle', '@Recently-Snapshot', '@eaDir'])
export const visibleDirectory = (name) =>
  name.length > 0 && !name.startsWith('.') && !reserved.has(name) && !/[\\/\x00-\x1f\x7f]/.test(name)
function requireValid(ok, status = 400) {
  if (!ok) throw Object.assign(Error('Folder selection refused'), { status })
}

function resolveDir(root, relative) {
  requireValid(typeof relative === 'string' && relative.length <= 4096)
  if (!relative) return root.path
  const parts = relative.split('/')
  requireValid(parts.every(visibleDirectory))
  return join(root.path, ...parts)
}

export function directory(root, relative) {
  const path = resolveDir(root, relative)
  requireValid(realpathSync(path) === path, 403)
  const s = lstatSync(path, { bigint: true })
  requireValid(s.isDirectory(), 404)
  accessSync(path, constants.R_OK | constants.X_OK)
  return { relative, token: hash(path + '\0' + s.dev + ':' + s.ino) }
}

export function target(root, choice) {
  requireValid(directory(root, choice.relative).token === choice.token, 409)
  return resolveDir(root, choice.relative)
}

export function matchesScope(root, path) {
  if (!root?.mode) return false
  const choice = root.selection.find((c) => path.startsWith(resolveDir(root, c.relative) + sep))
  if (!choice) return false
  try {
    target(root, choice)
    return true
  } catch {
    return false
  }
}

export const scopeRevision = (root) => hash(JSON.stringify([root.id, root.mode, root.selection]))

export function validateSelection(root, data) {
  requireValid(scopeRevision(root) === data.revision, 409)
  const { selection } = data
  requireValid(
    Array.isArray(selection) &&
      selection.length <= maxSelected &&
      (selection.length === 0) === (data.mode === null),
  )
  const paths = []
  const checked = selection.map((entry) => {
    requireValid(entry && typeof entry.token === 'string')
    const path = target(root, entry)
    requireValid(!paths.some((p) => p === path || p.startsWith(path + sep) || path.startsWith(p + sep)))
    paths.push(path)
    return { relative: entry.relative, token: entry.token }
  })
  if (
    root.selection.some(
      (old) =>
        !paths.some(
          (p) => resolveDir(root, old.relative) === p || resolveDir(root, old.relative).startsWith(p + sep),
        ),
    )
  )
    requireValid(data.confirmRemove === true)
  return checked
}

// List one directory only. Keep at most one page of names, regardless of how
// many files are in the share. Never return a host path or a file name.
export async function browseDirectories(root, body, pin) {
  requireValid(body && typeof body === 'object' && !Array.isArray(body))
  const { relative = '', after = '' } = body
  requireValid(typeof after === 'string' && (!after || visibleDirectory(after)))
  const current = directory(root, relative)
  const path = resolveDir(root, relative)
  const parent = process.platform === 'linux' ? pin(path) : null
  const names = []
  try {
    for await (const entry of await opendir(parent?.base ?? path)) {
      const name = entry.name
      if (!entry.isDirectory() || !visibleDirectory(name) || name <= after) continue
      if (names.length > pageSize && name >= names.at(-1)) continue
      let index = names.length
      while (index && names[index - 1] > name) index--
      names.splice(index, 0, name)
      if (names.length > pageSize + 1) names.pop()
    }
    target(root, current)
    const more = names.length > pageSize
    if (more) names.pop()
    const entries = names.map((name) => {
      const child = relative ? relative + '/' + name : name
      try {
        return directory(root, child)
      } catch {
        return { relative: child, unavailable: true }
      }
    })
    return { current, entries, after: more ? names.at(-1) : null }
  } finally {
    parent?.close()
  }
}
