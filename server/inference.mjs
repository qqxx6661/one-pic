import { createConnection } from 'node:net'

// No hostname, media path, account or database reaches the model container.
export function localInference(socket = '/run/onepic-ai/worker.sock') {
  function send(kind, data, signal) {
    return new Promise((resolve, reject) => {
      signal?.throwIfAborted()
      const client = createConnection({ path: socket, signal })
      const chunks = []
      let bytes = 0
      const timer = setTimeout(
        () => client.destroy(Object.assign(Error('Inference timeout'), { code: 'ETIMEDOUT' })),
        kind === 'status' ? 1200 : kind === 'ocr' ? 110000 : kind === 'faces' ? 60000 : 40000,
      )
      client.once('connect', () => {
        client.write(kind + ' ' + data.length + '\n')
        if (data.length) client.write(data)
      })
      client.on('data', (chunk) => {
        if ((bytes += chunk.length) > 256 * 1024) client.destroy(Error('Oversized result'))
        else chunks.push(chunk)
      })
      client.on('error', reject)
      client.once('close', () => {
        clearTimeout(timer)
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString())
          if (parsed && typeof parsed === 'object' && parsed.error === 'timeout') {
            reject(Object.assign(Error('Inference timeout'), { code: 'ETIMEDOUT' }))
            return
          }
          resolve(parsed)
        } catch {
          reject(Error('Inference unavailable'))
        }
      })
    })
  }
  // One model is active at a time. Cancel a stale search before loading a model.
  let splitVideo
  async function status() {
    const result = await send('status', Buffer.alloc(0)).catch(() => null)
    if (result) splitVideo = !!result.video
    return result
  }
  let tail = Promise.resolve()
  return {
    status,
    run(kind, data, signal, video = false) {
      const result = tail.then(async () => {
        // An older companion only accepts the shared vision message.
        if (video && splitVideo === undefined) await status()
        return send(video && splitVideo ? 'video' : kind, data, signal)
      })
      tail = result.then(
        () => {},
        () => {},
      )
      return result
    },
  }
}
