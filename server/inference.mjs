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
        () => client.destroy(Error('Inference timeout')),
        kind === 'status' ? 1200 : 40000,
      )
      client.once('connect', () => {
        client.write(kind + ' ' + data.length + '\n')
        if (data.length) client.write(data)
      })
      client.on('data', (chunk) => {
        if ((bytes += chunk.length) > 128 * 1024) client.destroy(Error('Oversized result'))
        else chunks.push(chunk)
      })
      client.on('error', reject)
      client.once('close', () => {
        clearTimeout(timer)
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString()))
        } catch {
          reject(Error('Inference unavailable'))
        }
      })
    })
  }
  // One model is active at a time. Cancel a stale search before loading a model.
  let tail = Promise.resolve()
  return {
    status: () => send('status', Buffer.alloc(0)).catch(() => null),
    run(kind, data, signal) {
      const result = tail.then(() => send(kind, data, signal))
      tail = result.then(
        () => {},
        () => {},
      )
      return result
    },
  }
}
