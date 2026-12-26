// Disposable loopback service for the emulator. Never use a real account or mount.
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
