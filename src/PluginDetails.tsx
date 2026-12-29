import { useEffect, useState, type ReactNode } from 'react'
import { ScanFace, ScanText, Images, Copy, ChevronDown, ChevronRight, type LucideIcon } from 'lucide-react'
import { operation } from './operations'
import type { Media } from './library'
import { OcrActions, type Ocr } from './Ocr'
import { Poster } from './Previews'
import { FaceAvatar } from './People'
import './insights.css'

const states = {
  pending: '未入队',
  queued: '排队中',
  running: '处理中',
  paused: '已暂停',
  failed: '处理失败',
  complete: '已完成',
}
type State = keyof typeof states
type Results<T> = { state: State; entries: T[]; next: number | null }
export type Insights = {
  text?: Results<{
    atMs: number
    lastMs: number
    stepMs: number
    text: string
    confidence: number
    preview?: string
  }>
  scenes?: Results<{ atMs: number; endMs: number | null; preview?: string }> & {
    durationMs?: number | null
    coveredMs?: number
  }
  timeline?: { previous: number | null; next: number | null }
  vision?: Results<{ atMs: number; labels: string[] }>
  related?: Results<{ item: Media; exact: boolean }>
  faces?: Results<{
    faceId: number
    personId: number | null
    name: string
    hidden: boolean
    box: [number, number, number, number]
    score: number
    poster: string
  }>
}

function Block({
  icon: Icon,
  title,
  state,
  children,
}: {
  icon: LucideIcon
  title: string
  state: State
  children: ReactNode
}) {
  return (
    <details className="pluginResult" open>
      <summary>
        <Icon size={17} />
        <strong>{title}</strong>
        <small className={state}>{states[state]}</small>
        <ChevronDown size={15} />
      </summary>
      {children}
    </details>
  )
}

