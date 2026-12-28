import { useEffect, useState } from 'react'
import { CheckCircle2, ChevronRight, Film, Pause, Play, ScanText } from 'lucide-react'
import { Batch } from './Batch'
import type { useFolders } from './Folders'
import { Poster } from './Previews'
import { OcrActions, type Ocr } from './Ocr'
import { time, type Media } from './library'

type Props = {
  store?: ReturnType<typeof useFolders>
  focused: boolean
  items: Media[]
  open: (item: Media) => void
  plugins: () => void
  enabled: boolean
  ocr?: Ocr
  mediaCount?: number
  onFilter?: (filter: TaskFilter) => void
}
const filters = ['全部', '未完成', '已完成'] as const

export type TaskFilter = (typeof filters)[number]

export function Tasks({ store, focused, items, open, plugins, enabled, ocr, mediaCount, onFilter }: Props) {
  const [filter, setFilter] = useState<(typeof filters)[number]>('全部')
  const [demo, setDemo] = useState(0)
  const [playing, setPlaying] = useState(false)
  const jobs = new Map(ocr?.status?.jobs.map((job) => [job.id, job]))
  const mixed = ocr?.status?.photos
  const ready = enabled && (!ocr || !!ocr.status?.engine)
  const total = mediaCount ?? items.length
  const finished = ocr ? (ocr.status?.counts?.complete ?? 0) : Math.floor(demo)
  const progress = ocr ? finished : demo
  // Only subscribe to the task rows near the viewport. Offscreen jobs are
  // counted by SQLite, even after many pages have been appended.
  useEffect(() => {
    if (!ocr || focused) return
    const rows = document.querySelectorAll<HTMLElement>('[data-task]')
    const near = new Set<string>()
    let timer: number
    const observer = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const id = (e.target as HTMLElement).dataset.task!
          if (e.isIntersecting) near.add(id)
          else near.delete(id)
        }
        clearTimeout(timer)
        timer = window.setTimeout(() => ocr.watch([...near].slice(0, 256)), 80)
      },
      { rootMargin: '500px' },
    )
    rows.forEach((row) => observer.observe(row))
    return () => {
      clearTimeout(timer)
      observer.disconnect()
    }
  }, [ocr?.watch, focused, items.length, items[0]?.id, filter])
  const running = playing && demo < total && !ocr && ready
  function instructions() {
    if (ocr?.status?.suspended) return '恢复队列后会继续处理，已完成的内容仍可搜索。'
    if (!ready) return '请在插件中心开启视频分段和画面文字。'
    return ocr
      ? mixed
        ? ocr.status?.enhanced
          ? '增强模式 · 选择「仅照片」可重新识别轻量模式已完成的照片。'
          : '识别完成后，可在超级搜索中查找画面里的文字。'
        : '按文件夹或全库识别视频，完成后可以按原文找到对应画面。'
      : '用示例视频体验暂停和继续，不会处理你的文件。'
  }
  useEffect(() => {
    if (!running) return
    const timer = window.setInterval(() => setDemo((value) => Math.min(total, value + 0.125)), 500)
    return () => clearInterval(timer)
  }, [running, total])
  const visible = items
    .map((item, i) => ({
      item,
      i,
      complete: ocr ? jobs.get(item.id)?.state === 'complete' : i < Math.floor(demo),
    }))
    .filter(({ complete }) => ocr || filter === '全部' || complete === (filter === '已完成'))
  return (
    <section className="tool tasks">
      <div className="taskSummary">
        {ocr ? (
          ocr.status?.suspended ? (
            <p>{instructions()}</p>
          ) : null
        ) : (
          <div className="taskIntro">
            <div className="symbol blue">
              <ScanText size={24} />
            </div>
            <div>
              <h2>识别视频文字</h2>
              <p>{instructions()}</p>
            </div>
            {ready && total > 0 && (
              <button
                className={running ? 'soft' : 'primary'}
                onClick={() => {
                  if (demo >= total) {
                    setDemo(0)
                    setFilter('全部')
                  }
                  setPlaying(!running)
                }}
              >
                {running ? <Pause size={16} /> : <Play size={16} />}
                {running ? '暂停' : demo >= total ? '重新演示' : demo > 0 ? '继续处理' : '开始演示'}
              </button>
            )}
            {!ready && (
              <button className="soft" onClick={plugins}>
                查看插件
              </button>
            )}
          </div>
        )}
        {ready && ocr && store && <Batch ocr={ocr} store={store} />}
        {!ocr && total > 0 && ready && (
          <>
            <progress aria-label="文字识别进度" value={Math.min(total, progress)} max={total} />
            <div className="row">
              <small>
                已完成 {finished} / {total} {mixed ? '项' : '个视频'}
              </small>
              <strong>{Math.floor((100 * Math.min(total, progress)) / total)}%</strong>
            </div>
          </>
        )}
      </div>
      {total === 0 ? (
        <p className="emptyLine">
          {ocr
            ? mixed
              ? '图库里还没有照片或视频。'
              : '图库里还没有视频。'
            : '开启示例图库后，可体验视频处理。'}
        </p>
      ) : ocr ? (
        <details className="manageIndex">
          <summary>按单条文件查看与管理 · {total} 项</summary>
          <div className="filters">
            {filters.map((label) => (
              <button
                key={label}
                onClick={() => {
                  setFilter(label)
                  onFilter?.(label)
                }}
                className={filter === label ? 'active' : ''}
                aria-pressed={filter === label}
              >
                {label}
              </button>
            ))}
          </div>
          {visible.map(({ item }) => (
            <div key={item.id} className="taskRow" data-task={item.id}>
              <button className="taskMedia" onClick={() => open(item)}>
                {item.poster ? (
                  <Poster url={item.poster} />
                ) : (
                  <span className="symbol">
                    <Film size={21} />
                  </span>
                )}
                <span>
                  <strong>{item.title}</strong>
                  <small>
                    {item.location ?? item.date}
                    {item.seconds ? ' · ' + time(item.seconds) : ''}
                  </small>
                </span>
              </button>
              {ocr.status?.engine &&
                (jobs.has(item.id) ? (
                  <OcrActions ocr={ocr} item={item} job={jobs.get(item.id)} enabled={enabled} />
                ) : (
                  <small>未识别</small>
                ))}
            </div>
          ))}
          {!visible.length && (
            <p className="emptyLine">
              {filter === '已完成' ? '完成的项目会出现在这里。' : '所有项目均已处理。'}
            </p>
          )}
        </details>
      ) : (
        <>
          <div className="filters">
            {filters.map((label) => (
              <button
                key={label}
                onClick={() => {
                  setFilter(label)
                  onFilter?.(label)
                }}
                className={filter === label ? 'active' : ''}
                aria-pressed={filter === label}
              >
                {label}
              </button>
            ))}
          </div>
          {visible.map(({ item, i, complete }) => {
            const current = i === Math.floor(demo)
            return (
              <div key={item.id} className="taskRow">
                <button className="taskMedia" onClick={() => open(item)}>
                  {item.poster ? (
                    <Poster url={item.poster} />
                  ) : (
                    <span className="symbol">
                      <Film size={21} />
                    </span>
                  )}
                  <span>
                    <strong>{item.title}</strong>
                    <small>
                      {item.location ?? item.date}
                      {item.seconds ? ' · ' + time(item.seconds) : ''}
                    </small>
                  </span>
                </button>
                <button className="taskState" onClick={() => open(item)} aria-label={'查看' + item.title}>
                  {complete ? (
                    <span className="done">
                      <CheckCircle2 size={16} />
                      已完成
                    </span>
                  ) : current && running ? (
                    <span className="working">识别中 · {Math.floor((demo - i) * 100)}%</span>
                  ) : current && demo > 0 ? (
                    '已暂停'
                  ) : running ? (
                    '排队中'
                  ) : (
                    '待处理'
                  )}
                  <ChevronRight size={17} />
                </button>
              </div>
            )
          })}
          {!visible.length && (
            <p className="emptyLine">
              {filter === '已完成' ? '完成的项目会出现在这里。' : '所有项目均已处理。'}
            </p>
          )}
        </>
      )}
    </section>
  )
}
