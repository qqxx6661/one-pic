import { useEffect, useRef, useState } from 'react'
import { HardDrive, Pause, Play, Trash2 } from 'lucide-react'

const api = '/api/v1/previews'
const waiting = new Set<() => Promise<void>>()
let active = 0

// Leave connections free for opening an original or changing settings. Scrolling
// can remove a request from this list before it ever reaches the NAS.
function pump() {
  while (active < 3 && waiting.size) {
    const next = waiting.values().next().value!
    waiting.delete(next)
    active++
    void next().finally(() => {
      active--
      pump()
    })
  }
}

type Props = {
  url: string
  alt?: string
  onError?: () => void
  onDuration?: (seconds: number) => void
}

export function Poster(props: Props) {
  return import.meta.env.MODE !== 'showcase' && props.url.startsWith(api + '/') ? (
    <PrivatePoster key={props.url} {...props} />
  ) : (
    <img loading="lazy" src={props.url} alt={props.alt ?? ''} onError={props.onError} />
  )
}

function PrivatePoster({ url, alt, onDuration }: Props) {
  const ref = useRef<HTMLImageElement>(null)
  const [label, setLabel] = useState('')
  useEffect(() => {
    const image = ref.current!
    let timer: number
    let controller: AbortController | undefined
    let blob: string | undefined
    let visible = false
    async function load() {
      const request = new AbortController()
      controller = request
      setLabel('')
      try {
        const response = await fetch(url, { signal: request.signal })
        if (request.signal.aborted) return
        if (response.status === 204) return setLabel('已暂停')
        if (response.status !== 200) throw Error()
        const data = await response.blob()
        if (request.signal.aborted) return
        const seconds = Number(response.headers.get('X-OnePic-Duration'))
        if (seconds > 0) onDuration?.(seconds)
        blob = URL.createObjectURL(data)
        image.src = blob
      } catch {
        if (!request.signal.aborted) setLabel('暂无预览')
      } finally {
        if (controller === request) controller = undefined
      }
    }
    function schedule() {
      if (!visible || document.hidden || blob || controller) return
      clearTimeout(timer)
      timer = window.setTimeout(() => {
        waiting.add(load)
        pump()
      }, 100)
    }
    function stop() {
      clearTimeout(timer)
      waiting.delete(load)
      controller?.abort()
      controller = undefined
      if (blob) {
        image.removeAttribute('src')
        URL.revokeObjectURL(blob)
        blob = undefined
      }
    }
    function change(event: Event) {
      const action = (event as CustomEvent<string>).detail
      if (action === 'resume') schedule()
      else if (!blob) {
        stop()
        if (visible) setLabel(action === 'pause' ? '已暂停' : '已清理')
      }
    }
    const observer =
      'IntersectionObserver' in window
        ? new IntersectionObserver(
            ([entry]) => {
              visible = entry.isIntersecting
              if (visible) schedule()
              else stop()
            },
            { rootMargin: '60px' },
          )
        : null
    if (observer) observer.observe(image)
    else {
      visible = true
      schedule()
    }
    function visibility() {
      if (document.hidden) {
        if (!blob) stop()
      } else schedule()
    }
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('preview-change', change)
    return () => {
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('preview-change', change)
      observer?.disconnect()
      stop()
    }
  }, [url, onDuration])
  return (
    <>
      <img ref={ref} className="previewImage" alt={alt ?? ''} decoding="async" />
      {label && <small className="previewLabel">{label}</small>}
    </>
  )
}

type Cache = {
  bytes: number
  limit: number
  count: number
  paused: boolean
  running: boolean
  queued: number
}

export function PreviewSettings() {
  const [state, setState] = useState<Cache>()
  const [pending, setPending] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [error, setError] = useState(false)

  useEffect(() => {
    if (pending) return
    const controller = new AbortController()
    let timer: number
    let initial = true
    async function refresh() {
      try {
        const response = await fetch(api, { signal: controller.signal })
        if (!response.ok) throw Error()
        const data: Cache = await response.json()
        if (controller.signal.aborted) return
        setState(data)
        setError(false)
        if (!data.paused && (initial || data.running || data.queued)) timer = window.setTimeout(refresh, 2000)
        initial = false
      } catch {
        if (!controller.signal.aborted) setError(true)
      }
    }
    void refresh()
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [pending])

  async function change(action: 'pause' | 'resume' | 'clear') {
    setPending(true)
    setError(false)
    try {
      const response = await fetch(api, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, confirm }),
      })
      if (!response.ok) throw Error()
      const data: Cache = await response.json()
      setState(data)
      setConfirm(false)
      window.dispatchEvent(new CustomEvent('preview-change', { detail: data.paused ? 'pause' : action }))
    } catch {
      setError(true)
    } finally {
      setPending(false)
    }
  }

  return (
    <section className="previewSettings" aria-label="预览缓存">
      <h3>
        <HardDrive size={18} />
        预览缓存
      </h3>
      {state && (
        <>
          <progress aria-label="缓存空间" value={state.bytes} max={state.limit} />
          <div className="row">
            <small>
              {state.count} 张 · {(state.bytes / 1048576).toFixed(1)} / {state.limit / 1048576} MiB
            </small>
            <small>{state.paused ? '已暂停' : state.running ? '正在生成' : '按需生成'}</small>
          </div>
          <p>
            {confirm
              ? '清空后，下次浏览时会重新生成小图。原件、相册和识别结果都会保留。'
              : state.paused
                ? '已有小图仍可使用。恢复后会继续生成当前页面需要的小图。'
                : '只为浏览到的照片和视频生成小图。空间不足时自动清理较久未使用的小图。'}
          </p>
          <div className="previewActions">
            {confirm ? (
              <>
                <button className="soft" onClick={() => setConfirm(false)} disabled={pending}>
                  取消
                </button>
                <button className="soft" onClick={() => change('clear')} disabled={pending}>
                  确认清空
                </button>
              </>
            ) : (
              <>
                <button
                  className="soft"
                  onClick={() => change(state.paused ? 'resume' : 'pause')}
                  disabled={pending}
                >
                  {state.paused ? <Play size={15} /> : <Pause size={15} />}
                  {state.paused ? '恢复生成' : '暂停生成'}
                </button>
                <button className="soft" onClick={() => setConfirm(true)} disabled={pending}>
                  <Trash2 size={15} />
                  清空缓存
                </button>
              </>
            )}
          </div>
        </>
      )}
      {error && <p role="alert">无法更新缓存状态，请稍后重试。</p>}
    </section>
  )
}
