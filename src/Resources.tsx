import { desktop, showcase } from './library'
import { operation } from './operations'
import { useEffect, useState } from 'react'
import {
  Activity,
  Cpu,
  MemoryStick,
  HardDrive,
  ScanFace,
  ScanText,
  Film,
  Clapperboard,
  Copy,
  type LucideIcon,
  Images,
  Folder,
  Database,
  ChartLine,
  ScrollText,
  RefreshCw,
  Trash2,
  Download,
} from 'lucide-react'
import type { Ocr } from './Ocr'
import { Disclosure } from './Disclosure'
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
  full: desktop ? '全速处理，仍会在内存不足时减速' : '全速处理，仍受容器配额和内存余量限制',
  fallback: '资源信息不完整，暂时逐项处理',
  eco: '保持单任务，减少对其他服务的影响',
  memory: '可用内存不足，暂缓后台识别和索引',
  busy: '整机繁忙，已降低处理速度',
  limited: '资源余量较少，已降低处理速度',
  normal: '按可用额度逐项处理',
  fast: '资源充足，正在加快处理',
}
type Mode = 'auto' | 'eco' | 'full'
type Sample = {
  time: number
  cpu: number | null
  memory: number | null
  hostCpu: number | null
  hostMemory: number | null
  disk: number | null
}
type Source = {
  id: string
  name: string
  mode: 'ro' | 'rw' | null
  selected: string[]
  containerPath?: string
}
type Workload = {
  diskLow: boolean
  mode: Mode
  state: keyof typeof reasons
  slots: number
  active: number
  waiting: number
  peak: number
  scanMs: number
  previewMs: number
  ocrMs: number
}
export type Report = {
  schedule: { reserve: number }
  workload: Workload
  host: Meter
  processRss: number
  container: Meter & { cpuCores: number | null; isolated: boolean }
  disk: (Size & { available: number }) | null
  libraryBytes: number | null
  databaseBytes: number | null
  journalBytes: number | null
  locations: Source[]
  dataPath?: string
  modelBytes?: number
  history: Sample[]
  previews?: { installed: boolean; bytes: number; paused: boolean; count: number }
  startedAt: number
  uptime: number
  aiOnline: boolean
  vision?: {
    installed: boolean
    suspended: boolean
    counts: { complete?: number; queued?: number; running?: number }
  }
  videoVision?: Report['vision']
  faces?: Report['vision']
  duplicates?: Report['vision']
  scenes?: Report['vision']
  splitVideo?: boolean
  pluginBytes: {
    ocr: number
    vision: number
    video?: number
    faces?: number
    duplicates?: number
    scenes?: number
  }
  workers: {
    previews: Worker
    ocr: Worker
    vision?: Worker
    video?: Worker
    faces?: Worker
    duplicates?: Worker
    scenes?: Worker
  }
}
function bytes(n: number | null) {
  if (n === null) return '不可用'
  const i = Math.min(4, Math.max(0, Math.floor(Math.log2(n || 1) / 10)))
  return (n / 1024 ** i).toFixed(1) + ' ' + ['B', 'KiB', 'MiB', 'GiB', 'TiB'][i]
}
const percent = (v: number | null) =>
  v === null ? '不可用' : v > 0 && v < 0.001 ? '< 0.1%' : (v * 100).toFixed(1) + '%'
const date = (ms: number) => new Date(ms).toLocaleString('zh-CN', { hour12: false })
const duration = (seconds: number) =>
  seconds < 60
    ? seconds.toFixed(1) + ' 秒'
    : seconds < 3600
      ? Math.floor(seconds / 60) + ' 分钟'
      : (seconds / 3600).toFixed(1) + ' 小时'
const ratio = (n: number | null, total?: number) => (n !== null && total && total > 0 ? n / total : null)
const appBytes = (data: Report) =>
  data.libraryBytes === null ? null : data.libraryBytes + (data.previews?.bytes ?? 0) + (data.modelBytes ?? 0)

function Gauge({ title, value }: { title: string; value: number | null }) {
  return (
    <div className="gauge">
      <div className="row">
        <span>{title}</span>
        <strong>{percent(value)}</strong>
      </div>
      {value !== null && <progress aria-label={title} value={Math.min(1, value)} max={1} />}
    </div>
  )
}

