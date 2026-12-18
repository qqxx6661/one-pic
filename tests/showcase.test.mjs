import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'vite'

// Exercise the same boundary as scripts/demo.mjs in CI, without publishing
// any files or requiring ImageMagick to regenerate the sample thumbnails.
test('public bundle excludes private preview, gallery and storage clients', async () => {
  const result = await build({
    mode: 'showcase',
    base: './',
    publicDir: false,
    envFile: false,
    logLevel: 'silent',
    build: { write: false, sourcemap: false },
  })
  const chunks = result.output.filter((file) => file.type === 'chunk')
  assert.ok(chunks.length)
  for (const { code, fileName } of chunks)
    assert.ok(!/indexedDB|localStorage|\/api\/|ONEPIC_|sourceMappingURL/.test(code), fileName)
})
