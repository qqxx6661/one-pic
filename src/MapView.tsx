import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Compass,
  Film,
  Layers,
  MapPin,
  Maximize2,
  Minus,
  Plus,
  RefreshCw,
  X,
} from 'lucide-react'
import { read, save, showcase, type Media } from './library'
import { Poster } from './Previews'

export type MapPoint = {
  id: string
  lat: number
  lon: number
  date: string
  title: string
  video: boolean
  poster?: string
}

type TileSource = 'gaode' | 'osm' | 'offline' | 'custom'

// Standard WGS-84 -> GCJ-02 offset used only when rendering on Gaode tiles inside mainland China.
const PI = Math.PI
const A = 6378245.0
const EE = 0.00669342162296594323

function outOfChina(lat: number, lon: number) {
  return lon < 72.004 || lon > 137.8347 || lat < 0.8293 || lat > 55.8271
}
function transformLat(x: number, y: number) {
  let ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x))
  ret += ((20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0) / 3.0
  ret += ((20.0 * Math.sin(y * PI) + 40.0 * Math.sin((y / 3.0) * PI)) * 2.0) / 3.0
  ret += ((160.0 * Math.sin((y / 12.0) * PI) + 320 * Math.sin((y * PI) / 30.0)) * 2.0) / 3.0
  return ret
}
function transformLon(x: number, y: number) {
  let ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x))
  ret += ((20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0) / 3.0
  ret += ((20.0 * Math.sin(x * PI) + 40.0 * Math.sin((x / 3.0) * PI)) * 2.0) / 3.0
  ret += ((150.0 * Math.sin((x / 12.0) * PI) + 300.0 * Math.sin((x / 30.0) * PI)) * 2.0) / 3.0
  return ret
}
function wgs84ToGcj02(lat: number, lon: number): [number, number] {
  if (outOfChina(lat, lon)) return [lat, lon]
  let dLat = transformLat(lon - 105.0, lat - 35.0)
  let dLon = transformLon(lon - 105.0, lat - 35.0)
  const radLat = (lat / 180.0) * PI
  let magic = Math.sin(radLat)
  magic = 1 - EE * magic * magic
  const sqrtMagic = Math.sqrt(magic)
  dLat = (dLat * 180.0) / (((A * (1 - EE)) / (magic * sqrtMagic)) * PI)
  dLon = (dLon * 180.0) / ((A / sqrtMagic) * Math.cos(radLat) * PI)
  return [lat + dLat, lon + dLon]
}

const TILE = 256
const MIN_Z = 2
const MAX_Z = 17
const clampLat = (lat: number) => Math.max(-85.0511, Math.min(85.0511, lat))
const wrapLon = (lon: number) => ((((lon + 180) % 360) + 360) % 360) - 180

function project(lat: number, lon: number, zoom: number): [number, number] {
  const scale = TILE * Math.pow(2, zoom)
  const x = ((lon + 180) / 360) * scale
  const sin = Math.sin((clampLat(lat) * PI) / 180)
  const y = (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * PI)) * scale
  return [x, y]
}
function unproject(x: number, y: number, zoom: number): [number, number] {
  const scale = TILE * Math.pow(2, zoom)
  const lon = wrapLon((x / scale) * 360 - 180)
  const n = PI - (2 * PI * y) / scale
  const lat = clampLat((180 / PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n))))
  return [lat, lon]
}