function Meters({ data }: { data: Report }) {
  const { container, host, disk } = data
  const cpu = container.cpuCores
  const memory = container.memory?.used ?? data.processRss
  const storage = appBytes(data)
  const main = desktop ? '图库服务' : container.isolated ? '主容器' : '进程估算'
  return (
    <div className="meters">
      <section>
        <h3>
          <Cpu size={18} />
          CPU<small>{main}</small>
        </h3>
        <strong className="reading">{cpu === null ? '待采样' : cpu.toFixed(2) + ' 核'}</strong>
        <Gauge
          title={container.cores ? '占配额 · ' + container.cores + ' 核' : '占整机 CPU'}
          value={container.cores ? container.cpu : ratio(cpu, host.cores)}
        />
        <Gauge title="整机 CPU" value={host.cpu} />
        <small>{host.cores ? host.cores + ' 个逻辑核心' : '核心数不可用'}</small>
      </section>
      <section>
        <h3>
          <MemoryStick size={18} />
          内存<small>{container.memory ? main : '进程估算'}</small>
        </h3>
        <strong className="reading">{bytes(memory)}</strong>
        <Gauge
          title={container.memory ? '占配额 · ' + bytes(container.memory.total) : '占整机内存'}
          value={ratio(memory, container.memory?.total ?? host.memory?.total)}
        />
        <Gauge title="整机内存" value={host.memory ? ratio(host.memory.used, host.memory.total) : null} />
        <small>
          {host.memory
            ? '可用 ' + bytes(host.memory.total - host.memory.used) + ' / ' + bytes(host.memory.total)
            : '整机内存不可用'}
        </small>
      </section>
      <section>
        <h3>
          <HardDrive size={18} />
          存储<small>应用数据</small>
        </h3>
        <strong className="reading">{bytes(storage)}</strong>
        <Gauge title="One Pic 占比" value={ratio(storage, disk?.total)} />
        <Gauge title="数据卷已用" value={disk ? ratio(disk.used, disk.total) : null} />
        <small>{disk ? '可用 ' + bytes(disk.available) + ' / ' + bytes(disk.total) : '数据卷不可用'}</small>
      </section>
    </div>
  )
}

const emptyWorker: Worker = {
  startedAt: null,
  rate: null,
  peakRss: null,
  tempBytes: 0,
  tempFiles: 0,
  loaded: false,
  busyMs: 0,
  cpuMs: null,
  running: false,
  rss: null,
}
function Work({
  meter,
  icon,
  source,
  installed,
  paused,
  name,
  note,
  storage,
  cache = false,
}: {
  meter: Worker
  icon: LucideIcon
  source: string
  installed: boolean
  paused?: boolean
  name: string
  note: string
  storage: number
  cache?: boolean
}) {
  const memory = meter.rss !== null ? bytes(meter.rss) : meter.running ? '采样中' : '—'
  return (
    <Disclosure
      title={name}
      icon={icon}
      color={name === '画面文字' ? 'green' : 'blue'}
      status={
        !installed
          ? '未启用'
          : paused
            ? '已暂停'
            : meter.running
              ? '运行中'
              : meter.loaded
                ? '模型待机'
                : '空闲'
      }
      tone={installed && paused ? 'warn' : meter.running ? 'busy' : 'quiet'}
      summary={
        <span className="pluginUsage">
          <span>
            CPU <b>{meter.rate === null ? '—' : percent(meter.rate)}</b>
          </span>
          <span>
            内存 <b>{memory}</b>
          </span>
          <span>
            {cache ? '缓存' : '索引'} <b>{bytes(storage)}</b>
          </span>
        </span>
      }
    >
      <p>
        {source} · {note}
        {paused && meter.running
          ? ' · 正在完成已启动的任务'
          : paused && meter.loaded
            ? ' · 模型仍驻留内存'
            : ''}
      </p>
      <div className="workMeter">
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
          <small>采样内存峰值</small>
          {meter.peakRss ? bytes(meter.peakRss) : '—'}
        </div>
        <div>
          <small>临时文件</small>
          {meter.tempBytes === null ? '不可用' : meter.tempFiles + ' 个 · ' + bytes(meter.tempBytes)}
        </div>
        {meter.modelCalls !== undefined && (
          <div>
            <small>推理调用 / 失败</small>
            {meter.modelCalls + ' / ' + (meter.modelFailures ?? '—')}
          </div>
        )}
      </div>
    </Disclosure>
  )
}

