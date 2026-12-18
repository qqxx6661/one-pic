// Embed the demo media and the one Vite entry so the downloaded HTML also works offline.
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
const load = (path) => readFile(join('dist', path), 'utf8')
const html = await load('index.html')
const css = await load(html.match(/href="([^"]+\.css)"/)[1])
const js = await load(html.match(/src="([^"]+\.js)"/)[1])
const samples = {}
for (const name of await readdir('dist/demo')) {
  const type = name.endsWith('mp4') ? 'video/mp4' : 'image/webp'
  samples[name] = 'data:' + type + ';base64,' + (await readFile('dist/demo/' + name)).toString('base64')
}
const result = html
  .replace(/<script[^>]*src="[^"]+\.js"[^>]*><\/script>/, '')
  .replace(/<link[^>]+\.css"[^>]*>/, () => '<style>' + css + '</style>')
  .replace(
    '</body>',
    () =>
      '<script>window.onePicSamples=' +
      JSON.stringify(samples) +
      '</script>\n<script type="module">' +
      js.replace(/<\/script/gi, '<\\/script') +
      '</script></body>',
  )
await writeFile('dist/one-pic.html', result)
