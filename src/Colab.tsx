import { useEffect, useRef, useState } from 'react'
import { Cpu, ExternalLink, Play } from 'lucide-react'
import { time, type Media } from './library'
import { parseReport, type Cue, type Evaluation } from './colabReport'
import example from './colab-example.json'

const notebook =
  'https://colab.research.google.com/github/qqxx6661/one-pic/blob/ac85d0c59c2bb396b47c98005c8a0096e889951b/plugins/colab/one_pic.ipynb'
const sections = [
  ['vision', '画面'],
  ['text', '文字'],
  ['summaries', '概述'],
] as const
type Tab = (typeof sections)[number][0]

function Results({ data, items, source }: { data: Evaluation; items: Media[]; source: string }) {
  const [tab, select] = useState<Tab>(data.vision.length ? 'vision' : data.text.length ? 'text' : 'summaries')
  const [word, query] = useState('')
  const [point, seek] = useState<Cue>()
  const video = useRef<HTMLVideoElement>(null)
  const result = useRef<HTMLDivElement>(null)
  useEffect(() => {
    result.current?.scrollIntoView({ block: 'start' })
  }, [data])
  const rows = data[tab].filter((row) => tab !== 'text' || row.text.includes(word))
  const media = (cue: Cue) => items.find((m) => m.id === 's' + cue.clip && m.origin === 'sample' && m.video)
  const active = point && media(point)

  useEffect(() => {
    const el = video.current
    if (!el || !point) return
    el.currentTime = point.atMs / 1000
    el.play().catch(() => {})
    if (window.innerWidth < 800) el.scrollIntoView({ block: 'nearest' })
  }, [point])
  return (
    <div ref={result} className="experimentResult">
      <div className="runMeta">
        {source} · {data.device === 'cpu' ? 'CPU' : data.device} · {data.seconds} 秒
        {data.peak !== null ? ' · 峰值 ' + data.peak + ' MiB' : ''}
      </div>
      {data.incomplete && <p>部分步骤未完成，仅显示已有结果。</p>}
      <div className="filters">
        {sections.map(([key, label]) => (
          <button
            key={key}
            disabled={!data[key].length}
            aria-pressed={tab === key}
            className={tab === key ? 'active' : ''}
            onClick={() => {
              select(key)
              seek(undefined)
            }}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === 'vision' && (
        <p>
          固定问题首选命中 {data.top1}/{data.queries}。每行按相似度排序，额外查询不计分。
        </p>
      )}
      {tab === 'text' && (
        <>
          <p>
            字幕与首次出现时间完全匹配 {data.exact}/{data.total}。按原文查找，点击时间播放。
          </p>
          <input
            className="field"
            aria-label="查找报告中的原文"
            placeholder="查找原文，例如海边"
            value={word}
            onChange={(e) => query(e.target.value)}
          />
        </>
      )}
      {tab === 'summaries' && <p>每段取四个时间点分别描述，再生成概述。点击时间核对画面和单帧描述。</p>}
      {items.filter((m) => m.video).length < 4 && <p>部分示例已隐藏，请先在图库设置中恢复。</p>}
      <div className="evidence">
        <div className="clipReview">
          {active && point ? (
            <>
              <video ref={video} key={active.id} src={active.url} controls playsInline muted />
              <div>
                {active.title} · {time(point.atMs / 1000)}
              </div>
              {point.caption && <p>单帧描述 · {point.caption}</p>}
            </>
          ) : (
            <div className="clipPrompt">
              <Play size={21} />
              点击时间核对画面
            </div>
          )}
        </div>
        <div className="reportRows">
          {rows.map((row, i) => (
            <div className="reportRow" key={i}>
              {tab === 'summaries' && (
                <div className="reportClip">{media(row.points[0])?.title ?? '示例已隐藏'}</div>
              )}
              <strong>{row.text}</strong>
              <div>
                {row.points.map((pt, n) => {
                  const item = media(pt)
                  return (
                    <button
                      className="soft"
                      key={n}
                      disabled={!item}
                      onClick={() => seek({ ...pt })}
                      aria-pressed={point?.clip === pt.clip && point.atMs === pt.atMs}
                    >
                      <Play size={12} />
                      {tab === 'summaries' ? (n === 0 ? pt.clip + '.mp4' : '') : pt.clip + '.mp4'}{' '}
                      {time(pt.atMs / 1000)}
                    </button>
                  )
                })}
              </div>
            </div>
          ))}
          {!rows.length && <p>没有匹配的结果。</p>}
        </div>
      </div>
    </div>
  )
}

export function Colab({ items }: { items?: Media[] }) {
  const panel = useRef<HTMLDetailsElement>(null)
  const [result, show] = useState<Evaluation>()
  const [pasting, paste] = useState(false)
  const [custom, setCustom] = useState(false)
  const [problem, issue] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    function follow() {
      const el = panel.current
      if (el && location.hash === '#colab') {
        el.open = true
        requestAnimationFrame(() => el.scrollIntoView({ block: 'start' }))
      }
    }
    follow()
    addEventListener('hashchange', follow)
    return () => removeEventListener('hashchange', follow)
  }, [])
  function load(raw: string, uploaded: boolean) {
    try {
      show(parseReport(raw))
      setCustom(uploaded)
      paste(false)
      issue(false)
    } catch {
      show(undefined)
      issue(true)
    }
  }
  return (
    <details ref={panel} className="colab">
      <summary>
        <span className="symbol blue">
          <Cpu size={21} />
        </span>
        <strong>GPU 加速</strong>
        <small>Colab 实验</small>
      </summary>
      <div className="experiment">
        <h3>用 Google Colab 测试视频理解</h3>
        <p>用 4 段公开短片测试画面搜索、文字定位和视频概述。实验不会访问你的图库。</p>
        <p>在 Google 托管环境中运行可能消耗计算单元。请只输入公开查询，完成后断开并删除运行时。</p>
        <div className="experimentActions">
          <a className="primary" target="_blank" rel="noopener noreferrer" href={notebook}>
            打开 Colab <ExternalLink size={15} />
          </a>
          {items ? (
            <>
              <button className="soft" onClick={() => load(JSON.stringify(example), false)}>
                查看实测
              </button>
              <button
                className="textBtn"
                onClick={() => {
                  if (!pasting) show(undefined)
                  paste(!pasting)
                  issue(false)
                }}
              >
                {pasting ? '取消' : '粘贴报告'}
              </button>
            </>
          ) : (
            <a
              className="soft"
              target="_blank"
              rel="noopener noreferrer"
              href="https://qqxx6661.github.io/one-pic/#colab"
            >
              在示例站核对结果
            </a>
          )}
        </div>
        {items && pasting && (
          <div className="reportEntry">
            <p>
              在笔记本第 2 格勾选 <code>show_json</code>
              ，重新运行该格。复制最后一行到这里，仅在当前页面读取。请勿粘贴私人信息。
            </p>
            <textarea
              ref={input}
              aria-label="实验报告 JSON"
              maxLength={65536}
              spellCheck={false}
              placeholder="粘贴 One Pic 的四段示例报告"
            />
            <button className="soft" onClick={() => load(input.current?.value.trim() ?? '', true)}>
              读取报告
            </button>
          </div>
        )}
        {problem && <p role="alert">无法读取报告，请核对是否复制了完整的四段示例结果。</p>}
        {items && result && (
          <>
            <Results
              key={custom ? 'pasted' : 'example'}
              data={result}
              items={items}
              source={custom ? '粘贴的报告' : 'GitHub Actions 实测'}
            />
            <button className="textBtn" onClick={() => show(undefined)}>
              关闭报告
            </button>
          </>
        )}
      </div>
    </details>
  )
}
