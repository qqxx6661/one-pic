// The app starts exactly one child. Only the private pipe can authorize a path.
import { createInterface } from 'node:readline'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { realpathSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { createApp } from '../server/main.mjs'
import { issueRecovery } from '../server/recover.mjs'
import { macSampler } from '../server/resources.mjs'
import { localModels, recognizer } from './inference.mjs'

const win = process.platform === 'win32'
if (!win) process.umask(0o077)
const native = win ? await import('./windows.mjs') : createRequire(import.meta.url)('./desktop.node')
const input = createInterface({ input: process.stdin })
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\n')
const initial = await new Promise((resolve) => input.once('line', (line) => resolve(JSON.parse(line))))
const state = initial.state
const database = join(state, 'library.sqlite')
const directory = []
const offline = [...initial.offline]
// Windows can supply a DOS 8.3 path for a selected folder. Normalize via
// the OS, as fs.promises.realpath does when checking each scanned entry.
const canonical = win ? realpathSync.native : realpathSync
function resolve(config) {
  const path = canonical(native.resolve(Buffer.from(config.bookmark, 'base64')))
  if (path !== canonical(config.path)) throw Error('Authorization changed')
  return { path, nativeId: config.id, allowWrite: !!config.writable, preferWrite: !!config.preferWrite }
}
for (const item of initial.roots) {
  try {
    directory.push(resolve(item))
  } catch {
    offline.push(item.name)
  }
}
let reply
const secret = randomBytes(32).toString('hex')
const { ai, models, hasModels, modelBytes, download, downloadStatus, hardware, enable } = localModels(state)
const desktop = {
  secret,
  legacy: initial.legacy,
  imported: () => send({ event: 'imported' }),
  modify: native.modify,
  offline,
  hasModels,
  modelBytes,
  download,
  downloadStatus,
  hardware,
  enable,
  models,
  remember: (id) => send({ event: 'remember', id }),
  forget: (id) => send({ event: 'forget', id }),
  pick(action) {
    return new Promise((ok, fail) => {
      reply = (message) => {
        try {
          if (message.error) throw Error('Authorization failed')
          ok(message.folder ? resolve(message.folder) : null)
        } catch (e) {
          fail(e)
        }
      }
      send({ event: action })
    })
  },
}
const app = await createApp({
  desktop,
  directory,
  database,
  recognizer,
  ai,
  scanDelayMs: 20,
  previewOptions: { limitMiB: 256, delayMs: 100, sample: macSampler(native.usage) },
  maintenanceOptions: { reserveMiB: 512 },
})
input.on('line', (line) => {
  const data = JSON.parse(line)
  if (data.event === 'recovery') send({ event: 'recovery', code: issueRecovery(database) })
  if (data.event === 'selection' && reply) {
    const callback = reply
    reply = undefined
    callback(data)
  }
})
let closing = false
function close() {
  if (closing) return
  closing = true
  app.close(async () => {
    try {
      await ai.close()
    } finally {
      native.finish()
    }
  })
  app.closeAllConnections()
  setTimeout(() => native.finish(), 3500).unref()
}
input.once('close', close)
process.once('SIGTERM', close)
app.listen(0, '127.0.0.1', () => send({ event: 'ready', port: app.address().port, secret }))
