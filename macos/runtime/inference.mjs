import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, constants, statSync } from 'node:fs'
import { mkdir, open, rename, rm, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { trackWorker } from '../server/resources.mjs'
import { offlineOCR } from '../server/offline-ocr.mjs'

const files = {
  'vision_model_quantized.onnx': '9dd7c669514965a47cd1013c8069f2cb144b3e45786c0cf5ec363f283780bc7c',
  'text_model_quantized.onnx': 'dbcd59207739cc2a222a881b766d32f37a7297e981f5f9594d36d52b741b0164',
  'spiece.model': 'ef78f86560d809067d12bac6c09f19a462cb3af3f54d2b8acbba26e1433125d6',
}
export const recognizer = {
  ...offlineOCR,
  id: 'apple.vision.zh-en',
  enhancedId: 'apple.vision.zh-en.enhanced',
  recognize: (jpeg, signal) => recognize(jpeg, signal, false),
}
function recognize(jpeg, signal, high) {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const child = spawn('OnePicTool', ['ocr', high ? 'enhanced' : 'basic'], {
      stdio: ['pipe', 'pipe', 'ignore'],
      signal,
      timeout: 30000,
      killSignal: 'SIGKILL',
    })
    trackWorker(child, high ? 'enhanced' : 'ocr')
    let output = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (s) => {
      output += s
      if (output.length > 65536) child.kill('SIGKILL')
    })
    child.stdin.on('error', reject)
    child.on('error', reject)
    child.on('close', (code) => {
      try {
        if (code !== 0) throw Error('Vision failed')
        resolve(JSON.parse(output))
      } catch (error) {
        reject(error)
      }
    })
    child.stdin.end(jpeg)
  })
}
export function localModels(state) {
  const root = join(state, 'SigLIP-443f7a60')
  const hasModels = () => Object.keys(files).every((name) => existsSync(join(root, name)))
  async function models({ path }) {
    if (hasModels()) return
    await mkdir(state, { recursive: true, mode: 0o700 })
    const temp = await mkdtemp(join(state, '.install-'))
    try {
      for (const [name, hash] of Object.entries(files)) {
        const data = await open(
          join(path, name),
          constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
        )
        try {
          const st = await data.stat()
          if (!st.isFile() || st.size > 300 * 1024 ** 2) throw Error('Not model')
          const dest = await open(join(temp, name), 'wx', 0o600)
          const digest = createHash('sha256')
          try {
            for await (const chunk of data.createReadStream({ autoClose: false, end: st.size - 1 })) {
              digest.update(chunk)
              await dest.writeFile(chunk)
            }
          } finally {
            await dest.close()
          }
          if (digest.digest('hex') !== hash) throw Error('Model mismatch')
        } finally {
          await data.close()
        }
      }
      await rename(temp, root)
    } finally {
      await rm(temp, { recursive: true, force: true })
    }
  }
  const meters = Object.fromEntries(
    ['vision', 'video'].map((k) => [k, { calls: 0, failures: 0, cpuMs: 0, busyMs: 0 }]),
  )
  let chain = Promise.resolve(),
    timer,
    model,
    current,
    owner,
    busy = false
  async function unload() {
    clearTimeout(timer)
    await model?.close()
    current = undefined
    model = undefined
  }
  function run(kind, data, signal, video = false) {
    if (kind === 'ocr') return recognize(data, signal, true)
    const task = chain.then(async () => {
      signal.throwIfAborted()
      if (!hasModels() || !['vision', 'text'].includes(kind)) throw Error('Install SigLIP')
      clearTimeout(timer)
      const key = video ? 'video' : 'vision'
      const m = meters[key],
        begin = performance.now(),
        start = process.cpuUsage()
      owner = key
      busy = true
      m.calls++
      try {
        if (kind !== current) {
          await unload()
          m.startedAt = Date.now()
          const { encoder } = await import('./model.mjs')
          model = await encoder(root, kind)
          current = kind
        }
        signal.throwIfAborted()
        return await model.run(data)
      } catch (e) {
        m.failures++
        throw e
      } finally {
        busy = false
        m.busyMs += Math.round(performance.now() - begin)
        const delta = process.cpuUsage(start)
        m.cpuMs += Math.round((delta.user + delta.system) / 1000)
        timer = setTimeout(() => {
          chain = chain.then(unload).catch(() => {})
        }, 45000)
        timer.unref()
      }
    })
    chain = task.catch(() => {})
    return task
  }
  async function status() {
    return Object.fromEntries(
      Object.entries(meters).map(([key, meter]) => [
        key,
        { ...meter, loaded: !!model && owner === key, running: busy && owner === key },
      ]),
    )
  }
  const modelBytes = () =>
    hasModels() ? Object.keys(files).reduce((total, name) => total + statSync(join(root, name)).size, 0) : 0
  return { models, hasModels, modelBytes, ai: { run, status, close: () => chain.then(unload) } }
}