type Props = {
  item: Media
  ocr: Ocr
  duration: number
  pos: number
  jump: (at: number) => void
  related: (m: Media) => void
  compare?: (exact: boolean) => void
  openPerson?: (personId: number) => void
  enabled: boolean
}
type Cursor = 'textAfter' | 'frameAfter' | 'offset'
export function PluginDetails({ item, ocr, pos, duration, jump, related, compare, openPerson, enabled }: Props) {
  const [lane, setLane] = useState<Lane>('all')
  const [cursor, setCursor] = useState(() => Math.floor(pos * 1000))
  const [pages, setPages] = useState<Record<Cursor, number[]>>({ textAfter: [], frameAfter: [], offset: [] })
  const [data, setData] = useState<Insights>()
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const { status } = ocr
  const job = status?.jobs.find((j) => j.id === item.id)
  const request = JSON.stringify({
    id: item.id,
    version: item.version,
    ...(item.video && { timelineAt: Math.min(86400000, cursor), lane, hideText: !enabled }),
    textAfter: pages.textAfter.at(-1),
    frameAfter: pages.frameAfter.at(-1),
    offset: pages.offset.at(-1),
  })
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let timer: number
    async function load() {
      try {
        const res = await operation('media/insights', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: request,
          signal,
        })
        if (res.status === 404) throw Error('missing')
        if (!res.ok) throw Error()
        const result: Insights = await res.json()
        if (signal.aborted) return
        setData(result)
        setError('')
        if (
          [result.text, result.related, result.vision, result.scenes, result.faces].some(
            (r) => r?.state === 'running' || r?.state === 'queued',
          )
        )
          timer = window.setTimeout(load, 5000)
      } catch (e) {
        if (signal.aborted) return
        setData(undefined)
        setError(
          e instanceof Error && e.message === 'missing'
            ? '文件已变更或不可见，请返回图库刷新。'
            : '暂时无法读取插件结果。',
        )
      }
    }
    void load()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [request, retry, job?.state, status?.engine, status?.suspended])
  if (error)
    return (
      <p role="alert">
        {error}
        <button className="textBtn" onClick={() => setRetry((n) => n + 1)}>
          重试
        </button>
      </p>
    )
  if (!data) return <p role="status">正在读取插件结果…</p>
  const { text, vision, related: matches, faces } = data
  function pager(name: Cursor, next: number | null) {
    const history = pages[name]
    if (!history.length && next === null) return null
    return (
      <div className="resultPager">
        <button
          disabled={!history.length}
          onClick={() => setPages({ ...pages, [name]: history.slice(0, -1) })}
        >
          上一页
        </button>
        第 {history.length + 1} 页
        <button
          disabled={next === null}
          onClick={() => next !== null && setPages({ ...pages, [name]: history.concat(next) })}
        >
          下一页
        </button>
      </div>
    )
  }
  const actions = text && enabled && (
    <>
      {ocr.problem && <p>{ocr.problem}</p>}
      {status?.engine && !status.reader && (
        <details className="resultActions">
          <summary>识别操作</summary>
          <OcrActions ocr={ocr} item={item} job={job} enabled={enabled} />
        </details>
      )}
    </>
  )
  if (item.video)
    return (
      <div className="pluginResults">
        <VideoTimeline
          data={data}
          pos={pos}
          duration={duration}
          jump={jump}
          lane={lane}
          filter={(next) => {
            setLane(next)
            setCursor(0)
          }}
          page={setCursor}
        />
        {actions}
      </div>
    )
  return (
    <div className="pluginResults">
      {text && enabled && (
        <Block icon={ScanText} title="画面文字" state={text.state}>
          {text.state === 'complete' && !text.entries.length && <p>未识别到文字</p>}
          {text.entries.map((hit) => (
            <div key={hit.atMs} className="readText">
              {hit.text}
              {hit.confidence < 0.85 && <small>置信度较低，建议核对原图</small>}
            </div>
          ))}
          {pager('textAfter', text.next)}
          {actions}
        </Block>
      )}
      {vision && (
        <Block icon={Images} title="照片画面检索" state={vision.state}>
          {!!vision.entries.length && <p>候选标签</p>}
          {vision.entries.map((frame) => {
            const tags = frame.labels.length ? (
              <span className="resultTags">
                {frame.labels.map((tag) => (
                  <span key={tag}>{tag}</span>
                ))}
              </span>
            ) : (
              <span className="noLabel">暂无可靠匹配</span>
            )
            return <div key={frame.atMs}>{tags}</div>
          })}
          {pager('frameAfter', vision.next)}
        </Block>
      )}
      {faces && (
        <Block icon={ScanFace} title="人脸识别" state={faces.state}>
          {faces.state === 'complete' && !faces.entries.length && <p>未检测到人脸</p>}
          {!!faces.entries.length && (
            <div className="faceChips">
              {faces.entries.map((f) => (
                <button
                  key={f.faceId}
                  className="faceChip"
                  disabled={!f.personId || !openPerson}
                  onClick={() => f.personId && openPerson?.(f.personId)}
                >
                  <FaceAvatar poster={f.poster} box={f.box} size={32} alt={f.name || '未命名人物'} />
                  <span>{f.name || (f.personId ? `未命名 #${f.personId}` : '未分组')}</span>
                </button>
              ))}
            </div>
          )}
        </Block>
      )}
      {matches && (
        <Block icon={Copy} title="重复与相似照片" state={matches.state}>
          {matches.state === 'complete' && !matches.entries.length && <p>在已处理的照片中未找到相似项</p>}
          {matches.entries.map(({ item: m, exact }) => (
            <button className="resultTime" key={m.id} onClick={() => related(m)}>
              {m.poster && (m.origin === 'sample' || (m.poster !== m.url && m.poster !== m.display)) ? (
                <Poster url={m.poster} />
              ) : (
                <Images size={21} />
              )}
              <span>
                {m.title}
                <small>
                  {exact ? '完全重复' : '画面相似'} · {m.date}
                </small>
              </span>
              <ChevronRight size={16} />
            </button>
          ))}
          {pager('offset', matches.next)}
          {compare && matches.entries.length > 0 && (
            <button className="textBtn openCompare" onClick={() => compare(matches.entries[0].exact)}>
              前往本组查重
              <ChevronRight size={15} />
            </button>
          )}
        </Block>
      )}
    </div>
  )
}

const lanes = { all: '全部', scenes: '镜头', text: '文字', vision: '画面' }
type Lane = keyof typeof lanes
type Moment = {
  atMs: number
  cut?: NonNullable<Insights['scenes']>['entries'][number]
  hit?: NonNullable<Insights['text']>['entries'][number]
  labels?: string[]
}
function stamp(ms: number, precise = false) {
  const seconds = Math.floor(ms / 1000)
  const parts = [Math.floor(seconds / 60) % 60, seconds % 60]
  if (seconds >= 3600) parts.unshift(Math.floor(seconds / 3600))
  return (
    parts.map((n) => String(n).padStart(2, '0')).join(':') +
    (precise && ms % 1000
      ? '.' +
        String(ms % 1000)
          .padStart(3, '0')
          .replace(/0+$/, '')
      : '')
  )
}

