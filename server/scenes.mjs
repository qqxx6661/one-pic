// Scene boundaries are a small independent video index. No model, source path,
// extracted movie or permanent frame cache is needed.
import { spawn } from 'node:child_process'
import { codecFlags, workerDataLimitKb } from './preview-worker.mjs'
import { mediaIndex } from './media-index.mjs'
import { trackWorker } from './resources.mjs'

const plugin = 'onepic.scenes'
export const sceneModel = 'scdet-320-2fps-t10-v1'
const windowMs = 8000
const formats = new Map([
  ['video/mp4', 'mov'],
  ['video/quicktime', 'mov'],
  ['video/webm', 'matroska'],
])

// A one-second overlap gives scdet the two preceding samples at each seam.
// Seek on the pinned descriptor. Restrict both the demuxer and protocols.
export async function detectScenes(file, signal, startMs) {
  signal.throwIfAborted()
  const format = formats.get(file.type)
  if (!format || file.paired || !file.size) throw Error('Unsupported media')
  const from = Math.max(0, startMs - 1000)
  // Non-reference frames can be skipped for this low-rate pass, keeping 4K decoding bounded.
  const args = [
    ...codecFlags,
    '-nostdin',
    '-hide_banner',
    '-nostats',
    '-xerror',
    '-abort_on',
    'empty_output',
    '-max_alloc',
    '67108864',
    '-filter_threads',
    '1',
    '-threads',
    '1',
    '-max_pixels',
    '64000000',
    '-probesize',
    '1048576',
    '-analyzeduration',
    '1000000',
    '-protocol_whitelist',
    'fd',
    '-f',
    format,
    '-ss',
    String(from / 1000),
    '-t',
    String((windowMs + startMs - from) / 1000),
    '-skip_frame',
    'noref',
    '-fd',
    process.platform === 'win32' ? '0' : '3',
    '-i',
    'fd:',
    '-map',
    '0:V:0',
    '-an',
    '-sn',
    '-dn',
    '-vf',
    'fps=2:start_time=0:round=up:eof_action=pass,scale=320:180:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=area,format=yuv420p,scdet=threshold=10,metadata=mode=print:key=lavfi.scd.time:file=-',
    '-threads',
    '1',
    '-f',
    'null',
    '-',
  ]
  const child = spawn(
    process.platform !== 'linux' ? 'ffmpeg' : '/bin/sh',
    process.platform !== 'linux'
      ? args
      : [
          '-c',
          'ulimit -s 1024 && ulimit -d "$1" && shift && exec nice -n 15 ffmpeg "$@"',
          'onepic-scenes',
          workerDataLimitKb('scene'),
          ...args,
        ],
    {
      windowsHide: true,
      stdio:
        process.platform === 'win32'
          ? [file.handle.fd, 'pipe', 'pipe']
          : ['ignore', 'pipe', 'pipe', file.handle.fd],
      env:
        process.platform === 'win32'
          ? process.env
          : { PATH: process.env.PATH, MALLOC_ARENA_MAX: '1', OMP_NUM_THREADS: '1', LC_ALL: 'C' },
    },
  )
  trackWorker(child, 'scenes')
  const stop = () => child.kill('SIGKILL')
  let output = '',
    info = '',
    expired = false
  const timeout = setTimeout(() => {
    expired = true
    stop()
  }, 60000)
  signal.addEventListener('abort', stop, { once: true })
  try {
    child.stdout.on('data', (chunk) => {
      if (output.length < 8192) output += chunk.toString()
      else stop()
    })
    child.stderr.on('data', (chunk) => {
      if (info.length < 16384) info += chunk.toString().slice(0, 16384 - info.length)
    })
    const code = await new Promise((resolve, reject) => {
      child.once('error', reject)
      child.once('close', resolve)
    })
    signal.throwIfAborted()
    if (expired) throw Object.assign(Error('Timeout'), { code: 'ETIMEDOUT' })
    if (code !== 0 || output.length >= 8192) throw Error('Unsupported media')
    const match = info.match(/^  Duration: (\d{2,5}):(\d\d):(\d\d\.\d+)/m)
    const durationMs =
      match && Math.round((Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3])) * 1000)
    if (!Number.isSafeInteger(durationMs) || durationMs < 1 || durationMs > 86400000)
      throw Error('Invalid duration')
    const cuts = [...output.matchAll(/^lavfi\.scd\.time=(\d+(?:\.\d+)?)$/gm)]
      .map((m) => from + Math.round(Number(m[1]) * 1000))
      .filter((t) => t >= startMs && t < startMs + windowMs && t < durationMs && t > 0)
    if (!startMs) cuts.unshift(0)
    return { durationMs, cuts }
  } finally {
    clearTimeout(timeout)
    signal.removeEventListener('abort', stop)
  }
}

