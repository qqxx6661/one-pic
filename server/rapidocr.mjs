import { trackWorker } from './resources.mjs'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('../plugins/rapidocr/worker.py', import.meta.url))

export function rapidOCR(python) {
  return {
    id: 'rapidocr-1.4.4-ppocrv4-v1',
    stepMs: 2000,
    async *run(fd, done, signal) {
      // No gallery path, password, session or database credentials in argv or env.
      const child = spawn(python, ['-I', script, String(done), String(this.stepMs)], {
        stdio: ['ignore', 'pipe', 'ignore', fd],
        env: { PATH: process.env.PATH, OPENBLAS_NUM_THREADS: '1', OMP_NUM_THREADS: '1' },
      })
      const finished = new Promise((resolve) => {
        child.once('error', () => resolve(false))
        child.once('close', (code) => resolve(code === 0))
      })
      trackWorker(child, 'ocr')
      const stop = () => child.kill('SIGKILL')
      const timeout = setTimeout(stop, 90_000)
      signal.addEventListener('abort', stop, { once: true })
      try {
        for await (const line of createInterface({ input: child.stdout })) {
          timeout.refresh()
          if (signal.aborted) return
          if (line.length > 300_000) throw Error('Invalid plugin response')
          yield JSON.parse(line)
        }
        if (!(await finished)) throw Error('RapidOCR worker failed')
      } finally {
        clearTimeout(timeout)
        signal.removeEventListener('abort', stop)
        stop()
        await finished
      }
    },
  }
}
