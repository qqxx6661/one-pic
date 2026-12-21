// Produce the single, local-only entry page bundled by the macOS host.
import { build } from 'vite'
import { readFile, writeFile, mkdir, copyFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
const out = 'dist-mac'
const result = await build({
  mode: 'mac',
  envFile: false,
  publicDir: false,
  build: { write: false, sourcemap: false, target: 'safari17' },
})
const code = result.output.filter((f) => f.type === 'chunk')
const styles = result.output.filter((f) => f.fileName.endsWith('.css'))
if (code.length !== 1 || styles.length !== 1) throw Error('Expected one JS entry and one stylesheet')
const script = code[0].code.replace(/<\/script/gi, '<\\/script')
const css = styles[0].source + '\n' + (await readFile('macos/library.css', 'utf8'))
const digest = createHash('sha256').update(script).digest('base64')
const csp =
  "default-src 'none'; script-src 'sha256-" +
  digest +
  "'; style-src 'unsafe-inline'; img-src onepic-media: data:; connect-src 'none'; base-uri 'none'; form-action 'none'"
const page = (await readFile('index.html', 'utf8'))
  .replace(
    '<title>One Pic · 私人图库</title>',
    () =>
      `<meta http-equiv="Content-Security-Policy" content="${csp}"><title>One Pic</title><style>${css}</style>`,
  )
  .replace(
    '<script type="module" src="/src/main.tsx"></script>',
    () => `<script type="module">${script}</script>`,
  )
if (!page.includes('onepic-media://thumb') || page.includes('src="/src/'))
  throw Error('Unexpected entry point')
await mkdir(out, { recursive: true })
await writeFile(out + '/OnePic.html', page)
const licenses = await Promise.all(
  ['react', 'react-dom', 'scheduler', 'lucide-react'].map(
    async (name) => name + '\n' + (await readFile('node_modules/' + name + '/LICENSE', 'utf8')),
  ),
)
await writeFile(out + '/NOTICES.txt', licenses.join('\n'))
for (const name of [
  'build.sh',
  'Host.swift',
  'Library.swift',
  'Images.swift',
  'Folders.swift',
  'Info.plist',
  'OnePic.entitlements',
  'Icon.png',
]) {
  await copyFile('macos/' + name, out + '/' + name)
}