export function ScanSchedule({ ocr }: { ocr: Ocr }) {
  const [pending, busy] = useState(false)
  const [error, warn] = useState(false)
  const sync = ocr.status?.sync
  async function save(minutes: number) {
    busy(true)
    warn(false)
    try {
      const response = await operation('resources', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ minutes }),
      })
      if (response.status === 401) return ocr.lock()
      if (!response.ok) throw Error()
      ocr.refresh()
    } catch {
      warn(true)
    } finally {
      busy(false)
    }
  }
  return (
    <section className="policy maintenance" aria-label="定时扫描">
      <div className="policyHead">
        <h3>定时扫描</h3>
        <select
          aria-label="定时扫描间隔"
          disabled={!sync || pending}
          value={sync?.minutes ?? ''}
          onChange={(e) => void save(Number(e.target.value))}
        >
          {!sync && <option value="">正在读取…</option>}
          <option value={0}>仅手动扫描</option>
          <option value={15}>每 15 分钟</option>
          <option value={60}>每小时</option>
          <option value={360}>每 6 小时</option>
          <option value={1440}>每天</option>
        </select>
      </div>
      <p>只检查已选文件夹。新内容是否排队，取决于「插件中心」的全局自动入队开关。</p>
      {sync?.failed && <p role="alert">上次扫描未完成，请检查挂载和文件夹权限。</p>}
      {error && <p role="alert">扫描间隔未保存，请重试。</p>}
    </section>
  )
}

