// npm run build:demo first. Embed only the verified sample build, never a media folder.
import { build } from 'vite'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { samples } from '../src/library.ts'
const data = {}
async function asset(path) {
  const bytes = await readFile('dist-demo/' + path)
  return {
    src:
      'data:' + (path.endsWith('.mp4') ? 'video/mp4' : 'image/webp') + ';base64,' + bytes.toString('base64'),
    bytes: bytes.length,
  }
}
for (const m of samples) {
  const n = m.id.slice(1)
  data[m.id] = await asset('demo/' + n + (m.video ? '.mp4' : '.webp'))
  if (m.video) data[m.id].poster = (await asset('thumbs/' + n + '.webp')).src
}
for (const n of [0, 1]) data['s' + n + '-small'] = await asset('thumbs/' + n + '.webp')
const [result] = await build({
  configFile: false,
  publicDir: false,
  envFile: false,
  define: { 'process.env.NODE_ENV': '"production"' },
  build: { write: false, lib: { entry: 'design/app.jsx', formats: ['iife'], name: 'Preview' } },
})
const js = result.output.find((f) => f.type === 'chunk').code
const css = result.output.find((f) => f.fileName.endsWith('.css')).source
const html = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; media-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'none'; base-uri 'none'; form-action 'none'">
<title>One Pic · 设计预览</title><style>${css}</style></head>
<body style="margin:0"><div id="root"></div><script>window.media=${JSON.stringify(data)};${js.replace(/<\/script/gi, '<\\/script')}</script></body></html>`
await mkdir('dist-design', { recursive: true })
await writeFile('dist-design/one-pic.html', html)
console.log('Offline design preview', Buffer.byteLength(html))
