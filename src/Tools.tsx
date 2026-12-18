import { useState, useEffect } from 'react'
import {
  ScanText,
  Images,
  Sparkles,
  Film,
  Cpu,
  Monitor,
  Server,
  LockKeyhole,
  ChevronRight,
  ShieldCheck,
  Power,
  Plug,
} from 'lucide-react'
import { initialFeatures, type Feature, type Features, type Media } from './library'

const capabilities = [
  {
    key: 'scenes',
    title: '视频分段',
    icon: Film,
    description: '提取视频中的代表画面，在播放器中按时间跳转。',
    color: 'violet',
  },
  {
    key: 'vision',
    title: '画面检索',
    icon: Images,
    description: '通过画面标签查找照片和视频片段。',
    color: 'blue',
  },
  {
    key: 'ocr',
    title: '画面文字',
    icon: ScanText,
    description: '按画面里的字幕原文搜索，显示命中时间。',
    color: 'green',
  },
  {
    key: 'summary',
    title: '视频总结',
    icon: Sparkles,
    description: '在视频详情中展示全片概述和章节信息。',
    color: 'orange',
  },
] as const

export function Switch({ on, set, label }: { on: boolean; set: () => void; label: string }) {
  return (
    <button
      aria-label={label}
      role="switch"
      aria-checked={on}
      onClick={set}
      className={'switch ' + (on ? 'on' : '')}
    >
      <span />
    </button>
  )
}
export function Plugins({ flags, toggle }: { flags: Features; toggle: (key: Feature) => void }) {
  return (
    <section className="tool">
      <div className="heading">
        <h1>插件中心</h1>
        <span className="subtle">
          已启用 {Object.values(flags).filter(Boolean).length} / {Object.keys(initialFeatures).length}
        </span>
      </div>
      <p className="intro">开关会控制示例索引的搜索与展示，不会下载模型或分析你的文件。</p>
      <h2>媒体分析</h2>
      <div className="pluginGrid">
        {capabilities.map(({ key, title, icon: Icon, description, color }) => (
          <article key={key}>
            <div className="row">
              <div className={'symbol ' + color}>
                <Icon size={23} />
              </div>
              <Switch label={title} on={flags[key]} set={() => toggle(key)} />
            </div>
            <h3>{title}</h3>
            <p>{description}</p>
            <small>
              {!flags[key]
                ? '已停用'
                : !flags.scenes && key !== 'scenes'
                  ? '视频功能等待分段开启'
                  : '示例索引已启用'}
            </small>
          </article>
        ))}
      </div>
      <h2>媒体来源</h2>
      <div className="panel lineRow">
        <div className="symbol">
          <Plug />
        </div>
        <div>
          <h3>Immich</h3>
          <p>规划中的只读来源插件。核心图库可独立使用。</p>
        </div>
        <small>未接入</small>
      </div>
    </section>
  )
}

type Job = { id: string; done: number }
export function Compute({ personal, open }: { personal: Media[]; open: (m: Media) => void }) {
  const [jobs, setJobs] = useState<Job[]>([])
  const [online, setOnline] = useState(false)
  const [running, setRunning] = useState(false)
  const total = jobs.length * 4,
    done = jobs.reduce((n, j) => n + j.done, 0)
  const timers = useState(() => ({ timer: 0 }))[0]
  useEffect(() => () => clearInterval(timers.timer), [timers])
  function stop() {
    clearInterval(timers.timer)
    setRunning(false)
  }
  function begin(list: Job[]) {
    stop()
    setOnline(true)
    setRunning(true)
    timers.timer = window.setInterval(() => {
      const current = list.find((j) => j.done < 4)
      if (!current) {
        stop()
        return
      }
      list = list.map((j) => (j.id === current.id ? { ...j, done: j.done + 1 } : j))
      setJobs(list)
      if (list.every((j) => j.done === 4)) stop()
    }, 1100)
  }
  const video = personal.filter((m) => m.video)
  return (
    <section className="tool">
      <div className="heading">
        <h1>算力中心</h1>
      </div>
      <p className="intro">本机负责浏览与播放。当前没有连接外部推理服务。</p>
      <div className="panel">
        <div className="lineRow">
          <div className="symbol green">
            <Monitor />
          </div>
          <div>
            <h3>本机图库</h3>
            <p>
              {personal.length} 个个人文件 · {video.length} 个视频
            </p>
          </div>
          <small className="available">
            <i />
            可用
          </small>
        </div>
        <div className="lineRow">
          <div className="symbol">
            <Cpu />
          </div>
          <div>
            <h3>家庭 GPU</h3>
            <p>设备配对与推理尚未接入</p>
          </div>
          <small>未连接</small>
        </div>
        <div className="lineRow">
          <div className="symbol">
            <LockKeyhole />
          </div>
          <div>
            <h3>外部算力</h3>
            <p>未配置 Colab 或其他云服务</p>
          </div>
          <small>关闭</small>
        </div>
      </div>
      <h2>
        未分析的视频 <span className="subtle">{video.length}</span>
      </h2>
      <div className="panel">
        {video.length ? (
          video.map((m) => (
            <button key={m.id} className="lineRow full" onClick={() => open(m)}>
              <Film size={20} />
              <strong>{m.title}</strong>
              <small>未建索引</small>
              <ChevronRight size={16} />
            </button>
          ))
        ) : (
          <p className="emptyLine">暂时没有个人视频。示例短片已有预设索引。</p>
        )}
      </div>
      <h2>断点续跑演示</h2>
      <div className="panel sim">
        <div className="row">
          <strong>
            <Server size={18} /> RTX 4060 · 模拟设备
          </strong>
          <small>{online ? '模拟在线' : '模拟离线'}</small>
        </div>
        <p>用 12 个虚拟片段试试断开再恢复。演示只在本页计时，不读取媒体或进行 GPU 推理。</p>
        <progress max={12} value={done} />
        <div className="row">
          <span>{done} / 12 已完成</span>
          {running ? (
            <button
              className="soft"
              onClick={() => {
                stop()
                setOnline(false)
              }}
            >
              <Power size={16} />
              模拟断开
            </button>
          ) : (
            <button
              className="primary"
              onClick={() => {
                const list = total && done < total ? jobs : [1, 2, 3].map((n) => ({ id: '' + n, done: 0 }))
                setJobs(list)
                begin(list)
              }}
            >
              {done === 12 ? '再试一次' : done ? '恢复运行' : '开始演示'}
            </button>
          )}
        </div>
      </div>
    </section>
  )
}

export function StorageNote({ disk }: { disk: boolean }) {
  return (
    <div className="note">
      <ShieldCheck size={19} />
      <span>
        {disk
          ? '当前浏览服务端只读目录，原文件保持不变。'
          : '导入的媒体保存在此浏览器，不会上传。清除网站数据会移除这些副本，请保留原件。'}
      </span>
    </div>
  )
}