export function createScenes(db, open, registry, mounts, workload) {
  db.exec(`CREATE TABLE IF NOT EXISTS scene_jobs(
    id TEXT PRIMARY KEY, version TEXT NOT NULL, model TEXT NOT NULL, durationMs INTEGER, coveredMs INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS scene_cuts(
      id TEXT NOT NULL REFERENCES scene_jobs(id) ON DELETE CASCADE, atMs INTEGER NOT NULL,
      PRIMARY KEY(id,atMs)) WITHOUT ROWID;
    CREATE TRIGGER IF NOT EXISTS drop_scene_task AFTER DELETE ON scene_jobs BEGIN
      DELETE FROM tasks WHERE plugin='onepic.scenes' AND id=OLD.id;
    END;
    INSERT OR IGNORE INTO plugin_usage VALUES('scenes',0);
    CREATE TRIGGER IF NOT EXISTS scene_added AFTER INSERT ON scene_cuts BEGIN
      UPDATE plugin_usage SET bytes=bytes+8 WHERE plugin='scenes';
    END;
    CREATE TRIGGER IF NOT EXISTS scene_removed AFTER DELETE ON scene_cuts BEGIN
      UPDATE plugin_usage SET bytes=bytes-8 WHERE plugin='scenes';
    END;`)
  const queue = registry.register({ id: plugin, apiVersion: 1, provides: 'video.scenes.v1' })
  const job = db.prepare('SELECT version,durationMs FROM scene_jobs WHERE id=? AND model=?')
  const active = db.prepare(
    "SELECT j.coveredMs,j.durationMs FROM scene_jobs j JOIN tasks t ON t.id=j.id WHERE t.plugin='onepic.scenes' AND t.state='running' LIMIT 1",
  )
  const save = db.prepare('UPDATE scene_jobs SET durationMs=?,coveredMs=? WHERE id=? AND version=?')
  const add = db.prepare('INSERT OR IGNORE INTO scene_cuts VALUES(?,?)')
  const frame = db.prepare(
    'SELECT 1 FROM scene_cuts JOIN scene_jobs USING(id) WHERE id=? AND version=? AND model=? AND atMs=?',
  )
  const index = mediaIndex(db, mounts, queue, {
    plugin,
    table: 'scene_jobs',
    model: sceneModel,
    isVideo: true,
    extra: () => ({ current: active.get() }),
  })
  queue.connect('cpu', async (lease) => {
    const { id, signal } = lease
    const row = job.get(id, sceneModel)
    if (!row) throw Error('Unknown model')
    let done = lease.done
    while (lease.valid() && (!row.durationMs || done * windowMs < row.durationMs)) {
      await workload.run(
        'scenes',
        signal,
        async () => {
          if (lease.yieldIfNeeded()) return
          const file = await open(id, row.version)
          if (!file) throw Error('Media changed')
          let result
          try {
            result = await detectScenes(file, signal, done * windowMs)
          } finally {
            await file.handle.close()
          }
          if (!lease.valid()) return
          const current = await open(id, row.version)
          if (!current) throw Error('Media changed')
          await current.handle.close()
          if (!lease.valid()) return
          const { durationMs, cuts } = result
          if (row.durationMs && row.durationMs !== durationMs) throw Error('Invalid duration')
          row.durationMs = durationMs
          if (
            !lease.checkpoint(done, () => {
              if (!save.run(durationMs, Math.min(durationMs, (done + 1) * windowMs), id, row.version).changes)
                throw Error('Media changed')
              for (const at of cuts) add.run(id, at)
            })
          )
            throw Error('Expired')
          done++
        },
        () => lease.heartbeat(done),
        lease.rank,
      )
    }
  })
  return {
    ...index,
    hasFrame: (id, version, ms) => index.enabled() && !!frame.get(id, version, sceneModel, ms),
  }
}
