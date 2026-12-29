import { useRef, useState, useEffect, useLayoutEffect } from 'react'
import {
  ArrowLeft,
  Pause,
  Play,
  Image,
  CircleDot,
  Heart,
  Download,
  ChevronLeft,
  ChevronRight,
  Info,
  Sparkles,
  ListVideo,
  FolderPlus,
  Trash2,
  MapPin,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { MacMovie } from './MacFolders'
import { mac, time, type Features, type Media } from './library'
import type { Ocr } from './Ocr'
import { PluginDetails } from './PluginDetails'
import { ThemeMenu } from './Theme'
import { Poster } from './Previews'

function LiveClip({ clip }: { clip: NonNullable<Media['live']> }) {
  const [compat, setCompat] = useState(false)
  const [blob, setBlob] = useState('')
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!compat || !clip.fallback) return
    const controller = new AbortController()
    let url = ''
    fetch(clip.fallback, { signal: controller.signal })
      .then(async (res) => {
        if (res.status !== 200) throw Error('Playback failed')
        const data = await res.blob()
        if (controller.signal.aborted) return
        url = URL.createObjectURL(data)
        setBlob(url)
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true)
      })
    return () => {
      controller.abort()
      if (url) URL.revokeObjectURL(url)
    }
  }, [clip.fallback, compat])
  function retry() {
    if (compat || !clip.fallback) setFailed(true)
    else setCompat(true)
  }
  if (failed) return <p>暂时无法播放实况，可在详情中下载原视频。</p>
  if (compat && !blob) return <p role="status">正在准备兼容播放…</p>
  return (
    <video
      controls
      autoPlay
      playsInline
      key={blob || clip.url}
      src={blob || clip.url}
      onLoadedMetadata={(e) => {
        if (!e.currentTarget.videoWidth) retry()
      }}
      onError={retry}
    />
  )
}

function CameraDetails({ camera: c }: { camera: NonNullable<Media['camera']> }) {
  const exposure =
    c.exposure && (c.exposure < 0.5 ? '1/' + Math.round(1 / c.exposure) : +c.exposure.toFixed(2)) + ' s'
  const settings = [
    c.focalLength && +c.focalLength.toFixed(2) + ' mm',
    c.aperture && 'ƒ/' + +c.aperture.toFixed(2),
    exposure,
    c.iso && 'ISO ' + c.iso,
  ].filter(Boolean)
  return (
    <div className="cameraDetails">
      {(c.make || c.model) && <p>{[c.make, c.model].filter(Boolean).join(' ')}</p>}
      {c.lens && <p>{c.lens}</p>}
      {!!settings.length && <p>{settings.join(' · ')}</p>}
    </div>
  )
}

function Filmstrip({
  order,
  index,
  select,
}: {
  order: Media[]
  index: number
  select: (item: Media) => void
}) {
  const center = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    const tile = center.current
    const strip = tile?.parentElement
    if (tile && strip) strip.scrollLeft = tile.offsetLeft + (tile.offsetWidth - strip.clientWidth) / 2
  }, [index])
  // Limit outstanding previews even when the gallery contains thousands of files.
  const start = Math.max(0, Math.min(index - 8, order.length - 17))
  return (
    <div className="filmstrip" aria-label="胶片条">
      {order.slice(start, start + 17).map((media, i) => {
        const current = i + start === index
        const thumbnail =
          media.poster &&
          (media.origin !== 'disk' || (media.poster !== media.url && media.poster !== media.display))
        return (
          <button
            key={media.id}
            ref={current ? center : undefined}
            title={media.title}
            aria-label={media.title}
            aria-current={current ? 'true' : undefined}
            onClick={() => {
              if (!current) select(media)
            }}
          >
            {thumbnail ? <Poster url={media.poster!} /> : <Image size={18} />}
            {media.video && <Play size={12} fill="currentColor" />}
          </button>
        )
      })}
    </div>
  )
}

