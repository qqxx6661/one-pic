// Same normalized 768-dimensional SigLIP vectors as plugins/inference/model.py.
import { join } from 'node:path'
import { readFile } from 'node:fs/promises'
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'
import jpeg from 'jpeg-js'

// Native Intel inference on the reference Macs returned unusable scores
// for the quantized model. Keep the same weights and preprocessing, using
// portable SIMD in a dedicated worker so it never stalls the HTTP server.
function portableEncoder(root, kind) {
  const worker = new Worker(new URL(import.meta.url), { workerData: { root, kind } })
  let pending,
    stopped = false
  function stop() {
    stopped = true
    pending?.reject(Error('Local encoder stopped'))
    pending = undefined
  }
  worker.on('error', stop)
  worker.on('exit', stop)
  worker.on('message', (value) => {
    if (!pending) return
    if (value === null) pending.reject(Error('Local inference failed'))
    else pending.resolve(value)
    pending = undefined
  })
  return {
    close: () => worker.terminate(),
    run(data) {
      if (stopped || pending) return Promise.reject(Error('Local encoder unavailable'))
      return new Promise((resolve, reject) => {
        pending = { resolve, reject }
        worker.postMessage(data)
      })
    },
  }
}

export async function encoder(root, kind, portable = process.arch === 'x64') {
  if (portable && isMainThread) return portableEncoder(root, kind)
  const ort = portable ? await import('onnxruntime-web') : await import('onnxruntime-node')
  if (portable) {
    ort.env.wasm.numThreads = 1
    ort.env.wasm.proxy = false
  }
  const text = kind === 'text'
  let tokenizer
  if (text) {
    const { SentencePieceProcessor } = await import('@sctg/sentencepiece-js')
    tokenizer = new SentencePieceProcessor()
    await tokenizer.loadFromB64StringModel((await readFile(join(root, 'spiece.model'))).toString('base64'))
  }
  const session = await ort.InferenceSession.create(join(root, kind + '_model_quantized.onnx'), {
    executionProviders: [portable ? 'wasm' : 'cpu'],
    intraOpNumThreads: 1,
    interOpNumThreads: 1,
    enableMemPattern: false,
    enableCpuMemArena: false,
  })
  return {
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
      const result = await session.run(feed)
      const vec = result.pooler_output.data,
        norm = Math.hypot(...vec)
      if (!Number.isFinite(norm) || !norm || vec.length !== 768) throw Error('Invalid embedding')
      return Array.from(vec, (v) => v / norm)
    },
  }
}

if (!isMainThread && parentPort) {
  const local = await encoder(workerData.root, workerData.kind, true)
  parentPort.on('message', async (data) => {
    try {
      parentPort.postMessage(await local.run(Buffer.from(data)))
    } catch {
      parentPort.postMessage(null)
    }
  })
}
