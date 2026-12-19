import { useEffect, useState } from 'react'
import { Activity, Cpu, HardDrive, ScanText, Images } from 'lucide-react'
import type { Ocr } from './Ocr'
import { PreviewSettings } from './Previews'

type Size = { used: number; total: number }
type Meter = { cpu: number | null; memory: Size | null; cores?: number }
type Worker = {
  startedAt: number | null
  busyMs: number
  cpuMs: number | null
  running: boolean
  rss: number | null
}
type Report = {
  host: Meter
  processRss: number
  container: Meter & { cpuCores: number | null; isolated: boolean }
  disk: (Size & { available: number }) | null
  libraryBytes: number | null
  previews?: { bytes: number; paused: boolean; count: number }
  startedAt: number
  uptime: number
  workers: { previews: Worker; ocr: Worker }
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
function Work({ meter, name, note }: { meter: Worker; name: string; note: string }) {
  return (
    <section className="workMeter">
      <div>
        <h3>
          {name === '画面文字' ? <ScanText size={18} /> : <Images size={18} />}
          {name}
        </h3>
        <small>
          {meter.running ? '运行中 · ' : ''}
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
        {meter.cpuMs === null ? '—' : duration(meter.cpuMs / 1000)}
      </div>
      <div>
        <small>当前内存</small>
        {meter.running ? bytes(meter.rss) : '—'}
      </div>
    </section>
  )
}
export function Resources({ ocr, hasPreviews }: { ocr: Ocr; hasPreviews: boolean }) {
  const [data, set] = useState<Report>()
  const [error, fail] = useState(false)
  useEffect(() => {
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
  }, [ocr.lock])
  if (!data) return <p className="intro">{error ? '无法读取资源占用，正在重试。' : '正在采样…'}</p>
  const { host, container, disk, workers, previews } = data
  const cpu = container.cpuCores
  const counts = ocr.status?.counts
  const pending = (counts?.queued ?? 0) + (counts?.running ?? 0)
  return (
    <section className="resources">
      <p className="uptime">
        <Activity size={16} />
        {error ? '数据更新失败，正在重试' : '运行 ' + duration(data.uptime)} · {date(data.startedAt)} 启动
      </p>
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
              图库与文字索引<strong>{bytes(data.libraryBytes)}</strong>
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
      {previews && (
        <Work
          name="媒体预览"
          meter={workers.previews}
          note={previews.paused ? '缩略图已暂停' : previews.count + ' 张缓存'}
        />
      )}
      <Work
        name="画面文字"
        meter={workers.ocr}
        note={!ocr.status?.engine ? '未启用' : ocr.status.suspended ? '已暂停' : pending + ' 项待完成'}
      />
      <p>
        统计本次启动以来的工作进程。累计 CPU
        为已退出进程消耗的处理器时间，内存仅在运行时采样。无法单独计量时显示「—」。
      </p>
      {hasPreviews && <PreviewSettings />}
    </section>
  )
}