type Props = {
  order: Media[]
  select: (item: Media) => void
  slideshow: boolean
  pause: () => void
  advance: () => void
  info: boolean
  setInfo: (open: boolean) => void
  compare?: (exact: boolean) => void
  openPerson?: (personId: number) => void
  related: (item: Media) => void
  ocr?: Ocr
  item: Media
  at: number
  flags: Features
  saving: boolean
  liked: boolean
  like: () => void
  close: () => void
  step: (dir: number) => void
  canStep: boolean
  album?: () => void
  remove: () => void
}
export function Viewer({
  order,
  select,
  slideshow,
  pause,
  advance,
  item,
  at,
  flags,
  liked,
  saving,
  like,
  close,
  step,
  canStep,
  album,
  remove,
  ocr,
  info,
  setInfo,
  related,
  compare,
  openPerson,
}: Props) {
  const player = useRef<HTMLVideoElement>(null)
  const [duration, setDuration] = useState(item.seconds ?? 0)
  const [pos, setPos] = useState(at)
  const [zoom, setZoom] = useState(false)
  const [failed, setFailed] = useState(false)
  const [size, setSize] = useState('')
  const [playing, setPlaying] = useState(false)
  const index = order.findIndex((m) => m.id === item.id)
  const next = useRef(advance)
  useEffect(() => {
    next.current = advance
  })
  useEffect(() => {
    if (!slideshow || (item.video && !failed && !mac)) return
    const timer = window.setTimeout(() => next.current(), 4500)
    return () => clearTimeout(timer)
  }, [slideshow, item.video, failed])
  const camera = item.camera
  const date = camera?.takenAt
    ? camera.takenAt.replace('T', ' ').slice(0, 19) + (camera.offset ? ' UTC' + camera.offset : '')
    : item.date
  const scenes = !ocr && flags.scenes ? item.scenes : undefined
  function jump(n: number) {
    const el = player.current
    if (el) {
      el.currentTime = n
      setPos(n)
      el.play().catch(() => {})
    }
  }
  useEffect(() => {
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = ''
    }
  }, [])
  return (
    <div className="viewer" role="dialog" aria-label={item.title} aria-modal="true">
      <div className="viewBar">
        <button aria-label="返回" onClick={close}>
          <ArrowLeft />
        </button>
        <strong title={item.title}>{item.title}</strong>
        {index >= 0 && order.length > 1 && (
          <span className="filmIndex">
            {index + 1}　/　{order.length}
          </span>
        )}
        <div className="viewActions">
          {slideshow && (
            <button title="暂停轮播" onClick={pause}>
              <Pause size={20} />
            </button>
          )}
          <ThemeMenu />
          <button disabled={saving} aria-pressed={liked} title={liked ? '取消收藏' : '收藏'} onClick={like}>
            <Heart
              size={21}
              fill={liked ? 'var(--accent)' : 'none'}
              color={liked ? 'var(--accent)' : 'currentColor'}
            />
          </button>
          {album && (
            <button title="移入相册" onClick={album}>
              <FolderPlus size={21} />
            </button>
          )}
          {!item.video && !playing && (
            <button
              title={zoom ? '缩小' : '放大'}
              onClick={() => {
                pause()
                setZoom(!zoom)
              }}
            >
              {zoom ? <ZoomOut size={21} /> : <ZoomIn size={21} />}
            </button>
          )}
          {!mac && (
            <a
              title="下载"
              download={item.title + (item.origin === 'sample' ? (item.video ? '.mp4' : '.webp') : '')}
              href={item.url}
            >
              <Download size={20} />
            </a>
          )}
          <button
            title="详情"
            aria-expanded={info}
            onClick={() => setInfo(!info)}
            className={info ? 'active' : ''}
          >
            <Info size={20} />
          </button>
        </div>
      </div>
      <div className={'stage ' + (zoom ? 'zoom' : '')}>
        {item.live && (
          <button
            className="liveToggle"
            aria-pressed={playing}
            onClick={() => {
              pause()
              setZoom(false)
              setPlaying(!playing)
            }}
          >
            <CircleDot size={16} />
            {playing ? '返回照片' : '播放实况'}
          </button>
        )}
        {playing && item.live ? (
          <LiveClip clip={item.live} />
        ) : failed ? (
          <p>
            {mac ? '无法预览，请检查文件格式或重新扫描。' : '此浏览器无法预览这个文件。可以下载原件查看。'}
          </p>
        ) : mac && item.video ? (
          <MacMovie item={item} pause={pause} />
        ) : item.video ? (
          <video
            controls
            playsInline
            autoPlay
            muted={slideshow || item.origin === 'sample'}
            onEnded={() => {
              if (slideshow) advance()
            }}
            ref={player}
            src={item.url}
            poster={item.poster}
            onLoadedMetadata={(e) => {
              const v = e.currentTarget
              if (Number.isFinite(v.duration)) setDuration(v.duration)
              if (at) v.currentTime = at
              setSize(v.videoWidth + ' × ' + v.videoHeight + ' · ' + time(v.duration))
            }}
            onTimeUpdate={(e) => setPos(e.currentTarget.currentTime)}
            onError={() => setFailed(true)}
          />
        ) : (
          <img
            onError={() => setFailed(true)}
            src={item.display ?? item.url}
            alt={item.title}
            onClick={() => {
              pause()
              setZoom(!zoom)
            }}
            onLoad={(e) => {
              const { naturalWidth: w, naturalHeight: h } = e.currentTarget
              if (camera?.width && camera.height) {
                // EXIF gives sensor dimensions. Use the decoded orientation for portraits.
                const rotate = w > h !== camera.width > camera.height
                setSize(rotate ? camera.height + ' × ' + camera.width : camera.width + ' × ' + camera.height)
              } else setSize(w + ' × ' + h + (item.display ? ' · 浏览版' : ''))
            }}
          />
        )}
        {canStep && (
          <>
            <button className="prev" title="上一个" onClick={() => step(-1)}>
              <ChevronLeft />
            </button>
            <button className="next" title="下一个" onClick={() => step(1)}>
              <ChevronRight />
            </button>
          </>
        )}
      </div>
      {canStep && index >= 0 && <Filmstrip order={order} index={index} select={select} />}
      {info && (
        <aside className="details">
          <h2>{item.video ? '视频详情' : '照片详情'}</h2>
          <strong className="filename">{item.title}</strong>
          <p>{date}</p>
          {size && <p>{size}</p>}
          {camera && <CameraDetails camera={camera} />}
          {item.live && (
            <div className="liveDetails">
              <h3>
                <CircleDot size={17} />
                实况照片
              </h3>
              <p>
                {item.live.title} · {(item.live.bytes / 1048576).toFixed(2)} MB
              </p>
              <a href={item.live.url} download={item.live.title}>
                <Download size={16} />
                下载原视频
              </a>
              <p>顶部下载按钮保存原图。两个原件均受保护。</p>
            </div>
          )}
          {item.location && (
            <p>
              <MapPin size={14} />
              {item.location}
            </p>
          )}
          {item.origin === 'sample' && (
            <span className="chip">{ocr ? '示例素材 · 增强 OCR 与画面标签为实测快照' : '示例内容'}</span>
          )}
          {item.origin !== 'sample' && (
            <p>
              {item.origin === 'disk'
                ? (item.folder ?? '共享图库') +
                  (item.live ? ' · 实况保护' : item.writable ? ' · 读写' : ' · 只读')
                : item.origin === 'linked'
                  ? item.folder + ' / ' + item.relativeName + ' · 本机只读'
                  : '浏览器本地副本'}{' '}
              · {((item.bytes ?? 0) / 1048576).toFixed(2)} MB
              {(item.origin === 'browser' || item.origin === 'linked') && ' · 未分析'}
            </p>
          )}
          {ocr && (
            <PluginDetails
              item={item}
              ocr={ocr}
              duration={duration}
              pos={pos}
              jump={jump}
              related={related}
              compare={compare}
              openPerson={openPerson}
              enabled={flags.ocr}
            />
          )}
          {flags.summary && scenes && item.summary && (
            <div className="summary">
              <strong>
                <Sparkles size={17} />
                全片总结
              </strong>
              <p>{item.summary}</p>
            </div>
          )}
          {scenes && (
            <>
              <h3>
                <ListVideo size={18} />
                视频章节
              </h3>
              {scenes.map((scene, i) => (
                <button
                  className={
                    'chapter ' + (pos >= scene.at && pos < (scenes[i + 1]?.at ?? Infinity) ? 'current' : '')
                  }
                  key={scene.at}
                  onClick={() => jump(scene.at)}
                >
                  <img src={scene.image} alt="" />
                  <div>
                    {flags.ocr ? scene.text : '片段 ' + (i + 1)}
                    <small>{time(scene.at)}</small>
                  </div>
                </button>
              ))}
            </>
          )}
          {!ocr && item.tags && flags.vision && (
            <>
              <h3>画面标签</h3>
              <div className="tags">
                {item.tags.split(' ').map((t) => (
                  <span key={t}>{t}</span>
                ))}
              </div>
            </>
          )}
          {item.canFile === false && <small>来源只读，不能移动或删除原件。</small>}
          {item.writable && (
            <button className="danger textBtn" onClick={remove}>
              <Trash2 size={16} />
              移入回收站
            </button>
          )}
          {item.origin === 'browser' && (
            <button className="danger textBtn" onClick={remove}>
              <Trash2 size={16} />
              移除导入副本
            </button>
          )}
        </aside>
      )}
    </div>
  )
}
