import { memo, useEffect, useRef, useState } from 'react'
import { CircleDot, Heart, Play } from 'lucide-react'
import { showcase, time, type Media } from '../library'
import { Poster } from '../Previews'

export const Tile = memo(function Tile({
  item,
  lead,
  liked,
  saving,
  open,
  like,
}: {
  item: Media
  lead: boolean
  liked: boolean
  saving: boolean
  open: () => void
  like: () => void
}) {
  const preview = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    const video = preview.current
    if (!video) return
    const load = () => {
      video.src = item.url + '#t=0.1'
    }
    if (!('IntersectionObserver' in window)) return load()
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          load()
          observer.disconnect()
        }
      },
      { rootMargin: '160px' },
    )
    observer.observe(video)
    return () => observer.disconnect()
  }, [item.url, item.version])
  const [duration, setDuration] = useState(item.seconds)
  const [broken, setBroken] = useState(false)
  return (
    <div className="tile">
      <button className="openTile" aria-label={item.title} onClick={open}>
        {broken ? (
          <span className="broken">{item.title}</span>
        ) : item.poster ? (
          <Poster
            alt={item.title}
            url={
              showcase && lead && !item.video
                ? item.id === 's0'
                  ? './thumbs/cover.webp'
                  : item.url
                : item.poster
            }
            onError={() => setBroken(true)}
            onDuration={setDuration}
          />
        ) : (
          <video
            preload="metadata"
            ref={preview}
            muted
            playsInline
            onError={() => setBroken(true)}
            onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
          />
        )}
        {item.live && (
          <span className="duration">
            <CircleDot size={13} />
            实况
          </span>
        )}
        {item.video && (
          <span className="duration">
            <Play size={11} fill="currentColor" strokeWidth={0} />
            {duration && Number.isFinite(duration) ? time(duration) : '视频'}
          </span>
        )}
      </button>
      <button
        title={liked ? '取消收藏' : '收藏'}
        disabled={saving}
        aria-pressed={liked}
        className={'like ' + (liked ? 'liked' : '')}
        onClick={like}
      >
        <Heart size={18} fill={liked ? 'white' : 'none'} />
      </button>
    </div>
  )
})