function VideoTimeline({
  data,
  pos,
  duration,
  jump,
  lane,
  filter,
  page,
}: {
  data: Insights
  pos: number
  duration: number
  jump: (at: number) => void
  lane: Lane
  filter: (next: Lane) => void
  page: (at: number) => void
}) {
  const { text, vision, scenes, timeline } = data
  const sources = (['scenes', 'text', 'vision'] as const).filter((key) => data[key])
  if (!sources.length) return <p>启用视频分段、画面文字或视频画面检索后，可在这里查看时间轴。</p>
  const points = new Map<number, Moment>()
  function point(atMs: number) {
    if (!points.has(atMs)) points.set(atMs, { atMs })
    return points.get(atMs)!
  }
  for (const row of scenes?.entries ?? []) point(row.atMs).cut = row
  for (const row of text?.entries ?? []) point(row.atMs).hit = row
  for (const row of vision?.entries ?? []) point(row.atMs).labels = row.labels
  const rows = [...points.values()].sort((a, b) => a.atMs - b.atMs)
  const now = Math.floor(pos * 1000)
  const length = Math.round(duration * 1000) || scenes?.durationMs || 0
  const { previous = null, next = null } = timeline ?? {}
  const paged = previous !== null || next !== null
  const notes = sources.flatMap((key) => {
    const part = data[key]!
    if ((lane !== 'all' && lane !== key) || part.state === 'complete') return []
    const progress = key === 'scenes' && scenes?.coveredMs ? ' ' + stamp(scenes.coveredMs) : ''
    return [lanes[key] + ' · ' + states[part.state] + progress]
  })
  return (
    <section className="movieTimeline" aria-label="视频时间轴">
      <div className="movieHead">
        <strong>视频时间轴</strong>
        <span>
          <time>{stamp(now)}</time>
          {length > 0 && ' / ' + stamp(length)}
        </span>
      </div>
      {length > 0 && (
        <div className="movieTrack">
          <div>
            <span style={{ width: Math.min(100, (100 * now) / length) + '%' }} />
            {rows.map(({ atMs, cut }) => (
              <i
                key={atMs}
                className={cut ? 'cut' : ''}
                style={{ left: Math.min(100, (100 * atMs) / length) + '%' }}
              />
            ))}
          </div>
          <input
            type="range"
            aria-label="跳转视频时间"
            aria-valuetext={stamp(now)}
            min={0}
            max={length}
            step={100}
            value={Math.min(now, length)}
            onChange={(e) => {
              const at = Number(e.currentTarget.value)
              jump(at / 1000)
              if (paged && (at < (rows[0]?.atMs ?? 0) || at >= (next ?? Infinity))) page(at)
            }}
          />
        </div>
      )}
      {sources.length > 1 && (
        <div className="movieLanes" role="group" aria-label="筛选时间轴">
          {(['all', ...sources] as const).map((key) => (
            <button key={key} aria-pressed={key === lane} onClick={() => filter(key)}>
              {lanes[key]}
            </button>
          ))}
        </div>
      )}
      {notes.length > 0 && <p role="status">{notes.join('　')}</p>}
      {paged && (
        <div className="resultPager">
          <button disabled={previous === null} onClick={() => previous !== null && page(previous)}>
            上一页
          </button>
          <button onClick={() => page(now)}>定位当前</button>
          <button disabled={next === null} onClick={() => next !== null && page(next)}>
            下一页
          </button>
        </div>
      )}
      {!rows.length && !notes.length && <p>{lane === 'text' ? '未识别到文字' : '暂无时间点'}</p>}
      <div className="moviePoints">
        {rows.map(({ atMs, cut, hit, labels }, i) => {
          const preview = hit?.preview ?? cut?.preview
          return (
            <button
              className="resultTime"
              key={atMs}
              aria-current={now >= atMs && now < (rows[i + 1]?.atMs ?? next ?? Infinity)}
              onClick={() => jump(atMs / 1000)}
            >
              {preview && (
                <img
                  key={preview}
                  src={preview}
                  alt=""
                  loading="lazy"
                  onError={(e) => {
                    e.currentTarget.hidden = true
                  }}
                />
              )}
              <span>
                <span className="pointLabel">
                  <time>
                    {stamp(atMs, true)}
                    {cut?.endMs != null && ' – ' + stamp(cut.endMs, true)}
                  </time>
                  {cut ? '镜头' : hit ? '文字' : '画面'}
                </span>
                {hit && (
                  <span className="pointText">
                    {hit.text}
                    {hit.lastMs > atMs && <small>文字持续至 {stamp(hit.lastMs, true)}</small>}
                    {hit.confidence < 0.85 && <small>建议核对原画面</small>}
                  </span>
                )}
                {labels &&
                  (labels.length ? (
                    <span className="resultTags" aria-label="候选标签">
                      {labels.map((tag) => (
                        <span key={tag}>{tag}</span>
                      ))}
                    </span>
                  ) : (
                    <small>暂无可靠匹配</small>
                  ))}
              </span>
            </button>
          )
        })}
      </div>
    </section>
  )
}
