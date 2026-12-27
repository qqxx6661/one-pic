import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { readJson } from './route-http.mjs'

const actions = new Set(['login', 'setup', 'recover', 'password', 'pair', 'logout', 'users'])

export async function handleAuth(ctx) {
  const { req, res, path, read, auth, token, session, cookieFlags, desktop, database, send, json } = ctx
  if (path === '/api/auth' && read) {
    json(auth.profile(session))
    return true
  }
  const action = path.slice(5)
  if (!actions.has(action)) return false
  if (action === 'logout' && req.method === 'POST') {
    auth.drop(token)
    res.setHeader('Set-Cookie', 'onepic=' + cookieFlags + '; Max-Age=0')
    send(204)
    return true
  }
  if (action === 'users') {
    if (!session) {
      send(401)
      return true
    }
    if (session.user.role !== 'admin') {
      send(403)
      return true
    }
    if (read) {
      json(auth.list())
      return true
    }
  }
  if (req.method !== 'POST') {
    send(405)
    return true
  }
  if (req.headers['content-type'] !== 'application/json') {
    send(415)
    return true
  }
  const { data, error } = await readJson(req, action === 'users' ? 640 * 1024 : 4096)
  if (error || !data || typeof data !== 'object' || Array.isArray(data)) {
    send(error || 400)
    return true
  }
  try {
    if (action === 'users') json(await auth.manage(session, data))
    else if (action === 'pair') json(auth.pairing(token))
    else {
      if (desktop && action === 'setup' && auth.profile().phase === 'setup')
        data.code = (await readFile(join(dirname(database), 'setup-code.txt'), 'utf8')).trim()
      const freshToken = await auth.authenticate(action, data, token)
      auth.drop(token)
      res.setHeader('Set-Cookie', 'onepic=' + freshToken + cookieFlags + '; Max-Age=28800')
      send(204)
    }
  } catch (e) {
    send([400, 401, 403, 404, 409, 429].includes(e.status) ? e.status : 500)
  }
  return true
}
