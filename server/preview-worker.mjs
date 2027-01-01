import { trackWorker } from './resources.mjs'
import { readFileSync } from 'node:fs'
import { totalmem } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'

function containerMemoryMiB() {
  if (process.platform === 'linux') {
    for (const file of ['/sys/fs/cgroup/memory.max', '/sys/fs/cgroup/memory/memory.limit_in_bytes']) {
      try {
        const raw = readFileSync(file, 'utf8').trim()
        if (raw && raw !== 'max') {
          const bytes = Number(raw)
          if (Number.isFinite(bytes) && bytes > 0 && bytes < totalmem() * 2) return bytes / (1024 * 1024)
        }
      } catch {}
    }
  }
  return totalmem() / (1024 * 1024)
}

const spaciousContainer = containerMemoryMiB() >= 512

export function workerDataLimitKb(tier = 'default') {
  if (!spaciousContainer) return tier === 'enhanced' ? '147456' : tier === 'scene' ? '131072' : '98304'
  if (tier === 'video' || tier === 'scene') return '360448'
  if (tier === 'enhanced') return '262144'
  return '163840'
}

// The bundled FFmpeg is built without external x86 assembler. Its remaining
// inline SIMD paths produced non-deterministic pixels on Intel. Use the C
// implementation there for every decode, including scene and duplicate jobs.
export const codecFlags = process.platform === 'darwin' && process.arch === 'x64' ? ['-cpuflags', '0'] : []

const win = process.platform === 'win32'
const formats = {
  'image/tiff': 'tiff_pipe',
  'image/jpeg': 'jpeg_pipe',
  'image/png': 'png_pipe',
  'image/webp': 'webp_pipe',
  'image/gif': 'gif',
  'image/avif': 'mov',
  'video/mp4': 'mov',
  'video/quicktime': 'mov',
  'video/webm': 'matroska',
}

// Pass only a verified descriptor. No filesystem paths or playlist protocols.
// Locate the primary JPEG end marker, skipping length-delimited segments
// (including EXIF thumbnails), stuffed bytes, restarts and progressive scans.
export function primaryJpegEnd(data) {
  if (data.length < 4 || data.readUInt16BE(0) !== 0xffd8) return 0
  let offset = 2, entropy = false, scanned = false
  while (offset < data.length) {
    if (entropy) {
      offset = data.indexOf(0xff, offset)
      if (offset < 0) return 0
    }
    if (data[offset] !== 0xff) return 0
    while (data[offset] === 0xff) offset++
    const marker = data[offset++]
    if (marker === 0xd9) return scanned ? offset : 0
    if (entropy && (marker === 0 || (marker >= 0xd0 && marker <= 0xd7))) continue
    if (!marker || marker === 0xd8 || offset + 2 > data.length) return 0
    const length = data.readUInt16BE(offset)
    if (length < 2 || offset + length > data.length) return 0
    offset += length
    entropy = marker === 0xda
    if (entropy) scanned = true
  }
  return 0
}

export async function renderFrame(file, signal, kind, atMs = 0) {
  return decodeFrame(file, signal, kind, atMs)
}