function tileUrl(source: TileSource, z: number, x: number, y: number, customUrl: string) {
  const n = Math.pow(2, z)
  const tx = ((x % n) + n) % n
  if (y < 0 || y >= n) return null
  if (source === 'gaode') {
    const s = ((tx + y) % 4) + 1
    return `https://webrd0${s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x=${tx}&y=${y}&z=${z}`
  }
  if (source === 'osm') {
    return `https://tile.openstreetmap.org/${z}/${tx}/${y}.png`
  }
  if (source === 'custom' && customUrl.trim()) {
    const u = customUrl.trim()
    if (!/^https?:\/\//i.test(u)) return null
    return u.replace('{z}', String(z)).replace('{x}', String(tx)).replace('{y}', String(y))
  }
  return null
}

type Cluster = {
  key: string
  x: number
  y: number
  lat: number
  lon: number
  items: MapPoint[]
}

export function MapView({
  disk,
  reader,
  demoItems,
  lock,
  open,
}: {
  disk: boolean
  reader: boolean
  demoItems: Media[]
  lock: () => void
  open: (item: Media, at?: number, order?: Media[]) => void
}) {
  const [source, setSource] = useState<TileSource>(() =>
    showcase ? 'offline' : read<TileSource>('map-tile-source', 'gaode'),
  )
  const [customUrl, setCustomUrl] = useState(() => (showcase ? '' : read<string>('map-custom-url', '')))
  const [points, setPoints] = useState<MapPoint[]>([])
  const [pending, setPending] = useState(0)
  const [backfill, setBackfill] = useState<{ running: boolean; done: number; total: number; found: number }>({
    running: false,
    done: 0,
    total: 0,
    found: 0,
  })
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [center, setCenter] = useState<[number, number]>([31.23, 120.15])
  const [zoom, setZoom] = useState(4)
  const [viewport, setViewport] = useState({ w: 900, h: 520 })
  const [selected, setSelected] = useState<Cluster | null>(null)
  const [drawerItems, setDrawerItems] = useState<Media[]>([])
  const [drawerLoading, setDrawerLoading] = useState(false)
  const [hasFitted, setHasFitted] = useState(false)

  const boxRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{
    id: number
    startX: number
    startY: number
    originX: number
    originY: number
    moved: boolean
  } | null>(null)

  function updateSource(next: TileSource) {
    setSource(next)
    if (!showcase) save('map-tile-source', next)
  }
  function updateCustomUrl(next: string) {
    setCustomUrl(next)
    if (!showcase) save('map-custom-url', next)
  }

  const loadPoints = useCallback(async () => {
    if (!disk || showcase) {
      const samplePts: MapPoint[] = demoItems
        .filter((m) => m.gps)
        .map((m) => ({
          id: m.id,
          lat: m.gps!.lat,
          lon: m.gps!.lon,
          date: m.date,
          title: m.title,
          video: m.video,
          poster: m.poster,
        }))
      setPoints(samplePts)
      setPending(0)
      return
    }
    setLoading(true)
    setError('')
    try {
      const r = await fetch('/api/v1/map/points', { method: 'POST', cache: 'no-store' })
      if (r.status === 401) return lock()
      if (!r.ok) throw Error()
      const data = await r.json()
      setPoints(data.points ?? [])
      setPending(data.pending ?? 0)
      if (data.backfill) setBackfill(data.backfill)
    } catch {
      setError('暂时无法加载地图位置数据')
    } finally {
      setLoading(false)
    }
  }, [disk, demoItems, lock])

  useEffect(() => {
    void loadPoints()
  }, [loadPoints])

  useEffect(() => {
    if (!backfill.running || !disk || showcase) return
    const timer = window.setInterval(() => void loadPoints(), 1400)
    return () => clearInterval(timer)
  }, [backfill.running, disk, loadPoints])

  useEffect(() => {
    const el = boxRef.current
    if (!el) return
    const measure = () => setViewport({ w: el.clientWidth || 900, h: el.clientHeight || 520 })
    measure()
    const obs = new ResizeObserver(measure)
    obs.observe(el)
    return () => obs.disconnect()
  }, [])

  const displayPoints = useMemo(() => {
    const useGcj = source === 'gaode'
    return points.map((p) => {
      const [lat, lon] = useGcj ? wgs84ToGcj02(p.lat, p.lon) : [p.lat, p.lon]
      return { ...p, dLat: lat, dLon: lon }
    })
  }, [points, source])

  const fitBounds = useCallback(
    (list: { dLat: number; dLon: number }[]) => {
      if (!list.length) return
      let minLat = Infinity,
        maxLat = -Infinity,
        minLon = Infinity,
        maxLon = -Infinity
      for (const p of list) {
        if (p.dLat < minLat) minLat = p.dLat
        if (p.dLat > maxLat) maxLat = p.dLat
        if (p.dLon < minLon) minLon = p.dLon
        if (p.dLon > maxLon) maxLon = p.dLon
      }
      const cLat = (minLat + maxLat) / 2
      const cLon = (minLon + maxLon) / 2
      setCenter([cLat, cLon])
      if (list.length === 1 || (maxLat - minLat < 0.002 && maxLon - minLon < 0.002)) {
        setZoom(13)
        return
      }
      for (let z = 14; z >= MIN_Z; z--) {
        const [x1, y1] = project(maxLat, minLon, z)
        const [x2, y2] = project(minLat, maxLon, z)
        if (Math.abs(x2 - x1) < viewport.w * 0.72 && Math.abs(y2 - y1) < viewport.h * 0.72) {
          setZoom(z)
          return
        }
      }
      setZoom(MIN_Z)
    },
    [viewport.w, viewport.h],
  )

  useEffect(() => {
    if (!hasFitted && displayPoints.length > 0 && viewport.w > 0) {
      fitBounds(displayPoints)
      setHasFitted(true)
    }
  }, [hasFitted, displayPoints, viewport.w, fitBounds])

  const [cx, cy] = useMemo(() => project(center[0], center[1], zoom), [center, zoom])
  const tileZ = Math.round(zoom)
  const tiles = useMemo(() => {
    if (source === 'offline') return []
    const scale = Math.pow(2, zoom - tileZ)
    const tilePx = TILE * scale
    const [tcx, tcy] = project(center[0], center[1], tileZ)
    const minTx = Math.floor((tcx - viewport.w / (2 * scale)) / TILE)
    const maxTx = Math.floor((tcx + viewport.w / (2 * scale)) / TILE)
    const minTy = Math.floor((tcy - viewport.h / (2 * scale)) / TILE)
    const maxTy = Math.floor((tcy + viewport.h / (2 * scale)) / TILE)
    const out: { key: string; url: string; left: number; top: number; size: number }[] = []
    for (let tx = minTx; tx <= maxTx; tx++) {
      for (let ty = minTy; ty <= maxTy; ty++) {
        const u = tileUrl(source, tileZ, tx, ty, customUrl)
        if (!u) continue
        out.push({
          key: `${source}-${tileZ}-${tx}-${ty}`,
          url: u,
          left: viewport.w / 2 + (tx * TILE - tcx) * scale,
          top: viewport.h / 2 + (ty * TILE - tcy) * scale,
          size: tilePx + 0.5,
        })
      }
    }
    return out
  }, [source, customUrl, zoom, tileZ, center, viewport])

  const clusters = useMemo(() => {
    const cell = 58
    const buckets = new Map<string, { sx: number; sy: number; sLat: number; sLon: number; items: MapPoint[] }>()
    for (const p of displayPoints) {
      const [px, py] = project(p.dLat, p.dLon, zoom)
      const sx = viewport.w / 2 + (px - cx)
      const sy = viewport.h / 2 + (py - cy)
      if (sx < -60 || sx > viewport.w + 60 || sy < -60 || sy > viewport.h + 60) continue
      const bx = Math.floor(sx / cell)
      const by = Math.floor(sy / cell)
      const k = bx + ':' + by
      const b = buckets.get(k)
      if (b) {
        b.sx += sx
        b.sy += sy
        b.sLat += p.dLat
        b.sLon += p.dLon
        b.items.push(p)
      } else {
        buckets.set(k, { sx, sy, sLat: p.dLat, sLon: p.dLon, items: [p] })
      }
    }
    const list: Cluster[] = []
    for (const [k, b] of buckets) {
      const n = b.items.length
      list.push({
        key: k + '-' + b.items[0].id,
        x: b.sx / n,
        y: b.sy / n,
        lat: b.sLat / n,
        lon: b.sLon / n,
        items: b.items,
      })
    }
    return list
  }, [displayPoints, zoom, cx, cy, viewport])

  async function openCluster(cluster: Cluster) {
    setSelected(cluster)
    if (!disk || showcase) {
      const idSet = new Set(cluster.items.map((i) => i.id))
      setDrawerItems(demoItems.filter((m) => idSet.has(m.id)))
      return
    }
    setDrawerLoading(true)
    try {
      const ids = cluster.items.slice(0, 120).map((i) => i.id)
      const r = await fetch('/api/v1/media/query', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids, limit: 120 }),
      })
      if (r.status === 401) return lock()
      if (!r.ok) throw Error()
      const data = await r.json()
      setDrawerItems(data.items ?? [])
    } catch {
      setDrawerItems([])
    } finally {
      setDrawerLoading(false)
    }
  }

  function handleClusterClick(cluster: Cluster) {
    const spread =
      cluster.items.length > 1 &&
      zoom < 14 &&
      cluster.items.some(
        (p) => Math.abs(p.lat - cluster.items[0].lat) > 0.004 || Math.abs(p.lon - cluster.items[0].lon) > 0.004,
      )
    if (spread) {
      setCenter([cluster.lat, cluster.lon])
      setZoom((z) => Math.min(MAX_Z, z + 2))
      return
    }
    void openCluster(cluster)
  }

  async function startBackfill() {
    if (!disk || showcase || reader) return
    try {
      const r = await fetch('/api/v1/map/backfill', { method: 'POST' })
      if (r.status === 401) return lock()
      if (!r.ok) throw Error()
      const st = await r.json()
      setBackfill(st)
      void loadPoints()
    } catch {
      setError('启动位置提取失败，请稍后重试')
    }
  }

  function zoomBy(delta: number, focalX = viewport.w / 2, focalY = viewport.h / 2) {
    const nextZ = Math.max(MIN_Z, Math.min(MAX_Z, Math.round(zoom + delta)))
    if (nextZ === zoom) return
    const [wx, wy] = [cx + (focalX - viewport.w / 2), cy + (focalY - viewport.h / 2)]
    const [fLat, fLon] = unproject(wx, wy, zoom)
    const [nwx, nwy] = project(fLat, fLon, nextZ)
    const [ncLat, ncLon] = unproject(nwx - (focalX - viewport.w / 2), nwy - (focalY - viewport.h / 2), nextZ)
    setZoom(nextZ)
    setCenter([ncLat, ncLon])
  }

  // Offline graticule lines (zero network requests)
  const offlineLines = useMemo(() => {
    if (source !== 'offline') return { h: [] as { y: number; label: string }[], v: [] as { x: number; label: string }[] }
    const step = zoom <= 3 ? 30 : zoom <= 6 ? 10 : zoom <= 9 ? 2 : 0.5
    const h: { y: number; label: string }[] = []
    const v: { x: number; label: string }[] = []
    for (let lat = -60; lat <= 75; lat += step) {
      const [, py] = project(lat, 0, zoom)
      const sy = viewport.h / 2 + (py - cy)
      if (sy >= 0 && sy <= viewport.h) h.push({ y: sy, label: `${Math.abs(lat)}°${lat >= 0 ? 'N' : 'S'}` })
    }
    for (let lon = -180; lon <= 180; lon += step) {
      const [px] = project(0, lon, zoom)
      const sx = viewport.w / 2 + (px - cx)
      if (sx >= 0 && sx <= viewport.w) v.push({ x: sx, label: `${Math.abs(lon)}°${lon >= 0 ? 'E' : 'W'}` })
    }
    return { h, v }
  }, [source, zoom, cx, cy, viewport])

  return (
    <section className="tool mapPage">
      <div className="heading">
        <h1>照片地图</h1>
        <span className="subtle">
          已定位 {points.length.toLocaleString()} 项
          {pending > 0 ? ` · ${pending.toLocaleString()} 项待提取位置` : ''}
        </span>
      </div>

      <div className="mapToolbar">
        <label className="mapSourceSelect">
          <Layers size={15} />
          <span>底图</span>
          <select
            aria-label="选择地图底图"
            value={source}
            onChange={(e) => updateSource(e.target.value as TileSource)}
          >
            <option value="gaode">高德地图（国内推荐 · 自动纠偏）</option>
            <option value="osm">OpenStreetMap（国际）</option>
            <option value="offline">纯离线坐标网格（零外网请求）</option>
            <option value="custom">自定义瓦片地址</option>
          </select>
        </label>
        {source === 'custom' && (
          <input
            type="url"
            className="mapCustomUrl"
            placeholder="https://tiles.local/{z}/{x}/{y}.png"
            value={customUrl}
            onChange={(e) => updateCustomUrl(e.target.value)}
            aria-label="自定义瓦片地址"
          />
        )}
        <div className="mapToolbarRight">
          <button
            type="button"
            className="soft"
            disabled={!displayPoints.length}
            onClick={() => fitBounds(displayPoints)}
          >
            <Maximize2 size={14} />
            全部足迹
          </button>
          <button type="button" className="soft" disabled={loading} onClick={() => void loadPoints()}>
            <RefreshCw size={14} />
            刷新
          </button>
        </div>
      </div>

      {disk && !showcase && !reader && (pending > 0 || backfill.running) && (
        <div className="mapBackfillBar" role="status">
          <Compass size={16} />
          <span>
            {backfill.running
              ? `正在后台提取历史照片位置信息（${backfill.done} / ${backfill.total}，已发现 ${backfill.found} 项带 GPS）…`
              : `还有 ${pending.toLocaleString()} 张升级前入库的历史照片尚未提取 GPS 坐标（轻量读头部，不重建缩略图或 AI 索引）。`}
          </span>
          {!backfill.running && (
            <button type="button" className="primary" onClick={() => void startBackfill()}>
              立即提取位置
            </button>
          )}
        </div>
      )}

      {error && <p role="alert">{error}</p>}

      <div
        ref={boxRef}
        className={'mapCanvas' + (source === 'offline' ? ' mapOffline' : '')}
        role="application"
        aria-label="交互式照片地图"
        onWheel={(e) => {
          e.preventDefault()
          const rect = e.currentTarget.getBoundingClientRect()
          zoomBy(e.deltaY < 0 ? 1 : -1, e.clientX - rect.left, e.clientY - rect.top)
        }}
        onDoubleClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect()
          zoomBy(1, e.clientX - rect.left, e.clientY - rect.top)
        }}
        onPointerDown={(e) => {
          if ((e.target as HTMLElement).closest('button')) return
          e.currentTarget.setPointerCapture(e.pointerId)
          dragRef.current = {
            id: e.pointerId,
            startX: e.clientX,
            startY: e.clientY,
            originX: cx,
            originY: cy,
            moved: false,
          }
        }}
        onPointerMove={(e) => {
          const d = dragRef.current
          if (!d || d.id !== e.pointerId) return
          const dx = e.clientX - d.startX
          const dy = e.clientY - d.startY
          if (Math.abs(dx) > 3 || Math.abs(dy) > 3) d.moved = true
          setCenter(unproject(d.originX - dx, d.originY - dy, zoom))
        }}
        onPointerUp={(e) => {
          if (dragRef.current?.id === e.pointerId) dragRef.current = null
        }}
      >
        {source !== 'offline' ? (
          <div className="mapTileLayer" aria-hidden="true">
            {tiles.map((t) => (
              <img
                key={t.key}
                src={t.url}
                alt=""
                draggable={false}
                style={{
                  transform: `translate3d(${t.left}px, ${t.top}px, 0)`,
                  width: t.size,
                  height: t.size,
                }}
              />
            ))}
          </div>
        ) : (
          <svg className="mapOfflineGrid" viewBox={`0 0 ${viewport.w} ${viewport.h}`} aria-hidden="true">
            {offlineLines.h.map((l) => (
              <g key={'h-' + l.label + l.y}>
                <line x1={0} x2={viewport.w} y1={l.y} y2={l.y} />
                <text x={8} y={l.y - 4}>
                  {l.label}
                </text>
              </g>
            ))}
            {offlineLines.v.map((l) => (
              <g key={'v-' + l.label + l.x}>
                <line x1={l.x} x2={l.x} y1={0} y2={viewport.h} />
                <text x={l.x + 4} y={16}>
                  {l.label}
                </text>
              </g>
            ))}
          </svg>
        )}

        <div className="mapPins">
          {clusters.map((c) => {
            const first = c.items[0]
            const active = selected?.key === c.key
            return (
              <button
                key={c.key}
                type="button"
                className={'mapCluster' + (active ? ' active' : '')}
                style={{ transform: `translate3d(${c.x}px, ${c.y}px, 0)` }}
                title={`${first.title} 等 ${c.items.length} 项`}
                onClick={() => handleClusterClick(c)}
              >
                <span className="mapClusterThumb">
                  {first.poster ? <Poster url={first.poster} alt={first.title} /> : <MapPin size={18} />}
                </span>
                {c.items.length > 1 && <b className="mapClusterCount">{c.items.length}</b>}
              </button>
            )
          })}
        </div>

        <div className="mapZoomControls">
          <button type="button" aria-label="放大" onClick={() => zoomBy(1)}>
            <Plus size={16} />
          </button>
          <button type="button" aria-label="缩小" onClick={() => zoomBy(-1)}>
            <Minus size={16} />
          </button>
        </div>

        {!loading && !points.length && (
          <div className="mapEmptyOverlay">
            <MapPin size={30} />
            <strong>暂无带地理坐标的照片</strong>
            <small>
              {pending > 0
                ? '点击上方「立即提取位置」从现有照片 EXIF / 视频元数据中补齐坐标。'
                : '带有 EXIF GPS 或视频位置信息的照片会自动出现在地图上。'}
            </small>
          </div>
        )}
      </div>

      {selected && (
        <section className="mapDrawer" aria-label="该地点照片">
          <div className="mapDrawerHead">
            <div>
              <strong>
                该区域共 {selected.items.length} 项
                {selected.items.length > 120 ? '（展示最近 120 项）' : ''}
              </strong>
              <small>
                {selected.lat.toFixed(4)}°, {selected.lon.toFixed(4)}° ·{' '}
                {selected.items.at(-1)?.date} ~ {selected.items[0]?.date}
              </small>
            </div>
            <button type="button" className="icon" aria-label="关闭照片列表" onClick={() => setSelected(null)}>
              <X size={18} />
            </button>
          </div>
          {drawerLoading ? (
            <p className="subtle">正在加载该地点照片…</p>
          ) : (
            <div className="mapDrawerGrid">
              {drawerItems.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  className="mapDrawerCard"
                  title={`${m.title} · ${m.date}`}
                  onClick={() => open(m, undefined, drawerItems)}
                >
                  {m.poster ? <Poster url={m.poster} alt={m.title} /> : <Film size={20} />}
                  {m.video && <em className="batchVideoTag">视频</em>}
                </button>
              ))}
            </div>
          )}
        </section>
      )}
    </section>
  )
}
