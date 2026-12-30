import { useEffect, useRef, useState } from 'react'
import { Folder, Layers } from 'lucide-react'
import { showcase, type Album, type Media } from './library'
import type { Selection } from './GalleryFilters'
import { Poster } from './Previews'

type Filter = Selection & {
  collection?: string
  video?: boolean
  oldest?: boolean
  query?: string
  timeline?: boolean
  startMonth?: string
  ocr?: 'complete' | 'unfinished'
  limit?: number
}
export type Month = { month: string; count: number }
type Result = { months?: Month[]; total: number; videos: number; items: Media[]; nextCursor: string | null }
const empty: Result = { total: 0, videos: 0, items: [], nextCursor: null }

// The query is sent in the request body so private filenames stay out of URLs.
// The generation also invalidates an otherwise identical query after a rescan.
export function useCatalog(filter: Filter | null, generation: number | string, lock: () => void) {
  const key = filter && JSON.stringify([generation, filter])
  const request = useRef<AbortController | null>(null)
  const [result, setResult] = useState<{ key: string; data: Result }>()
  const [failed, setFailed] = useState('')
  const [loading, setLoading] = useState(false)
  const [restarted, setRestarted] = useState(false)
  const current = result?.key === key ? result.data : empty

  async function load() {
    if (showcase || !key || request.current) return
    const controller = new AbortController()
    request.current = controller
    const signal = controller.signal
    setFailed('')
    setRestarted(false)
    setLoading(true)
    try {
      const query = (cursor?: string) =>
        fetch('/api/v1/media/query', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...filter, cursor }),
          signal,
        })
      let response = await query(current.nextCursor ?? undefined)
      const stale = response.status === 409 && !!current.nextCursor
      if (stale) {
        if (signal.aborted) return
        setResult(undefined)
        setRestarted(true)
        response = await query()
      }
      if (signal.aborted) return
      if (response.status === 401) return lock()
      if (!response.ok) throw Error()
      const data: Result = await response.json()
      if (signal.aborted) return
      const items = stale ? data.items : [...current.items, ...data.items]
      setResult({
        key,
        data: { ...data, months: data.months ?? (stale ? undefined : current.months), items },
      })
      if (!stale) return data.items
    } catch {
      if (!signal.aborted) setFailed(key)
    } finally {
      if (request.current === controller) {
        request.current = null
        setLoading(false)
      }
    }
  }

  useEffect(() => {
    setResult(undefined)
    setFailed('')
    setRestarted(false)
    if (showcase || !key) return
    // Wait for typing to settle before searching the index. A changed filter
    // always starts with the first page, even after rapidly switching back.
    const timer = window.setTimeout(() => void load(), filter?.query ? 180 : 0)
    return () => {
      clearTimeout(timer)
      request.current?.abort()
      request.current = null
      setLoading(false)
    }
  }, [key])

  const error = !!key && failed === key
  const waiting = !!key && !error && (loading || result?.key !== key)
  const start = filter?.startMonth
  const skipped = start
    ? current.months?.reduce(
        (n, m) => n + ((filter.oldest ? m.month < start : m.month > start) ? m.count : 0),
        0,
      )
    : 0
  const remaining = current.total - current.items.length - (skipped ?? 0)
  const more = !showcase && key && (
    <>
      {restarted && (
        <p role="status" className="intro">
          图库已更新，已从头显示。
        </p>
      )}
      {error ? (
        <button className="soft showMore" onClick={load}>
          读取失败，重试
        </button>
      ) : current.nextCursor ? (
        <button className="soft showMore" disabled={waiting} onClick={load}>
          {waiting ? '正在读取…' : '显示更多（还有 ' + remaining + ' 项）'}
        </button>
      ) : (
        waiting && (
          <p role="status" className="intro">
            正在读取…
          </p>
        )
      )}
    </>
  )
  return { ...current, load, more, waiting, error, restarted }
}

// Only ask for the cover and count of a local album. Other album members
// are paged normally when the album is opened.
export function DiskAlbum({
  album,
  oldest,
  generation,
  lock,
  open,
}: {
  album: Album
  oldest: boolean
  generation: number | string
  lock: () => void
  open: () => void
}) {
  const button = useRef<HTMLButtonElement>(null)
  const [near, setNear] = useState(false)
  useEffect(() => {
    if (!('IntersectionObserver' in window)) {
      setNear(true)
      return
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setNear(true)
          observer.disconnect()
        }
      },
      { rootMargin: '100px' },
    )
    observer.observe(button.current!)
    return () => observer.disconnect()
  }, [])
  const result = useCatalog(
    near && album.id ? { collection: album.id, limit: 1, oldest } : null,
    generation,
    lock,
  )
  const cover = result.items[0]
  return (
    <button className="album" ref={button} onClick={open}>
      <span>{cover?.poster ? <Poster url={cover.poster} /> : <Folder size={42} />}</span>
      <h3 title={album.name}>{album.name}</h3>
      <small>
        {!near || result.waiting
          ? '正在读取…'
          : result.error
            ? '暂时无法读取'
            : result.total
              ? result.total - result.videos + ' 张照片 · ' + result.videos + ' 个视频'
              : '空相册'}
      </small>
    </button>
  )
}

export function AlbumGroupCard({
  title,
  members,
  oldest,
  generation,
  lock,
  open,
}: {
  title: string
  members: Album[]
  oldest: boolean
  generation: number | string
  lock: () => void
  open: () => void
}) {
  const button = useRef<HTMLButtonElement>(null)
  const [near, setNear] = useState(false)
  const [probe, setProbe] = useState(0)
  useEffect(() => {
    setProbe(0)
  }, [generation, members.length])
  useEffect(() => {
    if (!('IntersectionObserver' in window)) {
      setNear(true)
      return
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setNear(true)
          observer.disconnect()
        }
      },
      { rootMargin: '100px' },
    )
    observer.observe(button.current!)
    return () => observer.disconnect()
  }, [])
  // Prefer a nested subfolder album for cover first when root folder has few/no direct photos,
  // and fall back across members if a candidate album is empty.
  const ordered = [
    ...members.filter((m) => m.relative),
    ...members.filter((m) => !m.relative),
  ]
  const candidate = ordered[Math.min(probe, ordered.length - 1)]
  const result = useCatalog(
    near && candidate?.id ? { collection: candidate.id, limit: 1, oldest } : null,
    generation,
    lock,
  )
  useEffect(() => {
    if (
      near &&
      !result.waiting &&
      !result.error &&
      result.total === 0 &&
      probe + 1 < ordered.length
    ) {
      setProbe((i) => i + 1)
    }
  }, [near, result.waiting, result.error, result.total, probe, ordered.length])
  const cover = result.items[0]
  const previewNames = members
    .map((m) => {
      const prefix = title + ' - '
      if (m.name === title) return '根目录'
      return m.name.startsWith(prefix) ? m.name.slice(prefix.length) : m.name
    })
    .slice(0, 3)
  const summary =
    members.length +
    ' 个相册 · ' +
    previewNames.join('、') +
    (members.length > previewNames.length ? ' 等' : '')
  return (
    <button className="album albumGroupCard" ref={button} onClick={open}>
      <span className="albumGroupCover">
        {cover?.poster ? <Poster url={cover.poster} /> : <Folder size={42} />}
        <em className="albumGroupBadge">
          <Layers size={13} />
          {members.length} 个相册
        </em>
      </span>
      <h3>{title}</h3>
      <small title={summary}>{summary}</small>
    </button>
  )
}
