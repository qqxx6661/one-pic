import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { byteRange } from './library.mjs'

export async function readJson(req, limit = 4096) {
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
export function parseOrigin(value) {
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

export function applySecurityHeaders(res) {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; frame-ancestors 'none'; media-src 'self' blob:; img-src 'self' blob: data: https:; style-src 'self' 'unsafe-inline'; base-uri 'none'",
  )
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
}

export async function serveStatic(ctx) {
  const { req, res, path, read, dist, catalog, desktop, html, send } = ctx
  if (read && path === '/') {
    send(
      200,
      desktop
        ? html.replace(
            '<head>',
            '<head><meta name="desktop" content="' + (process.platform === 'win32' ? 'win' : 'mac') + '">',
          )
        : html,
      'text/html; charset=utf-8',
    )
    return true
  }
  const type = { js: 'text/javascript', css: 'text/css', webp: 'image/webp', mp4: 'video/mp4' }[
    path.split('.').pop()
  ]
  if (
    !read ||
    !(/^\/assets\/[\w-]+\.(js|css)$/.test(path) || (!catalog && /^\/demo\/\d+\.(webp|mp4)$/.test(path)))
  )
    return false
  const bytes = await readFile(join(dist, path))
  if (type !== 'video/mp4') {
    send(200, bytes, type)
    return true
  }
  res.setHeader('Accept-Ranges', 'bytes')
  const range = req.headers.range
  if (!range) {
    send(200, bytes, type)
    return true
  }
  const part = byteRange(range, bytes.length)
  if (!part) {
    res.setHeader('Content-Range', 'bytes */' + bytes.length)
    send(416)
    return true
  }
  res.setHeader('Content-Range', `bytes ${part.start}-${part.end}/${bytes.length}`)
  send(206, bytes.subarray(part.start, part.end + 1), type)
  return true
}
