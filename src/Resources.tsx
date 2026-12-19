import { useEffect, useState } from 'react'
import { Activity, Cpu, HardDrive, ScanText, Images } from 'lucide-react'
import type { Ocr } from './Ocr'
import { PreviewSettings } from './Previews'

type Size = { used: number; total: number }
type Meter = { cpu: number | null; memory: Size | null; cores?: number }
type Worker = {
  startedAt: number | null
  rate: number | null
  peakRss: number | null
  tempBytes: number | null
  tempFiles: number
  loaded: boolean
  modelCalls?: number
  modelFailures?: number
  partial?: boolean
  busyMs: number
  cpuMs: number | null
  running: boolean
  rss: number | null
}
const reasons = {
  waiting: '正在采样，暂时逐项处理',
  fallback: '资源信息不完整，暂时逐项处理',
  eco: '保持单任务，减少对其他服务的影响',
  memory: '可用内存不足，暂缓文字识别和后台预览',
  busy: '整机繁忙，已降低处理速度',
  limited: '资源余量较少，已降低处理速度',
  normal: '按可用额度逐项处理',
  fast: '资源充足，正在加快处理',
}
type Mode = 'auto' | 'eco'
type Workload = {
  diskLow: boolean
  mode: Mode
  state: keyof typeof reasons
  slots: number
  active: number
  peak: number
  scanMs: number
  previewMs: number
  ocrMs: number
}
type Report = {
  schedule: { minutes: number; last: number | null; next: number | null; state: string; reserve: number }
  workload: Workload
  host: Meter
  processRss: number
  container: Meter & { cpuCores: number | null; isolated: boolean }
  disk: (Size & { available: number }) | null
  libraryBytes: number | null
  previews?: { bytes: number; paused: boolean; count: number }
  startedAt: number
  uptime: number
  aiOnline: boolean
  vision?: {
    installed: boolean
    suspended: boolean
    counts: { complete?: number; queued?: number; running?: number }
  }
  pluginBytes: { ocr: number; vision: number }
  workers: { previews: Worker; ocr: Worker; vision?: Worker }
}
function bytes(n: number | null) {
  if (n === null) return '不可用'
  const i = Math.min(4, Math.max(0, Math.floor(Math.log2(n || 1) / 10)))
  return (n / 1024 ** i).toFixed(1) + ' ' + ['B', 'KiB', 'MiB', 'GiB', 'TiB'][i]
}
const percent = (v: number | null) => (v === null ? '不可用' : (v * 100).toFixed(1) + '%')
const date = (ms: number) => new Date(ms).toLocaleString('zh-CN', { hour12: false })
const duration = (seconds: number) =>
  seconds < 60
    ? seconds.toFixed(1) + ' 秒'
    : seconds < 3600
      ? Math.floor(seconds / 60) + ' 分钟'
      : (seconds / 3600).toFixed(1) + ' 小时'
