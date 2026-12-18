import { spawn } from 'node:child_process'

const formats = {
  'image/jpeg': 'jpeg_pipe',
  'image/png': 'png_pipe',
  'image/webp': 'webp_pipe',
  'image/gif': 'gif',
  'image/avif': 'mov',
  'video/mp4': 'mov',
  'video/quicktime': 'mov',
  'video/webm': 'matroska',
}

// Give FFmpeg only a seekable descriptor for the verified original. Restrict
// the demuxer and protocols so a disguised playlist cannot fetch other files.
export async function makePreview({ handle, size, type }, signal) {
  if (signal.aborted || !size || !formats[type]) return null
  const video = type.startsWith('video/')
  const child = spawn(
    '/bin/sh',
    [
      '-c',
      'ulimit -s 1024 && ulimit -d 98304 && exec nice -n 15 ffmpeg "$@"',
      'onepic-preview',
      '-nostdin',
      '-hide_banner',
      '-loglevel',
      video ? 'info' : 'error',
      '-nostats',
      '-max_alloc',
      '67108864',
      '-filter_threads',
      '1',
      '-threads',
      '1',
      '-probesize',
      '1048576',
      '-analyzeduration',
      '1000000',
      '-max_pixels',
      '64000000',
      '-protocol_whitelist',
      'fd',
      '-f',
      formats[type],
      ...(video ? ['-skip_frame', 'nokey'] : []),
      // Slow read-ahead for long clips while the decoder produces its first frame.
      ...(video && size > 8 * 1024 * 1024 ? ['-readrate', '12', '-readrate_initial_burst', '0.1'] : []),
      ...(type === 'image/jpeg' && size >= 131072 ? ['-lowres', '1'] : []),
      '-fd',
      '3',
      '-i',
      'fd:',
      '-map',
      video ? '0:V:0' : '0:v:0',
      '-an',
      '-sn',
      '-dn',
      '-frames:v',
      '1',
      '-map_metadata',
      '-1',
      '-vf',
      "scale='min(480,iw)':'min(480,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2:out_range=full,setsar=1",
      '-c:v',
      'mjpeg',
      '-threads',
      '1',
      '-pix_fmt',
      'yuvj420p',
      '-q:v',
      '5',
      '-f',
      'image2pipe',
      'pipe:1',
    ],
    {
      stdio: ['ignore', 'pipe', 'pipe', handle.fd],
      env: { PATH: process.env.PATH, MALLOC_ARENA_MAX: '1', OMP_NUM_THREADS: '1' },
    },
  )
  const stop = () => child.kill('SIGKILL')
  signal.addEventListener('abort', stop, { once: true })
  const timer = setTimeout(stop, 8000)
  try {
    let bytes = 0
    let info = ''
    const chunks = []
    child.stdout.on('data', (chunk) => {
      bytes += chunk.length
      if (bytes > 256 * 1024) stop()
      else chunks.push(chunk)
    })
    // Keep only bounded diagnostic text long enough to read the duration.
    child.stderr.on('data', (chunk) => {
      if (info.length < 16384) info += chunk.toString().slice(0, 16384 - info.length)
    })
    const ok = await new Promise((resolve) => {
      child.once('error', () => resolve(false))
      child.once('close', (code) => resolve(code === 0))
    })
    if (!ok || signal.aborted || bytes > 256 * 1024) return null
    const jpeg = Buffer.concat(chunks)
    if (jpeg[0] !== 255 || jpeg[1] !== 216 || jpeg.at(-2) !== 255 || jpeg.at(-1) !== 217) return null
    const match = video && info.match(/^  Duration: (\d{2,5}):(\d\d):(\d\d\.\d+)/m)
    const seconds = match ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) : null
    return { jpeg, seconds }
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', stop)
  }
}
