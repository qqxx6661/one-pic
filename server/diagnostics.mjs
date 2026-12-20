// Store only stable categories. Exceptions can contain file paths, process
// arguments or model output and must not reach the browser or database.
const causes = new Map([
  ['EACCES', 'permission'],
  ['EPERM', 'permission'],
  ['ENOENT', 'changed'],
  ['ESTALE', 'changed'],
  ['Read failed', 'read'],
  ['EIO', 'read'],
  ['ENOMEM', 'memory'],
  ['ENOSPC', 'space'],
  ['ETIMEDOUT', 'timeout'],
  ['Unsupported media', 'decode'],
  ['No preview', 'decode'],
  ['Missing frame', 'decode'],
  ['Missing OCR preview', 'decode'],
  ['Invalid duration', 'duration'],
  ['Incomplete video', 'duration'],
  ['Media changed', 'changed'],
  ['Offline recognition failed', 'ocr'],
  ['Invalid recognition format', 'ocr'],
  ['Inference timeout', 'timeout'],
  ['Inference unavailable', 'model'],
  ['Invalid embedding', 'model'],
  ['Unknown model', 'model'],
  ['Oversized result', 'model'],
  ['Invalid OCR text', 'ocr'],
  ['Invalid OCR result', 'ocr'],
  ['Invalid JPEG', 'ocr'],
  ['Unexpected frame', 'decode'],
])
export function failureCode(error) {
  return causes.get(error?.code) ?? causes.get(error?.message) ?? 'unknown'
}

// A short, bounded window of successful completions. Use wall time across
// concurrent slots, never sum worker durations. Pauses start a new window.
export function pace(clock) {
  const samples = []
  return {
    start() {
      if (!samples.length) samples.push(clock())
    },
    complete() {
      samples.push(clock())
      if (samples.length > 61) samples.shift()
    },
    reset() {
      samples.length = 0
    },
    read(counts) {
      const pending = (counts.queued ?? 0) + (counts.running ?? 0)
      const elapsed = clock() - samples[0]
      const n = samples.length - 1
      if (!pending || n < 2 || !(elapsed > 0)) return undefined
      return {
        hourly: Math.round((n * 36000000) / elapsed) / 10,
        seconds: Math.ceil((pending * elapsed) / (1000 * n)),
        samples: n,
      }
    },
  }
}
