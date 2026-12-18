import { useRef, useState, useEffect } from 'react'
import {
  ArrowLeft,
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
import { time, type Features, type Media } from './library'
import { VideoText, type Ocr } from './Ocr'

type Props = {
  ocr?: Ocr
  item: Media
  at: number
  flags: Features
  liked: boolean
  like: () => void
  close: () => void
  step: (dir: number) => void
  canStep: boolean
  album: () => void
  remove: () => void
}
export function Viewer({ item, at, flags, liked, like, close, step, canStep, album, remove, ocr }: Props) {
  const player = useRef<HTMLVideoElement>(null)
  const [pos, setPos] = useState(at)
  const [info, setInfo] = useState(item.video)
  const [zoom, setZoom] = useState(false)
  const [failed, setFailed] = useState(false)
  const [size, setSize] = useState('')
  const scenes = flags.scenes ? item.scenes : undefined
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
        <strong>{item.title}</strong>
        <div className="viewActions">
          <button title={liked ? '取消收藏' : '收藏'} onClick={like}>
            <Heart size={21} fill={liked ? '#ff647c' : 'none'} color={liked ? '#ff647c' : 'currentColor'} />
          </button>
          <button title="添加到相册" onClick={album}>
            <FolderPlus size={21} />
          </button>
          {!item.video && (
            <button title={zoom ? '缩小' : '放大'} onClick={() => setZoom(!zoom)}>
              {zoom ? <ZoomOut size={21} /> : <ZoomIn size={21} />}
            </button>
          )}
          <a
            title="下载"
            download={item.title + (item.origin === 'sample' ? (item.video ? '.mp4' : '.webp') : '')}
            href={item.url}
          >
            <Download size={20} />
          </a>
          <button title="详情" onClick={() => setInfo(!info)} className={info ? 'active' : ''}>
            <Info size={20} />
          </button>
        </div>
      </div>
      <div className={'stage ' + (zoom ? 'zoom' : '')}>
        {failed ? (
          <p>此浏览器无法预览这个文件。可以下载原件查看。</p>
        ) : item.video ? (
          <video
            controls
            playsInline
            autoPlay
            muted={item.origin === 'sample'}
            ref={player}
            src={item.url}
            poster={item.poster}
            onLoadedMetadata={(e) => {
              const v = e.currentTarget
              if (at) v.currentTime = at
              setSize(v.videoWidth + ' × ' + v.videoHeight + ' · ' + time(v.duration))
            }}
            onTimeUpdate={(e) => setPos(e.currentTarget.currentTime)}
            onError={() => setFailed(true)}
          />
        ) : (
          <img
            onError={() => setFailed(true)}
            src={item.url}
            alt={item.title}
            onClick={() => setZoom(!zoom)}
            onLoad={(e) => setSize(e.currentTarget.naturalWidth + ' × ' + e.currentTarget.naturalHeight)}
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
      {info && (
        <aside className="details">
          <h2>{item.video ? '视频详情' : '照片详情'}</h2>
          <strong className="filename">{item.title}</strong>
          <p>
            {item.date}　{size}
          </p>
          {item.location && (
            <p>
              <MapPin size={14} />
              {item.location}
            </p>
          )}
          {item.origin === 'sample' && <span className="chip">示例内容</span>}
          {item.origin !== 'sample' && (
            <p>
              {item.origin === 'disk'
                ? item.folder + (item.writable ? ' · 读写' : ' · 只读')
                : '浏览器本地副本'}{' '}
              · {((item.bytes ?? 0) / 1048576).toFixed(2)} MB
              {item.origin === 'browser' && ' · 未分析'}
            </p>
          )}
          {ocr && item.video && <VideoText item={item} ocr={ocr} jump={jump} pos={pos} enabled={flags.ocr} />}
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
          {item.tags && flags.vision && (
            <>
              <h3>画面标签</h3>
              <div className="tags">
                {item.tags.split(' ').map((t) => (
                  <span key={t}>{t}</span>
                ))}
              </div>
            </>
          )}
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