function Gauge({ title, value, detail }: { title: string; value: number | null; detail?: string }) {
  return (
    <div className="gauge">
      <div className="row">
        <span>{title}</span>
        <strong>{percent(value)}</strong>
      </div>
      {value !== null && <progress aria-label={title} value={Math.min(1, value)} max={1} />}
      {detail && <small>{detail}</small>}
    </div>
  )
}
function SizeGauge({ size, title = '内存' }: { size: Size | null; title?: string }) {
  return (
    <Gauge
      title={title}
      value={size && size.total > 0 ? size.used / size.total : null}
      detail={size ? bytes(size.used) + ' / ' + bytes(size.total) : undefined}
    />
  )
}
function Work({
  meter,
  name,
  note,
  storage,
}: {
  meter: Worker
  name: string
  note: string
  storage: number
}) {
  return (
    <section className="workMeter">
      <div>
        <h3>
          {name === '画面文字' ? <ScanText size={18} /> : <Images size={18} />}
          {name}
        </h3>
        <small>
          {meter.running ? '运行中 · ' : meter.loaded ? '模型待机 · ' : ''}
          {note}
        </small>
      </div>
      <div>
        <small>最近启动</small>
        {meter.startedAt ? date(meter.startedAt) : '尚未启动'}
      </div>
      <div>
        <small>累计运行</small>
        {duration(meter.busyMs / 1000)}
      </div>
      <div>
        <small>累计 CPU</small>
        {meter.cpuMs === null ? '—' : (meter.partial ? '≥ ' : '') + duration(meter.cpuMs / 1000)}
      </div>
      <div>
        <small>当前内存</small>
        {meter.rss !== null ? bytes(meter.rss) : meter.running ? '采样中' : '—'}
      </div>
      <div>
        <small>近期 CPU</small>
        {meter.rate === null ? '—' : percent(meter.rate)}
      </div>
      <div>
        <small>单进程峰值</small>
        {meter.peakRss ? bytes(meter.peakRss) : '—'}
      </div>
      <div>
        <small>临时文件</small>
        {meter.tempBytes === null ? '不可用' : meter.tempFiles + ' 个 · ' + bytes(meter.tempBytes)}
      </div>
      <div>
        <small>{name === '媒体预览' ? '缩略图缓存' : '索引内容'}</small>
        {bytes(storage)}
      </div>
      <div>
        <small>推理调用 / 失败</small>
        {meter.modelCalls === undefined ? '—' : meter.modelCalls + ' / ' + meter.modelFailures}
      </div>
    </section>
  )
}
export function Resources({ ocr, hasPreviews }: { ocr: Ocr; hasPreviews: boolean }) {
  const [data, set] = useState<Report>()
  const [error, fail] = useState(false)
  const [pending, busy] = useState(false)
  const [saveError, warn] = useState(false)
  async function save(body: { mode: Mode } | { minutes: number }) {
    if (pending) return
    busy(true)
    warn(false)
    try {
      const response = await fetch('/api/v1/resources', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (response.status === 401) return ocr.lock()
      if (!response.ok) throw Error()
      set(await response.json())
    } catch {
      warn(true)
    } finally {
      busy(false)
    }
  }
  useEffect(() => {
    if (pending) return
    let timer: number
    const controller = new AbortController()
    const signal = controller.signal
    async function refresh() {
      try {
        if (document.hidden) return
        const res = await fetch('/api/v1/resources', { signal })
        if (res.status === 401) return ocr.lock()
        if (!res.ok) throw Error()
        const value = await res.json()
        if (!signal.aborted) {
          set(value)
          fail(false)
        }
      } catch {
        if (!signal.aborted) fail(true)
      } finally {
        if (!signal.aborted) timer = window.setTimeout(refresh, 3000)
      }
    }
    void refresh()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [ocr.lock, pending])
  if (!data) return <p className="intro">{error ? '无法读取资源占用，正在重试。' : '正在采样…'}</p>
  const { host, container, disk, workers, previews, workload } = data
  const cpu = container.cpuCores
  const counts = ocr.status?.counts
  const unfinished = (counts?.queued ?? 0) + (counts?.running ?? 0)
  return (
    <section className="resources">
      <p className="uptime">
        <Activity size={16} />
        {error ? '数据更新失败，正在重试' : '运行 ' + duration(data.uptime)} · {date(data.startedAt)} 启动
      </p>
      <section className="policy maintenance" aria-label="定时扫描">
        <div className="policyHead">
          <h3>定时扫描</h3>
          <select
            aria-label="定时扫描间隔"
            disabled={pending}
            value={data.schedule.minutes}
            onChange={(e) => void save({ minutes: Number(e.target.value) })}
          >
            <option value={0}>仅手动扫描</option>
            <option value={15}>每 15 分钟</option>
            <option value={60}>每小时</option>
            <option value={360}>每 6 小时</option>
            <option value={1440}>每天</option>
          </select>
        </div>
        <p>只检查已选文件夹，复用未变化的文件信息。可在任务队列为文字和画面分别开启自动加入。</p>
        {data.schedule.state === 'failed' && <p role="alert">上次后台扫描未完成，请检查挂载和文件夹权限。</p>}
        <small>
          {data.schedule.state === 'scanning'
            ? '正在扫描'
            : data.schedule.next
              ? '下次检查 ' + date(data.schedule.next)
              : '定时扫描已关闭'}
          {data.schedule.last ? ' · 上次完成 ' + date(data.schedule.last) : ''}
        </small>
        <p role={workload.diskLow ? 'alert' : undefined}>
          {workload.diskLow
            ? '存储空间不足或暂时不可读，已暂缓后台扫描、索引和缓存写入。'
            : '可用空间低于 ' + bytes(data.schedule.reserve) + ' 时暂停后台工作，空间恢复后继续。'}
        </p>
      </section>
      <section className="policy" aria-label="资源策略">
        <div className="policyHead">
          <h3>处理速度</h3>
          <div className="speeds">
            {(['auto', 'eco'] as const).map((mode) => (
              <button
                key={mode}
                aria-pressed={workload.mode === mode}
                disabled={pending}
                onClick={() => save({ mode })}
              >
                {mode === 'auto' ? '自动调节' : '低占用'}
              </button>
            ))}
          </div>
        </div>
        <p>
          {reasons[workload.state]}。{workload.active > workload.slots ? '等待已启动的任务结束。' : ''}
        </p>
        <div className="policyStats">
          <span>
            当前并行上限 <b>{workload.slots}</b>
          </span>
          <span>
            正在处理 <b>{workload.active}</b>
          </span>
          <span>
            本次最高并行 <b>{workload.peak}</b>
          </span>
        </div>
        <details>
          <summary>调节依据与间隔</summary>
          <p>
            根据整机负载、可用内存和容器配额，调整扫描、预览和离线文字识别的速度。此设置对整座图库生效，保留
            Docker 上限。
          </p>
          <p>
            扫描每批间隔 {workload.scanMs} 毫秒 · 浏览小图间隔 {workload.previewMs} 毫秒 · 文字识别间隔{' '}
            {workload.ocrMs} 毫秒
          </p>
          {container.isolated &&
          ((container.cores && container.cores < 2) ||
            (container.memory && container.memory.total < 512 * 1024 ** 2)) ? (
            <p>当前容器限额只适合单任务。若整机有余量，可在 Container Station 调高上限并重建容器。</p>
          ) : null}
        </details>
        {saveError && <p role="alert">设置未保存，请重试。</p>}
      </section>
      <div className="meters">
        <section>
          <h3>
            <Cpu size={18} />
            {container.isolated ? 'One Pic 容器' : 'One Pic 进程'}
          </h3>
          <Gauge
            title={container.cores ? 'CPU 配额使用率' : 'CPU 占整机'}
            value={container.cores ? container.cpu : cpu !== null && host.cores ? cpu / host.cores : null}
            detail={
              cpu !== null
                ? cpu.toFixed(2) +
                  ' 核' +
                  (container.cores ? ' / ' + container.cores + ' 核' : '') +
                  (host.cores && container.cores ? ' · 占整机 ' + percent(cpu / host.cores) : '')
                : undefined
            }
          />
          {container.memory ? (
            <SizeGauge size={container.memory} />
          ) : (
            <Gauge
              title="内存占整机"
              value={host.memory ? data.processRss / host.memory.total : null}
              detail={'进程常驻内存合计 ' + bytes(data.processRss)}
            />
          )}
        </section>
        <section>
          <h3>
            <Activity size={18} />
            宿主机
          </h3>
          <Gauge
            title="CPU 使用率"
            value={host.cpu}
            detail={host.cores ? host.cores + ' 个逻辑核心' : undefined}
          />
          <SizeGauge size={host.memory} />
        </section>
        <section>
          <h3>
            <HardDrive size={18} />
            数据卷
          </h3>
          <SizeGauge title="磁盘使用率" size={disk} />
          <div className="diskSizes">
            <div className="row">
              可用空间<strong>{disk ? bytes(disk.available) : '不可用'}</strong>
            </div>
            <div className="row">
              图库数据库（含索引）<strong>{bytes(data.libraryBytes)}</strong>
            </div>
            {previews && (
              <div className="row">
                缩略图<strong>{bytes(previews.bytes)}</strong>
              </div>
            )}
          </div>
        </section>
      </div>
      <p>
        每 3 秒更新。{!container.isolated && '无法独立读取容器配额，显示应用和工作进程的用量估算。'}
        宿主机数据以容器可见的系统统计为准。磁盘统计 One Pic 数据目录所在的卷，包含同卷其他文件。
      </p>
      <h2>插件与后台服务</h2>
      {data.vision && (
        <p>本地推理容器{data.aiOnline ? '在线，空闲约 45 秒释放模型。' : '离线，当前仅显示图库进程数据。'}</p>
      )}
      {previews && (
        <Work
          name="媒体预览"
          meter={workers.previews}
          storage={previews.bytes}
          note={previews.paused ? '缩略图已暂停' : previews.count + ' 张缓存'}
        />
      )}
      <Work
        name="画面文字"
        meter={workers.ocr}
        storage={data.pluginBytes.ocr}
        note={!ocr.status?.engine ? '未启用' : ocr.status.suspended ? '已暂停' : unfinished + ' 项待完成'}
      />
      {workers.vision && data.vision && (
        <Work
          name="画面检索"
          meter={workers.vision}
          storage={data.pluginBytes.vision}
          note={
            !data.vision.installed
              ? '未启用'
              : data.vision.suspended
                ? '已暂停'
                : (data.vision.counts.complete ?? 0) + ' 张已索引'
          }
        />
      )}
      <p>
        近期 CPU 按两次采样之间的用量估算，100%
        表示一个逻辑核。峰值取采到的单个工作进程最高内存。不同插件并行时无法分摊的 CPU
        时间略过，用「≥」标明下限。各容器重启后分别重新计时。
      </p>
      <p>
        临时文件只统计插件专用目录。预览和轻量识别通过内存传递画面。索引内容包含文字和命中小图，或照片向量，已计入图库数据库。推理调用仅统计本地推理容器。
      </p>
      {hasPreviews && <PreviewSettings />}
    </section>
  )
}
