// Disposable loopback service for the emulator. Never use a real account or mount.
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { mkdtemp, mkdir, copyFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { library } from '../../server/library.mjs'
import { createApp } from '../../server/main.mjs'
const temp = await mkdtemp(join(tmpdir(), 'onepic-android-'))
const photos = join(temp, 'photos')
await mkdir(photos)
await copyFile('public/demo/0.webp', join(photos, 'train.webp'))
const mounts = [{ path: photos, allowWrite: true }]
const database = join(temp, 'onepic.db')
const lib = await library(mounts, database)
await lib.mount(lib.folders().folders[0].id, { mode:'rw', previous:null, confirmWrite:true })
const code = randomUUID()
const auth = lib.accounts({ fresh:true, password:code })
await auth.authenticate('setup', { username:'tester', password:process.env.TEST_PASSWORD, code })
const base = (await lib.organize({action:'state'}, undefined, 'admin')).folders[0].id
await lib.organize({action:'space', base, name:'Phone'}, undefined, 'admin')
lib.close()
const app = await createApp({ mounts, database, maintenanceOptions:{containerPaths:true} })
app.listen(4183, '127.0.0.1', () => console.log('Local test service ready'))

// Record only fixed test milestones. Never log request headers, paths or account information.
app.on('request', (req, res) => {
  res.once('finish', () => {
    if (res.statusCode < 200 || res.statusCode >= 300) return
    const record = (event) => appendFileSync('android-events.log', event + '\n')
    if (req.url === '/api/login') record('login')
    if (req.url === '/api/v1/media/query') record('media')
    if (req.url.startsWith('/api/file/')) record('saved')
    if (req.url === '/api/v1/upload') {
      const path = join(photos, 'Phone', 'Pick.webp')
      if (existsSync(path) && readFileSync(path).equals(readFileSync('public/demo/1.webp'))) record('uploaded')
    }
  })
})
