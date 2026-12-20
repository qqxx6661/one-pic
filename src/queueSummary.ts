import type { Ocr } from './Ocr'
import type { VisionControl } from './Inference'

type TextStatus = NonNullable<Ocr['status']>
type IndexStatus = NonNullable<VisionControl['status']>
type Tone = 'warn' | 'busy' | 'good' | 'quiet'

export function queueSummary(info: TextStatus | IndexStatus, hold?: TextStatus['hold']) {
  const { complete = 0, running = 0, queued = 0, failed = 0, paused = 0 } = info.counts ?? {}
  const remaining = queued + running
  const missing = 'configured' in info && !info.configured
  const waiting = info.waiting || ('online' in info && !info.online)
  const summary = [
    '已完成 ' + complete,
    '剩余 ' + remaining,
    failed ? '失败 ' + failed : '',
    paused ? '单项暂停 ' + paused : '',
    info.automatic ? '自动加入' : '手动添加',
  ]
    .filter(Boolean)
    .join(' · ')

  const badge = (status: string, tone: Tone) => ({ status, tone, summary })
  if (missing) return badge('未配置推理', 'warn')
  if (info.suspended) return badge('手动暂停', 'warn')
  if (waiting) return badge(remaining ? '等待推理服务' : '服务离线', 'warn')
  if (remaining && hold) return badge('等待资源', 'warn')
  if (running) return badge('处理中', 'busy')
  if (queued) return badge('排队中', 'busy')
  if (failed) return badge('有失败项', 'warn')
  if (paused) return badge('有单项暂停', 'warn')
  return info.automatic ? badge('等待新内容', 'good') : badge('空闲', 'quiet')
}
