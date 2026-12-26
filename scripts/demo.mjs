// Public builds contain only the frontend and the reviewed synthetic fixtures.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { build } from 'vite'
import { samples } from '../src/library.ts'

// The APK ships its own copy and may run on an older system WebView.
const android = process.argv.includes('--android')
const out = android ? 'dist-android/showcase' : 'dist-demo'
const approved = new Map(
  (await readFile(new URL('demo.sha256', import.meta.url), 'utf8'))
    .trim()
    .split(/\r?\n/)
    .map((line) => line.split('  ').reverse()),
)

await build({
  mode: 'showcase',
  base: './',
  publicDir: false,
  envFile: false,
  plugins: android ? [{
    name: 'onepic-offline-webview',
    enforce: 'pre',
    transform(code, id) {
      if (id.endsWith('/src/main.tsx')) return "import '../android/compat.js'\n" + code
    },
  }] : [],
  build: {
    outDir: out, emptyOutDir: true, sourcemap: false,
    ...(android && { target: 'chrome69', cssTarget: 'chrome69' }),
  },
})
const html = await readFile(out + '/index.html', 'utf8')
const policy =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'; media-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'"
await writeFile(
  out + '/index.html',
  html.replace('<title>One Pic · 私人图库</title>', '<title>One Pic · 示例图库</title>').replace(
    '<head>',
    `<head>
    <meta http-equiv="Content-Security-Policy" content="${policy}" />
    <link rel="icon" href="./icon.svg" />
    <meta name="robots" content="noindex" />`,
  ),
)
await writeFile(out + '/.nojekyll', '')

await mkdir(out + '/demo')
await mkdir(out + '/thumbs')
for (const item of samples) {
  const id = item.id.slice(1)
  const photo = id + '.webp'
  for (const name of item.video ? [photo, id + '.mp4'] : [photo]) {
    const bytes = await readFile('public/demo/' + name)
    if (createHash('sha256').update(bytes).digest('hex') !== approved.get(name))
      throw new Error('Unapproved demo asset: ' + name)
    if (name === photo) {
      execFileSync(
        'magick',
        ['webp:-', '-resize', '320x>', '-strip', '-quality', '67', out + '/thumbs/' + photo],
        { input: bytes },
      )
      // Keep the measured small-copy fixture unchanged. The lead tile is displayed at twice its size.
      if (item.id === 's0')
        execFileSync(
          'magick',
          ['webp:-', '-resize', '800x>', '-strip', '-quality', '82', out + '/thumbs/cover.webp'],
          { input: bytes },
        )
      if (item.video) continue
    }
    await writeFile(out + '/demo/' + name, bytes)
    // Extract the actual first frame of each measured shot from the approved clip.
    if (item.video)
      for (const { at } of item.scenes) {
        execFileSync('ffmpeg', [
          '-v',
          'error',
          '-y',
          '-ss',
          String(at),
          '-i',
          out + '/demo/' + name,
          '-frames:v',
          '1',
          '-threads',
          '1',
          '-vf',
          'scale=192:-2',
          '-c:v',
          'libwebp',
          '-quality',
          '78',
          out + '/thumbs/' + item.id + '-' + at + '.webp',
        ])
      }
  }
}
// Use a captioned frame from the verified clip for photo OCR. The original
// thumbnail remains the smaller uncaptioned version in the similarity group.
execFileSync('ffmpeg', [
  '-v',
  'error',
  '-y',
  '-ss',
  '9',
  '-i',
  out + '/demo/2.mp4',
  '-frames:v',
  '1',
  '-threads',
  '1',
  '-c:v',
  'libwebp',
  '-quality',
  '85',
  out + '/demo/0.webp',
])
await copyFile(new URL('demo-icon.svg', import.meta.url), out + '/icon.svg')

// Fail closed if the frontend accidentally starts shipping private-mode code.
for (const name of await readdir(out + '/assets')) {
  if (!/^index-[\w-]+\.(js|css)$/.test(name)) throw new Error('Unexpected asset: ' + name)
  const text = await readFile(out + '/assets/' + name, 'utf8')
  if (/indexedDB|localStorage|showDirectoryPicker|\/api\/|ONEPIC_|sourceMappingURL/.test(text))
    throw new Error('Check for private APIs or source maps in ' + name)
}