export function Resources({ ocr, folders }: { ocr: Ocr; folders: () => void }) {
  const [data, set] = useState<Report>()
  const [error, fail] = useState(false)
  const [pending, busy] = useState(false)
  const [saveError, warn] = useState(false)
  async function save(body: { mode: Mode }) {
    if (pending) return
    busy(true)
    warn(false)
    try {
      const response = await operation('resources', {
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
        const res = await operation('resources', { signal })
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
  const { container, workers, previews, workload } = data
  const counts = ocr.status?.counts
  const unfinished = (counts?.queued ?? 0) + (counts?.running ?? 0)
  return (
    <section className="resources">
      <p className="uptime">
        <Activity size={16} />
        {error ? '数据更新失败，正在重试' : '运行 ' + duration(data.uptime)} · {date(data.startedAt)} 启动
      </p>
      <section className="policy" aria-label="资源策略">
        <div className="policyHead">
          <h3>全局处理模式</h3>
          <div className="speeds">
            {(['eco', 'auto', 'full'] as const).map((mode) => (
              <button
                key={mode}
                aria-pressed={workload.mode === mode}
                disabled={pending}
                onClick={() => save({ mode })}
              >
                {{ eco: '低占用', auto: '自动调节', full: '全速' }[mode]}
              </button>
            ))}
          </div>
        </div>
        <div className="livePolicy">
          <span>
            并行任务 <b>{workload.active}</b> / {workload.slots} · 等待调度 {workload.waiting}
          </span>
          <span>
            {workload.diskLow ? '空间不足，后台写入已暂缓' : reasons[workload.state]}
            {workload.active > workload.slots ? '，等待已启动的任务结束' : ''}
          </span>
        </div>
        <details>
          <summary>调节依据与间隔</summary>
          <p>
            模式对整个图库生效，统一调度扫描、缩略图、文字识别和画面索引。全速可能影响其他应用。本次最高并行{' '}
            {workload.peak}。
          </p>
          <p>数据卷可用空间低于 {bytes(data.schedule.reserve)} 时暂缓后台工作，空间恢复后继续。</p>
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
      <Meters data={data} />
      <Trends data={data} points={data.history ?? []} />
      <Storage data={data} folders={folders} />
      <SystemLogs lock={ocr.lock} />
      {previews && (
        <Disclosure
          title="缩略图缓存（核心内置）"
          icon={Images}
          color="blue"
          status={previews.paused ? '已暂停' : '核心内置'}
          tone={previews.paused ? 'warn' : 'quiet'}
          summary={previews.count + ' 张缓存 · ' + bytes(previews.bytes)}
        >
          <p>缩略图是浏览图库的基础设施，内置于主服务，不可卸载，可在下方暂停或清空缓存。</p>
          <PreviewSettings refresh={ocr.refresh} />
        </Disclosure>
      )}
      <h2>插件与核心资源占用</h2>
      <p>CPU 100% 表示一个逻辑核。展开可查看运行时间、峰值内存、临时文件和推理调用。横线表示暂无采样。</p>
      <div className="pluginMeters">
        {data.vision && (
          <p>
            {desktop ? '本机推理引擎' : 'AI 容器（onepic-ai）'}
            {data.aiOnline ? '在线，空闲约 45 秒释放模型。' : '离线，当前仅显示图库进程数据。'}
          </p>
        )}
        {previews && (
          <Work
            name="缩略图（核心内置）"
            icon={Images}
            source={desktop ? '本机 · 照片缩略图与视频封面' : '主容器 · 照片缩略图与视频封面'}
            installed={previews.installed}
            paused={previews.paused}
            cache
            meter={workers.previews}
            storage={previews.bytes}
            note={
              !previews.installed
                ? '缩略图未启用'
                : previews.paused
                  ? '缩略图已暂停'
                  : previews.count + ' 张缓存'
            }
          />
        )}
        <Work
          name="画面文字"
          icon={ScanText}
          installed={!!ocr.status?.engine}
          paused={ocr.status?.suspended}
          source={
            desktop
              ? '本机 · 系统文字识别'
              : ocr.status?.enhanced
                ? '主容器抽帧 · AI 容器增强识别'
                : '主容器 · 文字识别'
          }
          meter={workers.ocr}
          storage={data.pluginBytes.ocr ?? 0}
          note={!ocr.status?.engine ? '未启用' : ocr.status.suspended ? '已暂停' : unfinished + ' 项待完成'}
        />
        {(
          [
            ['照片画面检索', Images, data.vision, workers.vision, data.pluginBytes.vision],
            ['视频画面检索', Film, data.videoVision, workers.video, data.pluginBytes.video],
            ['人脸识别', ScanFace, data.faces, workers.faces, data.pluginBytes.faces],
            ['视频智能分段', Clapperboard, data.scenes, workers.scenes, data.pluginBytes.scenes],
            ['重复与相似照片', Copy, data.duplicates, workers.duplicates, data.pluginBytes.duplicates],
          ] as const
        ).map(
          ([name, icon, index, meter, storage]) =>
            index &&
            (index.installed || !!storage || meter) && (
              <Work
                key={name}
                name={name}
                icon={icon}
                installed={index.installed}
                paused={index.suspended}
                source={
                  name === '视频智能分段'
                    ? (desktop ? '本机' : '主容器') + ' · CPU 镜头检测与预览'
                    : name === '重复与相似照片'
                      ? (desktop ? '本机' : '主容器') + ' · CPU 文件指纹和画面特征'
                      : name === '人脸识别'
                        ? (desktop ? '本机' : 'AI 容器') + ' · CPU 人脸检测与特征提取'
                        : name === '视频画面检索'
                          ? desktop
                            ? '本机 · 抽帧与画面编码'
                            : '主容器抽帧 · AI 容器编码'
                          : desktop
                            ? '本机 · 照片和查询文字编码'
                            : 'AI 容器 · 照片和查询文字编码'
                }
                meter={meter ?? emptyWorker}
                storage={storage ?? 0}
                note={
                  !index.installed
                    ? '未启用'
                    : (index.suspended ? '已暂停 · ' : '') + '已完成 ' + (index.counts.complete ?? 0) + ' 项'
                }
              />
            ),
        )}
      </div>
      {data.aiOnline && !data.splitVideo && (
        <p>旧版推理容器的照片和视频推理用量合并在照片检索行，更新推理容器后可分别查看。</p>
      )}
      <details className="metricHelp">
        <summary>用量统计说明</summary>
        <p>
          {desktop
            ? '统计图库服务和可采样的解码、识别进程，不含界面进程。模型计算与图库服务共享内存，CPU 归属为估算。系统可用内存含非活跃页。'
            : '主服务与推理容器分开统计。无法读取配额时用进程用量估算。整机数据以容器可见的系统统计为准。'}
          数据卷已用空间包含同卷其他文件。
        </p>
        <p>
          近期 CPU 按两次采样之间的用量估算。峰值取采到的单个工作进程最高内存。不同插件并行时无法分摊的 CPU
          时间略过，用「≥」标明下限。重启后重新计时。
        </p>
        <p>
          临时文件只统计插件专用目录。预览和轻量识别通过内存传递画面。索引内容包含文字和命中小图，或照片和视频帧向量。查重统计指纹内容。索引已计入图库数据库，不含表结构和页开销。照片和视频检索共享模型，推理耗时和
          CPU
          按调用归属，驻留内存和临时文件只记在最后使用的插件上。文字查询计入照片检索。累计运行是各工作进程耗时之和。
        </p>
      </details>
    </section>
  )
}

function Storage({ data, folders }: { data: Report; folders: () => void }) {
  const selected = data.locations.reduce((n, root) => n + root.selected.length, 0)
  const used = appBytes(data)
  const paths = data.locations.filter((f) => f.mode)
  return (
    <Disclosure
      icon={Folder}
      title="存储位置"
      status={data.locations.length + (desktop ? ' 个目录' : ' 个映射')}
      summary={
        '选中 ' +
        selected +
        ' 个文件夹 · 1 个应用目录' +
        (data.previews ? ' · 小图 ' + bytes(data.previews.bytes) : '')
      }
    >
      <div className="storageTitle">
        <button className="textBtn" onClick={folders}>
          文件夹管理
        </button>
      </div>
      <section className="storageMap">
        <article>
          <h3>
            <Folder size={18} />
            原片 · {data.locations.length} 个媒体来源
          </h3>
          <p>
            已使用 {paths.length} 个来源，选中 {selected} 个文件夹。挂载不会复制照片和视频。
          </p>
          {data.locations.map((root) => (
            <details key={root.id} className="mapEntry">
              <summary>
                {root.name} {root.containerPath && <code>{root.containerPath}</code>} ·{' '}
                {root.mode ? (root.mode === 'rw' ? '读写' : '只读') : '未启用'} · {root.selected.length} 项
              </summary>
              {root.selected.length ? (
                root.selected.map((path) => <small key={path}>{path || '整个目录'}</small>)
              ) : (
                <small>还没有选择文件夹</small>
              )}
              {root.mode === 'rw' && <small>回收站在原文件同级的隐藏目录，移入后仍占原盘空间。</small>}
            </details>
          ))}
          {!desktop && <p>容器内的路径对应哪个 NAS 目录，可在 Container Station 的卷设置中核对。</p>}
        </article>
        <article>
          <h3>
            <Database size={18} />
            应用数据 · 1 个目录
          </h3>
          <div className="usageTotal">
            <code>{data.dataPath ?? '私有数据目录'}</code>
            <strong>{bytes(used)}</strong>
          </div>
          <div className="diskSizes">
            <div className="row">
              图库与索引 · library.sqlite<strong>{bytes(data.databaseBytes)}</strong>
            </div>
            <div className="row">
              数据库日志与共享文件<strong>{bytes(data.journalBytes)}</strong>
            </div>
            {desktop && (
              <div className="row">
                画面检索模型 · 由照片和视频共用
                <strong>{data.modelBytes ? bytes(data.modelBytes) : '未安装'}</strong>
              </div>
            )}
            {data.previews && (
              <div className="row">
                小图 · previews.sqlite<strong>{bytes(data.previews.bytes)}</strong>
              </div>
            )}
          </div>
          <p>
            合计按数据库文件和缓存页大小计算，已包含文字、命中小图和画面索引。
            {desktop
              ? '合计也包含已安装的画面检索模型。原件和应用本身另计。'
              : '原件、Docker 镜像、容器日志和备份另计。'}
          </p>
          {!desktop && data.vision && (
            <p>
              默认推理配置另用 1 个通信卷 <code>/run/onepic-ai</code>，临时目录 <code>/tmp</code> 使用最多 16
              MiB 内存。模型随镜像安装。
            </p>
          )}
        </article>
      </section>
    </Disclosure>
  )
}

const series = {
  CPU: ['cpu', 'hostCpu'],
  内存: ['memory', 'hostMemory'],
  磁盘: ['disk'],
} as const
const stamp = (t: number) => new Date(t).toLocaleTimeString('zh-CN', { hour12: false })
function Trends({ data, points }: { data: Report; points: Sample[] }) {
  const [metric, setMetric] = useState<keyof typeof series>('CPU')
  const [cursor, setCursor] = useState<number>()
  const end = points.at(-1)?.time ?? Date.now()
  const start = Math.min(end - 30000, points[0]?.time ?? end)
  const x = (v: number) => ((v - start) * 800) / (end - start)
  const y = (v: number) => 144 - Math.max(0, Math.min(1, v)) * 140
  const focused =
    cursor === undefined
      ? points.at(-1)
      : points.reduce<Sample | undefined>(
          (best, p) => (!best || Math.abs(p.time - cursor) < Math.abs(best.time - cursor) ? p : best),
          undefined,
        )
  const colors = ['var(--accent)', 'var(--positive)']
  const fields = series[metric]
  function line(key: (typeof fields)[number]) {
    let prev = 0
    return points
      .map((p) => {
        const value = p[key]
        if (value == null) {
          prev = 0
          return ''
        }
        const cmd = prev && p.time - prev < 10000 ? 'L' : 'M'
        prev = p.time
        return cmd + x(p.time).toFixed(1) + ' ' + y(value).toFixed(1)
      })
      .join(' ')
  }
  return (
    <section className="historyChart">
      <div className="policyHead">
        <h3>
          <ChartLine size={18} />
          资源曲线 · 每 5 秒采样
        </h3>
        <div className="speeds">
          {(Object.keys(series) as Array<keyof typeof series>).map((key) => (
            <button key={key} aria-pressed={key === metric} onClick={() => setMetric(key)}>
              {key}
            </button>
          ))}
        </div>
      </div>
      <div className="legend">
        {fields.map((key, i) => (
          <span key={key}>
            <i style={{ background: colors[i] }} />
            {key === 'disk'
              ? '应用数据所在卷'
              : i
                ? '宿主机'
                : key === 'cpu' && data.container.cores
                  ? '主容器配额'
                  : key === 'memory' && data.container.memory
                    ? '主容器内存'
                    : '主服务占整机'}{' '}
            <strong>{percent(focused?.[key] ?? null)}</strong>
          </span>
        ))}
        {focused && <time>{stamp(focused.time)}</time>}
      </div>
      <div className="plot">
        <div className="ticks">
          <span>100%</span>
          <span>50%</span>
          <span>0%</span>
        </div>
        <svg
          viewBox="0 0 800 148"
          preserveAspectRatio="none"
          role="img"
          aria-label={metric + '使用率历史'}
          onPointerMove={(e) => {
            const bounds = e.currentTarget.getBoundingClientRect()
            setCursor(start + ((end - start) * (e.clientX - bounds.left)) / bounds.width)
          }}
          onPointerLeave={() => setCursor(undefined)}
        >
          {[4, 39, 74, 109, 144].map((y) => (
            <line key={y} x1="0" x2="800" y1={y} y2={y} stroke="var(--line)" strokeDasharray="4 4" />
          ))}
          {fields.map((key, i) => (
            <path
              key={key}
              d={line(key)}
              fill="none"
              stroke={colors[i]}
              strokeWidth="2.5"
              vectorEffect="non-scaling-stroke"
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          ))}
          {focused && cursor !== undefined && (
            <line x1={x(focused.time)} x2={x(focused.time)} y1="0" y2="148" stroke="var(--track)" />
          )}
          {fields.map(
            (key, i) =>
              focused &&
              focused[key] != null && (
                <circle key={key} cx={x(focused.time)} cy={y(focused[key])} r="3.5" fill={colors[i]} />
              ),
          )}
        </svg>
      </div>
      <div className="axis">
        <span>{stamp(start)}</span>
        <span>{stamp((start + end) / 2)}</span>
        <span>{stamp(end)}</span>
      </div>
      <small>
        {points.length < 2 ? '正在收集样本。' : ''}保留最近约 10 分钟。仅存于内存，服务重启后重新采样。
      </small>
    </section>
  )
}

type LogEntry = {
  seq: number
  at: string
  level: 'error' | 'warn' | 'info' | 'debug'
  module: string
  message: string
  meta?: unknown
}
const LOG_LABELS = {
  error: '仅 Error',
  warn: 'Warn 及以上',
  info: 'Info 及以上（默认）',
  debug: 'Debug 全量',
} as const

function SystemLogs({ lock }: { lock: () => void }) {
  const [level, setLevel] = useState<'error' | 'warn' | 'info' | 'debug'>('info')
  const [filter, setFilter] = useState<'' | 'error' | 'warn' | 'info' | 'debug'>('')
  const [entries, setEntries] = useState<LogEntry[]>([])
  const [total, setTotal] = useState(0)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  async function refresh(nextFilter = filter) {
    if (showcase) {
      setEntries([
        {
          seq: 1,
          at: new Date().toISOString(),
          level: 'info',
          module: 'server',
          message: '公开演示模式仅展示日志界面样例，不输出真实主机日志。',
        },
      ])
      setTotal(1)
      return
    }
    setBusy(true)
    setErr('')
    try {
      const qs = new URLSearchParams({ limit: '200' })
      if (nextFilter) qs.set('level', nextFilter)
      const r = await fetch('/api/v1/logs?' + qs.toString(), { cache: 'no-store' })
      if (r.status === 401) return lock()
      if (!r.ok) throw Error()
      const data = await r.json()
      setLevel(data.level)
      setEntries(data.entries ?? [])
      setTotal(data.total ?? 0)
    } catch {
      setErr('暂时无法加载系统日志')
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    void refresh(filter)
  }, [filter])

  async function changeLevel(next: 'error' | 'warn' | 'info' | 'debug') {
    if (showcase) {
      setLevel(next)
      return
    }
    setBusy(true)
    setErr('')
    try {
      const r = await fetch('/api/v1/logs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'level', level: next }),
      })
      if (r.status === 401) return lock()
      if (!r.ok) throw Error()
      setLevel(next)
      await refresh(filter)
    } catch {
      setErr('日志级别保存失败')
      setBusy(false)
    }
  }

  async function clearLogs() {
    if (showcase) {
      setEntries([])
      setTotal(0)
      return
    }
    setBusy(true)
    try {
      const r = await fetch('/api/v1/logs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'clear' }),
      })
      if (r.status === 401) return lock()
      if (r.ok) {
        setEntries([])
        setTotal(0)
      }
    } finally {
      setBusy(false)
    }
  }

  function exportLogs() {
    const lines = entries
      .map(
        (e) =>
          `[${e.at}] [${e.level.toUpperCase()}] [${e.module}] ${e.message}` +
          (e.meta !== undefined ? ' ' + JSON.stringify(e.meta) : ''),
      )
      .join('\n')
    const blob = new Blob([lines], { type: 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `onepic-logs-${level}.txt`
    a.click()
    URL.revokeObjectURL(url)
  }

  return (
    <Disclosure
      icon={ScrollText}
      title="系统日志"
      status={level.toUpperCase()}
      tone={level === 'debug' ? 'warn' : 'quiet'}
      summary={`当前记录级别 ${LOG_LABELS[level]} · 内存保留 ${total} 条（自动脱敏）`}
    >
      <div className="logControls">
        <div className="logLevelGroup">
          <span className="subtle">记录级别（实时生效，无需重启）：</span>
          <div className="speeds">
            {(['error', 'warn', 'info', 'debug'] as const).map((lvl) => (
              <button
                key={lvl}
                type="button"
                aria-pressed={level === lvl}
                disabled={busy}
                onClick={() => void changeLevel(lvl)}
              >
                {lvl.toUpperCase()}
              </button>
            ))}
          </div>
        </div>
        <div className="logToolbar">
          <div className="filters">
            {([['', '全部'], ['error', 'Error'], ['warn', 'Warn'], ['info', 'Info'], ['debug', 'Debug']] as const).map(
              ([val, label]) => (
                <button
                  key={val || 'all'}
                  type="button"
                  className={filter === val ? 'active' : ''}
                  onClick={() => setFilter(val)}
                >
                  {label}
                </button>
              ),
            )}
          </div>
          <div className="logActions">
            <button type="button" className="soft" disabled={busy} onClick={() => void refresh(filter)}>
              <RefreshCw size={14} />
              刷新
            </button>
            <button type="button" className="soft" disabled={busy || !entries.length} onClick={exportLogs}>
              <Download size={14} />
              导出
            </button>
            <button type="button" className="soft" disabled={busy || !total} onClick={() => void clearLogs()}>
              <Trash2 size={14} />
              清空
            </button>
          </div>
        </div>
      </div>
      {err && <p role="alert">{err}</p>}
      <div className="logList" role="log" aria-live="polite">
        {!entries.length ? (
          <p className="subtle">当前筛选条件下暂无日志记录。</p>
        ) : (
          entries.map((e) => (
            <div key={e.seq} className={'logRow log-' + e.level}>
              <time>{e.at.slice(11, 23)}</time>
              <span className={'logBadge logBadge-' + e.level}>{e.level.toUpperCase()}</span>
              <code className="logMod">{e.module}</code>
              <span className="logMsg">
                {e.message}
                {e.meta !== undefined && <code className="logMeta">{JSON.stringify(e.meta)}</code>}
              </span>
            </div>
          ))
        )}
      </div>
    </Disclosure>
  )
}
