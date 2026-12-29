import type { Ocr } from './Ocr'
import type { Inference, VisionControl } from './Inference'

type TextStatus = NonNullable<Ocr['status']>
type IndexStatus = NonNullable<VisionControl['status']>
type Tone = 'warn' | 'busy' | 'good' | 'quiet'
const plugins = [
  'onepic.ocr',
  'onepic.vision',
  'onepic.video',
  'onepic.duplicates',
  'onepic.scenes',
  'onepic.faces',
] as const
export type Plugin = (typeof plugins)[number]
export type Pace = { hourly: number; seconds: number; samples: number }
export function remaining(seconds: number) {
  if (seconds < 60) return '不到 1 分钟'
  if (seconds < 3600) return Math.ceil(seconds / 60) + ' 分钟'
  if (seconds < 86400) return (seconds / 3600).toFixed(1) + ' 小时'
  return (seconds / 86400).toFixed(1) + ' 天'
}
export type QueuePolicy = { automatic: boolean; order: Plugin[] }

export function queueSummary(info: TextStatus | IndexStatus, hold?: TextStatus['hold'], eligible = 0) {
  const { complete = 0, running = 0, queued = 0, failed = 0, paused = 0 } = info.counts ?? {}
  // The catalog and workers refresh independently. Never subtract a newer
  // job count from an older, smaller library size.
  const active = queued + running
  const tracked = complete + failed + paused + active
  const total = Math.max(eligible, tracked)
  const unqueued = total - tracked
  const pending = total - complete - failed
  const missing = 'configured' in info && !info.configured
  const waiting = info.waiting || ('online' in info && !info.online)
  const badge = (status: string, tone: Tone) => ({ status, tone, total, complete, pending, failed, unqueued })
  if (missing) return badge('待配置', 'quiet')
  if (info.suspended) return badge('已暂停', 'quiet')
  if (waiting) return badge('未连接', 'quiet')
  if (active && hold) return badge('暂缓中', 'quiet')
  if (running) return badge('处理中', 'busy')
  if (queued) return badge('排队中', 'busy')
  if (failed) return badge('有失败', 'warn')
  if (unqueued) return badge('待处理', 'quiet')
  if (paused) return badge('已暂停', 'quiet')
  return total ? badge('已完成', 'good') : badge('无任务', 'quiet')
}

export function queueRows(ocr: Ocr, ai: Inference, photos: number, videos: number) {
  const policy = ocr.status?.policy
  return (policy?.order ?? plugins).flatMap((plugin) => {
    const index =
      plugin === 'onepic.scenes'
        ? ai.scenes
        : plugin === 'onepic.duplicates'
          ? ai.duplicates
          : plugin === 'onepic.faces'
            ? ai.faces
            : plugin === 'onepic.video'
              ? ai.clips
              : plugin === 'onepic.vision'
                ? ai
                : undefined
    if (plugin !== 'onepic.ocr' && !index) return []
    const info = index ? index.status : ocr.status
    if (!info || !(index ? index.status?.installed : ocr.status?.engine)) return []
    const key = index?.scene
      ? 'scenes'
      : index?.duplicate
        ? 'duplicates'
        : index?.face
          ? 'faces'
          : index
            ? index.video
              ? 'video'
              : 'photo'
            : 'text'
    const eligible = index ? (index.video ? videos : photos) : videos + (ocr.status?.photos ? photos : 0)
    return [
      {
        plugin,
        key,
        index,
        pace: info.pace,
        title: index?.title ?? '画面文字',
        ...queueSummary(info, ocr.status?.hold, eligible),
      },
    ] as const
  })
}
export type QueueRow = ReturnType<typeof queueRows>[number]