async function decodeFrame(file, signal, kind, atMs, primary) {
  const { handle, size, type, paired } = file
  const enhanced = kind === 'enhanced'
  const faces = kind === 'faces'
  const text = kind === 'text' || enhanced
  const edge = enhanced ? 2240 : faces ? 1280 : text ? 1120 : kind === 'scene' ? 192 : 480
  const apple = process.platform === 'darwin'
  const heif =
    type === 'image/heic' || type === 'image/heif' || (apple && ['image/avif', 'image/tiff'].includes(type))
  const motion = kind === 'motion'
  const video = type.startsWith('video/')
  const semantic = kind === 'vision' || kind === 'videoVision' || kind === 'scene'
  if (signal.aborted || !size || (!heif && !formats[type]) || (motion && !(paired && video))) return null
  if (heif && !apple && !win) {
    // libvips auto-detects loaders. Refuse disguised files before invoking it.
    const head = Buffer.alloc(12)
    if (
      (await handle.read(head, 0, 12, 0)).bytesRead !== 12 ||
      !/^ftyp(heic|heix|hevc|hevx|mif1|msf1|avif)$/.test(head.toString('latin1', 4)) ||
      signal.aborted
    )
      return null
  }
  const maxBytes = (motion ? 6144 : kind === 'display' || enhanced ? 4096 : faces || text ? 1536 : 256) * 1024
  const fingerprint = kind === 'duplicates'
  const encode = fingerprint
    ? [
        '-an',
        '-sn',
        '-dn',
        '-frames:v',
        '1',
        '-vf',
        'scale=9:8:flags=area',
        '-threads',
        '1',
        '-pix_fmt',
        'rgb24',
        '-f',
        'rawvideo',
        'pipe:1',
      ]
    : motion
      ? [
          '-map',
          '0:a:0?',
          '-sn',
          '-dn',
          '-t',
          '6',
          '-map_metadata',
          '-1',
          '-map_chapters',
          '-1',
          '-vf',
          "fps=20,scale='min(720,iw)':'min(720,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1",
          '-threads',
          '1',
          '-c:v',
          ...(apple
            ? ['h264_videotoolbox', '-allow_sw', '1', '-b:v', '2400k']
            : win
              ? ['h264_mf', '-b:v', '2400k']
              : ['libx264', '-preset', 'ultrafast', '-crf', '24']),
          '-pix_fmt',
          'yuv420p',
          '-c:a',
          'aac',
          '-b:a',
          '96k',
          '-ac',
          '2',
          '-movflags',
          'frag_keyframe+empty_moov+default_base_moof',
          '-f',
          'mp4',
          'pipe:1',
        ]
      : [
          '-an',
          '-sn',
          '-dn',
          '-frames:v',
          '1',
          '-map_metadata',
          '-1',
          '-vf',
          `scale='min(${edge},iw)':'min(${edge},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2:out_range=full,setsar=1`,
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
        ]
  // Use the HEIF primary item. FFmpeg's first stream can be a single grid tile.
  const command =
    apple && heif
      ? ['OnePicTool', 'photo', String(kind === 'display' ? 1920 : edge)]
      : win && heif
        ? [join(process.env.ONEPIC_BIN, 'OnePic.exe'), 'photo', String(kind === 'display' ? 1920 : edge)]
        : heif
          ? [
              'vipsthumbnail',
              '--vips-concurrency=1',
              '--vips-cache-max=0',
              '-s',
              kind === 'display' ? '1920>' : edge + '>',
              '--output',
              '.jpg[strip,Q=84]',
              '/proc/self/fd/3',
            ]
          : [
              'ffmpeg',
              ...codecFlags,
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
              primary ? 'pipe' : 'fd',
              '-f',
              formats[type],
              ...(video && !motion && !text && !semantic && kind !== 'sample'
                ? ['-skip_frame', 'nokey']
                : []),
              ...(kind === 'scene' ? ['-skip_frame', 'noref'] : []),
              ...(atMs ? ['-ss', String(atMs / 1000)] : []),
              // Slow read-ahead for long clips while the decoder produces its first frame.
              ...(video && !motion && !text && !semantic && size > 8 * 1024 * 1024
                ? ['-readrate', '12', '-readrate_initial_burst', '0.1']
                : []),
              ...(type === 'image/jpeg' && size >= (enhanced ? 2 * 1024 * 1024 : 131072) ? ['-lowres', '1'] : []),
              ...(primary ? ['-i', 'pipe:0'] : ['-fd', win ? '0' : '3', '-i', 'fd:']),
              '-map',
              video ? '0:V:0' : '0:v:0',
              ...encode,
            ]
  const child = spawn(
    apple || win ? command[0] : '/bin/sh',
    apple || win
      ? command.slice(1)
      : [
          '-c',
          'ulimit -s 1024 && ulimit -d "$1" && shift && exec nice -n 15 "$@"',
          'onepic-preview',
          workerDataLimitKb(video ? 'video' : enhanced ? 'enhanced' : kind === 'scene' ? 'scene' : 'default'),
          ...command,
        ],
    {
      windowsHide: true,
      stdio: primary ? ['pipe', 'pipe', 'pipe'] : win ? [handle.fd, 'pipe', 'pipe'] : ['ignore', 'pipe', 'pipe', handle.fd],
      env: win ? process.env : { PATH: process.env.PATH, MALLOC_ARENA_MAX: '1', OMP_NUM_THREADS: '1' },
    },
  )
  trackWorker(
    child,
    fingerprint
      ? 'duplicates'
      : kind === 'scene'
        ? 'scenes'
        : faces
          ? 'faces'
          : kind === 'videoVision'
            ? 'video'
            : semantic
              ? 'vision'
              : text || kind === 'sample'
                ? 'ocr'
                : 'previews',
  )
  let killed = false
  const stop = () => {
    killed = true
    child.kill('SIGKILL')
  }
  signal.addEventListener('abort', stop, { once: true })
  const timer = setTimeout(stop, motion ? 15000 : heif ? 12000 : video ? 12000 : 8000)
  try {
    let bytes = 0
    let info = ''
    const chunks = []
    child.stdout.on('data', (chunk) => {
      bytes += chunk.length
      if (bytes > maxBytes) stop()
      else chunks.push(chunk)
    })
    // Keep only bounded diagnostic text long enough to read the duration.
    child.stderr.on('data', (chunk) => {
      if (info.length < 16384) info += chunk.toString().slice(0, 16384 - info.length)
    })
    const ok = await new Promise((resolve) => {
      child.once('error', () => resolve(false))
      child.once('close', (code) => resolve(code === 0))
      if (primary) {
        child.stdin.on('error', stop)
        child.stdin.end(primary)
      }
    })
    // Some older Android cameras append trailing zero-padding after JPEG EOI,
    // causing jpeg_pipe to exit non-zero after already encoding the complete frame.
    const paddedJpegOk =
      !ok &&
      !killed &&
      type === 'image/jpeg' &&
      !video &&
      !motion &&
      !fingerprint &&
      bytes > 4 &&
      info.includes('No JPEG data found in image')
    if (signal.aborted || bytes > maxBytes || killed) return null
    if (!ok && !paddedJpegOk) {
      // Never trust partial raw pixels from a failed decoder. Retry once using
      // only a structurally complete primary image on the verified descriptor.
      if (primary || !fingerprint || type !== 'image/jpeg' || size > 16 * 1024 * 1024 ||
          !info.includes('No JPEG data found in image')) return null
      clearTimeout(timer)
      signal.removeEventListener('abort', stop)
      const data = Buffer.alloc(size)
      for (let at = 0; at < size;) {
        if (signal.aborted) return null
        const { bytesRead } = await handle.read(data, at, size - at, at)
        if (!bytesRead) return null
        at += bytesRead
      }
      const end = primaryJpegEnd(data)
      if (!end || end === size) return null
      return decodeFrame(file, signal, kind, atMs, data.subarray(0, end))
    }
    const output = Buffer.concat(chunks)
    if (motion)
      return output.toString('ascii', 4, 8) === 'ftyp' && output.includes('mdat') ? { mp4: output } : null
    if (fingerprint && !heif) return output.length === 216 ? { pixels: output } : null
    if (video && atMs > 0 && output.length === 0) return { eof: true }
    const jpeg = output
    if (jpeg[0] !== 255 || jpeg[1] !== 216 || jpeg.at(-2) !== 255 || jpeg.at(-1) !== 217) return null
    const match = video && info.match(/^  Duration: (\d{2,5}):(\d\d):(\d\d\.\d+)/m)
    const seconds = match ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) : null
    return { jpeg, seconds }
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', stop)
  }
}
