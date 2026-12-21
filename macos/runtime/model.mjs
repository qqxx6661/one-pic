// Same normalized 768-dimensional SigLIP vectors as plugins/inference/model.py.
import { join } from 'node:path'
import { readFile } from 'node:fs/promises'
import * as ort from 'onnxruntime-node'
import jpeg from 'jpeg-js'

export async function encoder(root, kind, accelerated = false) {
  const text = kind === 'text'
  let tokenizer
  if (text) {
    const { SentencePieceProcessor } = await import('@sctg/sentencepiece-js')
    tokenizer = new SentencePieceProcessor()
    await tokenizer.loadFromB64StringModel((await readFile(join(root, 'spiece.model'))).toString('base64'))
  }
  const file = join(root, kind + '_model_quantized.onnx')
  const preferred = process.platform === 'darwin' ? 'coreml' : 'dml'
  const supported = accelerated && ort.listSupportedBackends().some((b) => b.name === preferred)
  const load = (provider) =>
    ort.InferenceSession.create(file, {
      executionProviders: provider === 'cpu' ? ['cpu'] : [provider, 'cpu'],
      executionMode: 'sequential',
      // Intel Macs lack VNNI. Avoid saturation of the intermediate U8S8 sums
      // on AVX2, which otherwise distorts multilingual similarity scores.
      ...(process.arch === 'x64' && { extra: { session: { x64quantprecision: '1' } } }),
      intraOpNumThreads: 1,
      interOpNumThreads: 1,
      enableMemPattern: false,
      enableCpuMemArena: false,
    })
  let provider = supported ? preferred : 'cpu',
    session
  try {
    session = await load(provider)
  } catch (e) {
    if (provider === 'cpu') throw e
    provider = 'cpu'
    session = await load(provider)
  }
  return {
    get provider() {
      return provider
    },
    close: () => session.release(),
    async run(data) {
      let feed
      if (text) {
        const ids = tokenizer
          .encodeIds(data.toString('utf8').toLowerCase().trim().replace(/\s+/gu, ' '))
          .slice(0, 63)
        const values = new BigInt64Array(64).fill(1n)
        values.set(ids.map(BigInt))
        feed = { input_ids: new ort.Tensor('int64', values, [1, 64]) }
      } else {
        const image = jpeg.decode(data, {
          useTArray: true,
          formatAsRGBA: false,
          maxResolutionInMP: 2,
          maxMemoryUsageInMB: 48,
        })
        const values = new Float32Array(3 * 256 * 256)
        const { width, height, data: rgb } = image
        for (let y = 0; y < 256; y++)
          for (let x = 0; x < 256; x++) {
            const a = Math.min(width - 1, Math.max(0, ((x + 0.5) * width) / 256 - 0.5))
            const b = Math.min(height - 1, Math.max(0, ((y + 0.5) * height) / 256 - 0.5))
            const i = Math.floor(a),
              j = Math.floor(b),
              u = a - i,
              v = b - j
            const left = j * width + i,
              right = j * width + Math.min(i + 1, width - 1)
            const next = j < height - 1 ? width : 0
            for (let c = 0; c < 3; c++) {
              const row = (offset) =>
                (1 - u) * rgb[(left + offset) * 3 + c] + u * rgb[(right + offset) * 3 + c]
              values[c * 65536 + y * 256 + x] = ((1 - v) * row(0) + v * row(next)) / 127.5 - 1
            }
          }
        feed = { pixel_values: new ort.Tensor('float32', values, [1, 3, 256, 256]) }
      }
      let result
      try {
        result = await session.run(feed)
      } catch (e) {
        if (provider === 'cpu') throw e
        await session.release()
        session = await load('cpu')
        provider = 'cpu'
        result = await session.run(feed)
      }
      const vec = result.pooler_output.data,
        norm = Math.hypot(...vec)
      if (!Number.isFinite(norm) || !norm || vec.length !== 768) throw Error('Invalid embedding')
      return Array.from(vec, (v) => v / norm)
    },
  }
}
