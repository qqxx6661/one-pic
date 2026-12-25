import { Inbox } from 'lucide-react'
import { useFiling, InboxView, AlbumMode, AlbumPanel, FilingLocations } from './Filing'
import { desktop } from './library'
import { version as appVersion } from '../package.json'
import { useInference, usePictureSearch } from './Inference'
import { SyncStatus, type SyncInfo } from './Queue'
import type { TaskPanel } from './TaskCenter'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Activity,
  Users,
  Images,
  Heart,
  Video,
  Search,
  Sparkles,
  Settings2,
  LayoutGrid,
  Grid3X3,
  PanelLeftClose,
  PanelLeftOpen,
  Menu,
  Upload,
  MapPin,
  X,
  ArrowDownWideNarrow,
  Play,
  ChevronDown,
  HardDrive,
  Folder,
  Plus,
  Check,
  ArrowLeft,
  UserRound,
  Puzzle,
  ShieldCheck,
  Film,
  Album as Albums,
  ChevronRight,
  CircleDot,
  SlidersHorizontal,
  Ellipsis,
} from 'lucide-react'
import {
  containsMedia,
  toggleMedia,
  files,
  formats,
  initialFeatures,
  localItem,
  mac,
  modeList,
  parts,
  read,
  samples,
  save,
  search,
  showcase,
  time,
  type Album,
  type Features,
  type Hit,
  type Media,
  type Mode,
} from './library'
import { useCollections, LegacyCollections, AlbumSettings } from './Collections'
import { ActiveFilters, GalleryFilters, type Selection } from './GalleryFilters'
import { LocalFolders, useLocalFolders } from './LocalFolders'
import { MacFolders, useMacFolders } from './MacFolders'
import { FolderPicker } from './FolderPicker'
import { simulation } from './operations'
import { Trash, useFolders } from './Folders'
import { Tasks, type TaskFilter } from './Tasks'
import { useCatalog, DiskAlbum } from './Catalog'
import { Plugins, StorageNote, Switch, type PluginTab } from './Tools'
import { Poster } from './Previews'
import { Viewer } from './Viewer'
import { ThemeMenu, ThemeProvider } from './Theme'
import { AlbumFeature } from './AlbumFeature'
import { useOcr, useTextHits } from './Ocr'
import { Timeline, localMonths, monthName } from './Timeline'
import { Resources, ScanSchedule } from './Resources'
import './styles.css'
import './center.css'
import './overview.css'
import { Accounts, FolderAccess, AccountGate, MyAccount, type User } from './Accounts'

import './journal.css'

const primary = [
  ['图库', Images],
  ['相册', Albums],
  ['视频', Video],
  ['收藏', Heart],
] as const
const nav = [
  ['超级搜索', Sparkles],
  ...primary,
  ['待整理', Inbox],
  ['文件夹管理', Folder],
  ['插件中心', Puzzle],
  ['资源监控', Activity],
  ['账号管理', Users],
] as const
type Page = (typeof nav)[number][0]
type Sheet = 'settings' | 'import' | 'album' | 'delete' | 'manage' | 'filter' | null
const disk = !mac && !showcase && !!document.querySelector('meta[name="disk"]')
const managed = disk || showcase
const scope = mac ? 'mac-' : disk ? 'disk-' : 'demo-'
const defaultFav = ['s4', 's6', 's11', 's16']
const demoAlbums = [
  { name: '镰仓的夏天', ids: samples.slice(0, 9).map((i) => i.id) },
  { name: '山间徒步', ids: samples.slice(9).map((i) => i.id) },
]
const storeKey = (name: string) => scope + name
function persisted<T>(name: string, init: T) {
  return showcase ? init : read<T>(storeKey(name), init)
}
function group(items: Media[]) {
  const m = new Map<string, Media[]>()
  for (const item of items) {
    if (!m.has(item.date)) m.set(item.date, [])
    m.get(item.date)!.push(item)
  }
  return [...m]
}
function Brand() {
  return (
    <span className="brand">
      One Pic<span>.</span>
    </span>
  )
}
function Tile({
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
}
function Modal({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  return (
    <div className="mask" onClick={close}>
      <section
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="row">
          <h2>{title}</h2>
          <button className="icon" aria-label="关闭" onClick={close}>
            <X size={20} />
          </button>
        </div>
        {children}
      </section>
    </div>
  )
}
const links: Record<Page, string> = {
  图库: '',
  视频: '#videos',
  收藏: '#favorites',
  待整理: '#inbox',
  相册: '#albums',
  文件夹管理: '#folders',
  超级搜索: '#search',
  资源监控: '#resources',
  插件中心: '#plugins',
  账号管理: '#accounts',
}
const panelLinks: Record<TaskPanel, string> = {
  text: '#ocr',
  photo: '#photo-index',
  video: '#video-index',
  duplicates: '#duplicates',
  scenes: '#scenes',
}
function demoPanel(): TaskPanel | undefined {
  if (!showcase) return
  if (location.hash === '#failures') return 'text'
  return (Object.keys(panelLinks) as TaskPanel[]).find((key) => panelLinks[key] === location.hash)
}
function demoPage(): Page {
  if (!showcase) return '图库'
  if (location.hash === '#folder-tree') return '文件夹管理'
  if (demoPanel() || location.hash === '#tasks' || location.hash === '#colab') return '插件中心'
  return nav.find(([name]) => links[name] === location.hash)?.[0] ?? '图库'
}
function MacApp() {
  const device = useMacFolders()
  if (!device.ready)
    return (
      <div className="login">
        <Brand />
        <p role="status">正在读取文件夹…</p>
      </div>
    )
  return <App device={device} />
}
function BrowserApp() {
  const local = useLocalFolders()
  return <App local={local} />
}
function App({
  user,
  local,
  device,
}: {
  user?: User
  local?: ReturnType<typeof useLocalFolders>
  device?: ReturnType<typeof useMacFolders>
}) {
  const reader = user?.role === 'reader'
  const [accessUser, setAccessUser] = useState<string>()
  const [folderVisit, resetFolders] = useState(0)
  const [page, setPage] = useState<Page>(() =>
    device && !device.sources.some((s) => s.items.length) ? '文件夹管理' : demoPage(),
  )
  const [pluginTab, setPluginTab] = useState<PluginTab>('已安装')
  const [collapsed, setCollapsed] = useState(() =>
    showcase ? new URLSearchParams(location.search).get('nav') === 'icons' : persisted('collapsed', false),
  )
  const toggleLabel = collapsed ? '展开侧栏' : '收起侧栏'
  function toggleSidebar() {
    setCollapsed(!collapsed)
    if (showcase) {
      const url = new URL(location.href)
      if (collapsed) url.searchParams.delete('nav')
      else url.searchParams.set('nav', 'icons')
      history.replaceState(history.state, '', url)
    } else persist('collapsed', !collapsed)
  }
  const [drawer, setDrawer] = useState(false)
  useEffect(() => {
    if (!drawer) return
    const desktop = window.matchMedia('(min-width: 861px)')
    const dismiss = () => setDrawer(false)
    desktop.addEventListener('change', dismiss)
    return () => desktop.removeEventListener('change', dismiss)
  }, [drawer])
  const [sheet, setSheet] = useState<Sheet>(null)
  const [showDemo, setShowDemo] = useState(!mac && !disk && persisted('showDemo', true))
  const [personal, setPersonal] = useState<Media[]>([])
  const [generation, setGeneration] = useState(0)
  const [mediaCount, setMediaCount] = useState(0)
  const [videoCount, setVideoCount] = useState(0)
  const [compareTarget, setCompareTarget] = useState<{ item: Media; exact: boolean }>()
  const [taskPanel, setTaskPanel] = useState<TaskPanel | undefined>(demoPanel)
  const [taskFilter, setTaskFilter] = useState<TaskFilter>('全部')
  const [favs, setFavs] = useState<string[]>(() =>
    disk ? [] : persisted<string[]>('likes', mac ? [] : defaultFav),
  )
  const [localAlbums, setAlbums] = useState<Album[]>(() => (disk ? [] : persisted('albums', [])))
  const [selection, setSelection] = useState<Selection>({})
  const filtered = Object.keys(selection).length > 0
  const [album, setAlbum] = useState('')
  const [draft, setDraft] = useState('')
  const [q, setQ] = useState('')
  const [mode, setMode] = useState<Mode>('全部')
  const [small, setSmall] = useState(() => persisted('small', false))
  const [reverse, setReverse] = useState(false)
  const [jumped, setJumped] = useState<{ key: string; month: string }>()
  const [sortOpen, setSortOpen] = useState(false)
  const [info, setInfo] = useState<boolean>()
  const [slideshow, setSlideshow] = useState(false)
  const [focus, setFocus] = useState<{ item: Media; at: number; order: Media[] } | null>(null)
  const [flags, setFlags] = useState<Features>(() => persisted('flags', initialFeatures))
  const [message, setMessage] = useState('')
  const [auth, setAuth] = useState<'waiting' | 'login' | 'ready'>(disk ? 'waiting' : 'ready')
  const [busy, setBusy] = useState(false)
  const [lastSync, setLastSync] = useState<SyncInfo>()
  const input = useRef<HTMLInputElement>(null)
  const timer = useRef(0)
  const lock = useCallback(() => {
    setPersonal([])
    setFocus(null)
    setSheet(null)
    setQ('')
    setAlbum('')
    setSelection({})
    setAuth('login')
    location.reload()
  }, [])
  const store = useFolders(lock, toast)
  const shared = useCollections(disk && auth === 'ready', lock, toast, () => setGeneration((n) => n + 1))
  const filing = useFiling(
    disk && auth === 'ready',
    page === '待整理',
    () => {
      shared.rescan()
      setGeneration((i) => i + 1)
      if (disk && !reader) void store.refresh().catch(() => {})
    },
    toast,
  )
  useEffect(() => {
    if (disk && (sheet === 'album' || page === '相册' || page === '待整理' || page === '文件夹管理'))
      void filing.load()
  }, [generation, page, sheet])
  const albums: Album[] = disk ? shared.albums : localAlbums
  function liked(item: Media) {
    return disk ? shared.contains(item) : containsMedia(favs, item)
  }
  const ocr = useOcr(showcase || (disk && auth === 'ready' && !busy), lock)
  const ai = useInference(showcase || (disk && auth === 'ready' && !busy), ocr)
  const hasVision = !!(ai.status?.configured && (ai.status.installed || ai.clips.status?.installed))
  const searchHint = {
    画面: '描述你记得的画面',
    文字: '输入画面中的文字',
    文件名: '文件名',
    全部: [
      (!managed || hasVision) && '画面',
      flags.ocr && (!managed || ocr.status?.engine) && '文字',
      '文件名',
    ]
      .filter(Boolean)
      .join('、'),
  }[mode]
  const photoIndex = ai.status?.installed ? (ai.status.counts.complete ?? 0) : 0
  const videoIndex = ai.clips.status?.installed ? (ai.clips.status.counts.complete ?? 0) : 0
  const visual = disk && page === '超级搜索' && mode === '画面' && hasVision
  const [broad, setBroad] = useState(false)
  const searchable = !!(
    ai.status?.online &&
    (reader || photoIndex + videoIndex > 0 || ai.clips.status?.current?.done)
  )
  const pictures = usePictureSearch(
    visual && searchable,
    q,
    lock,
    broad,
    [ai.status?.installed, ai.clips.status?.installed].join(),
  )
  const lookup = disk && page === '超级搜索' && flags.ocr && (mode === '全部' || mode === '文字')
  const matches = useTextHits(lookup ? ocr : undefined, q)
  useEffect(() => {
    if (!showcase) return
    function followLink() {
      const example = location.hash === '#photo' ? 's0' : location.hash === '#video' ? 's2' : null
      if (example) {
        const order = simulation!.items()
        const item = order.find((m) => m.id === example)
        if (item) {
          setSlideshow(false)
          setInfo(true)
          setFocus({ item, at: 0, order })
          setSheet(null)
          return
        }
      }
      setFocus(null)
      const panel = demoPanel()
      go(demoPage(), false, location.hash === '#folder-tree')
      selectPanel(panel)
    }
    if (['#photo', '#video'].includes(location.hash)) followLink()
    window.addEventListener('hashchange', followLink)
    return () => window.removeEventListener('hashchange', followLink)
  }, [])
  // Deep links to an expanded queue should land on its header even on a narrow screen.
  useEffect(() => {
    if (compareTarget || page !== '插件中心' || !taskPanel || !ocr.status || !ai.status) return
    const frame = requestAnimationFrame(() =>
      document
        .querySelector('.queueCenter .foldHead[aria-expanded="true"]')
        ?.scrollIntoView({ block: 'start' }),
    )
    return () => cancelAnimationFrame(frame)
  }, [page, taskPanel, compareTarget, !!ocr.status, !!ai.status])
  function toast(text: string) {
    clearTimeout(timer.current)
    setMessage(text)
    timer.current = window.setTimeout(() => setMessage(''), 3000)
  }
  function persist(name: string, val: unknown) {
    if (showcase) return
    if (!save(storeKey(name), val)) toast('浏览器不允许持久保存设置')
  }
  const seenBackground = useRef(0)
  const update = ocr.status?.backgroundRevision
  useEffect(() => {
    if (showcase || !disk) return
    // Never close an open viewer or replace a user's active selection.
    if (
      !update ||
      update <= seenBackground.current ||
      busy ||
      focus ||
      sheet ||
      Object.keys(selection).length
    )
      return
    seenBackground.current = update
    void scan()
  }, [update, busy, focus, sheet, selection])
  async function scan(refresh = false) {
    if (showcase) {
      setBusy(true)
      await new Promise((resolve) => setTimeout(resolve, 600))
      const diff = simulation!.rescan()
      ocr.refresh()
      ai.refresh()
      setBusy(false)
      toast(
        diff.addedFolders || diff.readOnlyFolders
          ? '扫描完成 · 新增待整理文件夹 ' +
              diff.addedFolders +
              ' 个 · 只读待关联 ' +
              diff.readOnlyFolders +
              ' 个'
          : '演示扫描完成 · 新增 ' + diff.added + ' · 更新 ' + diff.updated + ' · 移出索引 ' + diff.removed,
      )
      return true
    }
    setBusy(true)
    try {
      const res = await fetch('/api/media', {
        method: 'HEAD',
        headers: refresh ? {} : { 'X-OnePic-Catalog': 'cached' },
      })
      if (res.status === 401) {
        lock()
        return
      }
      if (res.status === 429) {
        toast('扫描正在进行或刚刚结束，请稍后再试')
        return
      }
      if (!res.ok) {
        if (reader) {
          setAuth('ready')
          toast('暂时无法打开图库，请联系管理员')
          return
        }
        await store.refresh()
        setAuth('ready')
        go('文件夹管理')
        toast('无法扫描图库，请检查所选文件夹及读取权限')
        return
      }
      if (!reader) {
        const storage = await store.refresh()
        if (desktop && auth === 'waiting' && !storage?.folders.some((f) => f.mode)) go('文件夹管理')
      }
      if (disk && auth === 'ready') shared.rescan()
      seenBackground.current = Number(res.headers.get('X-OnePic-Background'))
      setLastSync(JSON.parse(res.headers.get('X-OnePic-Sync') ?? 'null'))
      setVideoCount(Number(res.headers.get('X-OnePic-Videos')))
      setMediaCount(Number(res.headers.get('X-OnePic-Items')))
      const changes = res.headers.get('X-OnePic-Scan')
      if (refresh && changes) {
        const { added, updated, removed, reused, live, addedFolders, readOnlyFolders } = JSON.parse(changes)
        toast(
          addedFolders || readOnlyFolders
            ? `新增待整理目录 ${addedFolders} · 只读待关联 ${readOnlyFolders}，请查看文件夹管理`
            : `新增 ${added} · 更新 ${updated} · 移出索引 ${removed} · 复用 ${reused}` +
                (live ? ` · 实况 ${live} 组` : ''),
        )
      }
      setGeneration((n) => n + 1)
      setFocus(null)
      setAuth('ready')
      return true
    } catch {
      toast('暂时无法打开图库，请稍后重试')
      setAuth('ready')
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    if (showcase || mac) return
    if (disk) void scan()
    else
      files()
        .then((entries) => setPersonal(entries.map(localItem)))
        .catch(() => toast('浏览器存储不可用，可继续浏览示例'))
  }, [])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
      if (e.key === 'Escape') {
        if (sheet && !store.saving) setSheet(null)
        else if (focus) closeViewer()
        else if (drawer) setDrawer(false)
        else if (sortOpen) setSortOpen(false)
        else if (page === '超级搜索') go('图库')
      } else if (!sheet && focus && !(e.target instanceof HTMLVideoElement)) {
        if (e.key === 'ArrowLeft') {
          setSlideshow(false)
          step(-1)
        }
        if (e.key === 'ArrowRight') {
          setSlideshow(false)
          step(1)
        }
      } else if (!sheet && !focus && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        if (!input.current?.getClientRects().length) go('超级搜索')
        requestAnimationFrame(() => input.current?.focus())
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  const demoItems = showDemo ? (simulation?.items() ?? samples) : []
  const videos = showcase ? demoItems.filter((m) => m.video).length : videoCount
  const total = showcase ? demoItems.length : mediaCount
  const demoFlags = (m: Media) =>
    simulation
      ? {
          ...flags,
          ocr: flags.ocr && simulation.indexed('onepic.ocr', m.id),
          vision: simulation.indexed(m.video ? 'onepic.video' : 'onepic.vision', m.id),
          summary: false,
        }
      : flags
  const hasFolders = store.folders.some((f) => f.mode)
  const books: Album[] = showcase
    ? [...filing.albums, simulation!.oldAlbum].map((a) => ({
        id: a.id,
        context: a.context,
        name: a.name,
        ids: Object.keys(filing.groups).filter((id) => filing.groups[id] === a.id),
      }))
    : [...albums, ...(showDemo ? demoAlbums : [])]
  const current = books.find((x) => (disk || showcase ? x.id : x.name) === album)
  useEffect(() => {
    if (disk && album && !current) {
      setAlbum('')
      setSelection({})
      setFocus(null)
      setSheet(null)
      toast('这本相册已被删除')
    }
  }, [current?.id, album])
  const jumpKey = JSON.stringify([page, album, selection, reverse, generation])
  const startMonth = jumped?.key === jumpKey ? jumped.month : undefined
  const tasks =
    page === '插件中心' &&
    (!managed || (pluginTab === '已安装' && taskPanel === 'text' && !!ocr.status?.engine))
  const names = page === '超级搜索' && !!q.trim() && (mode === '文件名' || mode === '全部')
  const list = page === '图库' || page === '视频' || page === '收藏' || !!current
  const filter =
    disk && auth === 'ready' && !busy && (list || names || tasks)
      ? {
          ...(list ? selection : {}),
          collection: page === '收藏' ? 'favorites' : current?.id,
          oldest: reverse,
          video: page === '视频' || (tasks && !ocr.status?.photos),
          query: names ? q.trim() : '',
          timeline: list,
          startMonth: list ? startMonth : undefined,
          ocr:
            tasks && taskFilter !== '全部'
              ? taskFilter === '已完成'
                ? ('complete' as const)
                : ('unfinished' as const)
              : undefined,
        }
      : null
  const catalog = useCatalog(
    filter,
    filter?.collection
      ? generation + '-' + shared.revision
      : filter?.ocr && !ocr.status?.counts?.running && !ocr.status?.counts?.queued
        ? generation + '-' + (ocr.status?.counts?.complete ?? 0)
        : generation,
    lock,
  )
  useEffect(() => {
    if (!disk) return
    if (focus) ocr.watch([focus.item.id])
    else if (!tasks) ocr.watch([])
  }, [focus?.item.id, tasks])
  const all = disk
    ? catalog.items
    : [
        ...personal,
        ...((local?.sources ?? device?.sources)?.flatMap((s) => s.items ?? []) ?? []),
        ...demoItems,
      ].sort((a, b) => a.date.localeCompare(b.date) * (reverse ? 1 : -1))
  const taskItems = tasks
    ? all.filter((m) => {
        if (showcase)
          return (
            taskFilter === '全部' || (taskFilter === '已完成') === simulation!.indexed('onepic.ocr', m.id)
          )
        return disk ? ocr.status?.photos || m.video : m.video && m.origin === 'sample'
      })
    : []
  const visible = disk
    ? all
    : all
        .filter((item) => {
          if (!showcase) return true
          const { kind, from, to, mount } = selection
          return (
            (!kind || kind === (item.video ? 'video' : item.live ? 'live' : 'photo')) &&
            (!from || item.date >= from) &&
            (!to || item.date <= to) &&
            (!mount || simulation!.mountOf(item.id) === mount)
          )
        })
        .filter((item) =>
          page === '视频'
            ? item.video
            : page === '收藏'
              ? favs.includes(item.id)
              : current
                ? current.ids.includes(item.id)
                : true,
        )
  // Disk results already match both the photo and its companion filename.
  const hits: Hit[] =
    page === '超级搜索'
      ? disk
        ? visual
          ? pictures.media.map((item: Media) => ({
              item,
              channel: '画面',
              at: item.atMs == null ? undefined : item.atMs / 1000,
            }))
          : names
            ? all.map((item) => ({ item, channel: '文件名' }))
            : []
        : showcase
          ? all.flatMap((m) => search([m], q, mode, demoFlags(m)))
          : search(all, q, mode, flags)
      : []
  const nameHits = hits.length
  if (lookup && matches.hits.length) {
    const byId = new Map(all.map((item) => [item.id, item]))
    for (const hit of matches.hits) {
      const item = byId.get(hit.mediaId) ?? hit.item
      if (item)
        hits.push({
          item,
          channel: '画面文字',
          scene: {
            at: hit.atMs / 1000,
            text: hit.text.split('\n').find((line) => line.includes(q.trim())) ?? hit.text,
            image: hit.preview,
            tags: '',
          },
        })
    }
  }
  const hitOrder = [...new Map(hits.map((hit) => [hit.item.id, hit.item])).values()]
  const totalVideo = disk ? catalog.videos : visible.filter((m) => m.video).length
  const totalItems = disk ? catalog.total : visible.length
  const reading = disk && (busy || (catalog.waiting && !all.length))
  const totalHits = visual ? hits.length : disk ? catalog.total + hits.length - nameHits : hits.length
  useEffect(() => {
    if (catalog.restarted) setFocus(null)
  }, [catalog.restarted])
  function selectPanel(panel?: TaskPanel) {
    if (showcase && (panel || demoPage() === '插件中心'))
      history.replaceState(
        null,
        '',
        location.pathname + location.search + (panel ? panelLinks[panel] : links.插件中心),
      )
    setCompareTarget(undefined)
    setTaskPanel(panel)
    setTaskFilter('全部')
  }
  function go(next: Page, discover = false, folderTree = false) {
    setAccessUser(undefined)
    if (page === '待整理' && next !== '待整理') filing.selectSource('')
    if (showcase && next === '文件夹管理') resetFolders((v) => v + 1)
    setDrawer(false)
    setJumped(undefined)
    if (disk && (next === '相册' || next === '收藏')) shared.sync()
    setSelection({})
    selectPanel()
    setPluginTab(discover ? '未安装' : '已安装')
    setPage(next)
    if (showcase)
      history.replaceState(
        null,
        '',
        location.pathname + location.search + (folderTree ? '#folder-tree' : links[next]),
      )
    setAlbum('')
    setSortOpen(false)
    setSheet(null)
    if (next !== '超级搜索') {
      setQ('')
      setMode('全部')
    }
    window.scrollTo(0, 0)
  }
  function closeViewer() {
    setFocus(null)
    if (showcase && ['#photo', '#video'].includes(location.hash))
      history.replaceState(null, '', location.pathname + location.search + links[page])
  }
  function open(item: Media, at = 0, order = visible) {
    setMessage('')
    setSlideshow(false)
    setInfo(undefined)
    setFocus({ item, at, order })
  }
  function step(dir: number) {
    if (!focus) return
    const { item, order } = focus
    const index = order.findIndex((candidate) => candidate.id === item.id)
    if (dir > 0 && index === order.length - 1 && catalog.nextCursor) {
      void catalog.load().then((next) => {
        if (!next) {
          setSlideshow(false)
          return
        }
        const seen = new Set(order.map((m) => m.id))
        const extra = next.filter((m) => !seen.has(m.id))
        if (!extra.length) {
          setSlideshow(false)
          return
        }
        setFocus((current) =>
          current === focus ? { item: extra[0], at: 0, order: [...order, ...extra] } : current,
        )
      })
      return
    }
    setFocus({ item: order[(index + dir + order.length) % order.length], at: 0, order })
  }
  async function like(item: Media) {
    if (disk) {
      const result = await shared.select(item)
      if (result && page === '收藏') setFocus(null)
      return
    }
    const value = toggleMedia(favs, item)
    setFavs(value)
    persist('likes', value)
  }
  function changeDemo() {
    setShowDemo(!showDemo)
    persist('showDemo', !showDemo)
    setAlbum('')
  }
  async function putAlbum(name: string) {
    const existing = albums.find((a) => a.name === name)
    const id = focus?.item.id
    const ids = existing?.ids ?? []
    const next = focus ? toggleMedia(ids, focus.item) : []
    const updated = [
      ...albums
        .filter((a) => a.name !== name)
        .map((a) => ({ ...a, ids: a.ids.filter((i) => i !== id && i !== focus?.item.live?.id) })),
      { name, ids: next },
    ]
    setAlbums(updated)
    persist('albums', updated)
    setDraft('')
    setSheet(null)
    toast(!id ? '已创建相册' : next.includes(id) ? '已添加到 ' + name : '已从相册移除')
  }
  function syncLocal(entries: Awaited<ReturnType<typeof files>>) {
    const ids = new Set(entries.map((e) => e.id))
    for (const item of personal) if (!ids.has(item.id)) URL.revokeObjectURL(item.url)
    setPersonal(entries.map((e) => personal.find((i) => i.id === e.id) ?? localItem(e)))
  }
  async function importFiles(list: FileList | null) {
    if (!list?.length || busy) return
    const entries = [...list]
      .filter((f) => formats.split(',').includes(f.type))
      .map((file) => ({ id: crypto.randomUUID(), file }))
    if (!entries.length) {
      toast('请选取支持的照片或视频格式')
      return
    }
    setBusy(true)
    try {
      syncLocal(await files(entries))
      go('图库')
      toast('已导入 ' + entries.length + ' 项' + (list.length > entries.length ? '，已跳过不支持的格式' : ''))
    } catch {
      toast('保存失败，请检查浏览器可用空间与文件权限')
    } finally {
      setBusy(false)
    }
  }
  async function changed(text: string) {
    if (disk && !(await scan())) return
    if (showcase) {
      ocr.refresh()
      ai.refresh()
    }
    toast(showcase ? '演示 · ' + text : text)
  }
  async function remove() {
    if (focus?.item.writable) {
      if (disk) {
        const m = focus.item
        const ok = await filing.run({
          action: 'trash',
          media: m.id,
          version: m.version,
          confirm: 'trash',
          location: m.placement,
        })
        if (ok) {
          setSheet(null)
          setFocus(null)
          await changed('已移入回收站')
        }
        return
      }
      if (await store.remove(focus.item)) {
        setSheet(null)
        setFocus(null)
        await changed('已移入回收站，可在「文件夹管理」恢复')
      }
      return
    }
    if (showcase || !focus || focus.item.origin !== 'browser') return
    try {
      const id = focus.item.id
      syncLocal(await files(id))
      if (favs.includes(id)) like(focus.item)
      const updated = albums.map((a) => ({ ...a, ids: a.ids.filter((i) => i !== id) }))
      setAlbums(updated)
      persist('albums', updated)
      setFocus(null)
      setSheet(null)
      toast('已移除浏览器副本')
    } catch {
      toast('移除失败，请重试')
    }
  }
  const banner = message && (
    <div role="status" className="toast">
      {message}
    </div>
  )
  if (!showcase && auth !== 'ready')
    return (
      <div className="login">
        {banner}
        <p>正在读取目录…</p>
      </div>
    )
  const months = disk ? catalog.months : localMonths(visible)
  function jump(month: string) {
    if (disk) {
      setJumped(month && month !== months?.[0]?.month ? { key: jumpKey, month } : undefined)
      window.scrollTo(0, 0)
    } else document.querySelector('.day[data-month="' + month + '"]')?.scrollIntoView()
  }
  const bookList = page === '相册' && !album
  const gallery = page === '图库' || page === '视频' || page === '收藏' || (page === '相册' && album)
  function enterAlbum(id: string) {
    setAlbum(id)
    window.scrollTo(0, 0)
  }
  const tabs = [...primary, ...(managed ? [['待整理', Inbox] as const] : [])].map(([name, Icon]) => (
    <button key={name} aria-current={page === name ? 'page' : undefined} onClick={() => go(name)}>
      <Icon size={20} />
      {name}
    </button>
  ))
  return (
    <>
      <header data-collapsed={collapsed} className={page === '超级搜索' ? 'searching' : undefined}>
        <div className="brandArea">
          <button
            aria-label="展开导航"
            aria-controls="libraryNav"
            aria-expanded={drawer}
            className="icon mobile"
            onClick={() => setDrawer(true)}
          >
            <Menu />
          </button>
          <button aria-label="One Pic 首页" onClick={() => go('图库')}>
            <Brand />
          </button>
          <button
            className="sideToggle"
            type="button"
            title={toggleLabel}
            aria-label={toggleLabel}
            aria-controls="libraryNav"
            aria-expanded={!collapsed}
            onClick={toggleSidebar}
          >
            {collapsed ? <PanelLeftOpen size={19} /> : <PanelLeftClose size={18} />}
          </button>
        </div>
        <form
          className="searchBar"
          role="search"
          onSubmit={(e) => {
            e.preventDefault()
            go('超级搜索')
          }}
        >
          <Sparkles className="searchMark" size={17} aria-hidden="true" />
          <input
            ref={input}
            aria-label="超级搜索"
            value={q}
            maxLength={disk ? 256 : undefined}
            placeholder={'超级搜索 · ' + (mac ? '文件名' : searchHint)}
            onChange={(e) => {
              setQ(e.target.value)
              if (page !== '超级搜索') go('超级搜索')
            }}
          />
          {q ? (
            <button
              aria-label="清空搜索"
              type="button"
              onClick={() => {
                setQ('')
                input.current?.focus()
              }}
            >
              <X size={18} />
            </button>
          ) : (
            <kbd>{navigator.platform.includes('Mac') ? '⌘ K' : 'Ctrl K'}</kbd>
          )}
        </form>
        <div className="headerActions">
          <button
            className="quickSearch icon"
            title="超级搜索"
            onClick={() => {
              go('超级搜索')
              requestAnimationFrame(() => input.current?.focus())
            }}
          >
            <Search size={19} />
          </button>
          {showcase && (
            <button className="demoBadge" onClick={() => setSheet('settings')} title="查看演示说明和版本">
              演示
            </button>
          )}
          {reader ? null : managed ? (
            <SyncStatus
              ocr={ocr}
              ai={ai}
              state={ocr.status?.sync ?? lastSync}
              busy={busy}
              photos={total - videos}
              videos={videos}
              scan={() => void scan(true)}
              folders={() => go('文件夹管理')}
              discoveries={store.notices}
            />
          ) : mac ? (
            page !== '文件夹管理' && (
              <button className="primary import" onClick={() => go('文件夹管理')} title="管理文件夹">
                <Folder size={18} />
                <span>文件夹</span>
              </button>
            )
          ) : (
            <button className="primary import" onClick={() => setSheet('import')} title="导入">
              <Upload size={18} />
              <span>导入</span>
            </button>
          )}
          <ThemeMenu />
          {disk && (
            <button className="accountButton icon" title="我的账号" onClick={() => setSheet('settings')}>
              <UserRound size={18} />
            </button>
          )}
          {!managed && !mac && (
            <button className="avatar" title="图库设置" onClick={() => setSheet('settings')}>
              <img src={samples.find((m) => m.id === 's12')!.poster} alt="图库设置" />
            </button>
          )}
        </div>
      </header>
      {drawer && <div className="shade" onClick={() => setDrawer(false)} />}
      <aside id="libraryNav" className={'rail ' + (drawer ? 'drawer' : '')}>
        <div className="mobile row">
          <Brand />
          <button aria-label="关闭导航" className="icon" onClick={() => setDrawer(false)}>
            <X />
          </button>
        </div>
        <nav aria-label="全部功能">
          {nav
            .filter(([name]) =>
              reader
                ? ['图库', '视频', '收藏', '相册', '待整理', '超级搜索'].includes(name)
                : managed ||
                  ((!mac || name !== '插件中心') && !['资源监控', '账号管理', '待整理'].includes(name)),
            )
            .map(([name, Icon]) => (
              <div key={name}>
                {(name === '图库' || name === '待整理') && <div className="navDivider" role="separator" />}
                {name === '文件夹管理' && <div className="navLabel">管理</div>}
                <button
                  aria-label={name}
                  aria-current={name === page ? 'page' : undefined}
                  className={name === page ? 'selected' : ''}
                  onClick={() => go(name)}
                >
                  <Icon size={20} strokeWidth={name === page ? 2.15 : 1.8} />
                  <span>{name}</span>
                </button>
              </div>
            ))}
        </nav>
        <div className="sideFoot">
          <button
            className="storage"
            aria-label={showcase ? '演示说明' : disk ? '我的账号' : '图库设置'}
            title={collapsed ? undefined : showcase ? '演示说明' : disk ? '我的账号' : '图库设置'}
            onClick={() => {
              setDrawer(false)
              setSheet('settings')
            }}
          >
            {managed ? <UserRound size={20} /> : <HardDrive size={20} />}
            <div>
              <strong>{disk ? user?.username : showDemo ? '示例图库' : '本机图库'}</strong>
              <small>
                {disk
                  ? reader
                    ? '普通用户'
                    : '超级管理员'
                  : showcase
                    ? '刷新后重置'
                    : mac
                      ? '只读 · 本机'
                      : '本地模式'}
              </small>
            </div>
            <Settings2 size={17} />
          </button>
          <small className="appVersion">
            {mac
              ? 'Mac 预览版'
              : desktop
                ? (document.querySelector('meta[name=desktop]')?.getAttribute('content') === 'win'
                    ? 'Windows '
                    : 'Mac ') + appVersion
                : 'One Pic · v' + appVersion}
          </small>
        </div>
      </aside>
      <div className="pocketNav" role="navigation" aria-label="浏览">
        {tabs}
      </div>
      <main
        className={
          gallery
            ? 'galleryPage' + (months && months.length > 1 ? ' withTimeline' : '')
            : bookList
              ? 'booksPage'
              : page === '待整理'
                ? 'filingPage'
                : ''
        }
      >
        {managed && page === '待整理' && (
          <InboxView
            s={filing}
            paused={!!sheet || drawer || !!focus}
            liked={liked}
            like={like}
            create={() => setSheet('album')}
          />
        )}
        {gallery && months && months.length > 1 && (
          <Timeline months={months} loaded={visible.length} jump={jump} />
        )}
        {gallery && (
          <>
            <div className="heading">
              {album && (
                <button
                  className="icon"
                  title="返回相册"
                  onClick={() => {
                    setAlbum('')
                    setSelection({})
                  }}
                >
                  <ArrowLeft size={21} />
                </button>
              )}
              <h1 className={album ? 'albumTitle' : undefined}>{current?.name || page}</h1>
              {current && managed && <AlbumMode s={filing} id={current.id ?? current.name} />}
              {disk && !reader && current && !filing.albums.some((a) => a.id === current.id) && (
                <button className="icon" title="管理旧相册" onClick={() => setSheet('manage')}>
                  <Ellipsis size={20} />
                </button>
              )}
              <div className="subtle count">
                {reading
                  ? '正在读取…'
                  : page === '视频'
                    ? totalVideo + ' 个视频'
                    : `${totalItems - totalVideo} 张照片 · ${totalVideo} 个视频`}
              </div>
              <div className="controls">
                {current && visible.length > 1 && (
                  <button
                    className="playBook"
                    title="播放影集"
                    onClick={() => {
                      open(visible[0])
                      setInfo(false)
                      setSlideshow(true)
                    }}
                  >
                    <Play size={14} fill="currentColor" />
                    <span>播放影集</span>
                  </button>
                )}
                {managed && (
                  <button
                    className="filterBtn"
                    title="筛选"
                    aria-label="筛选"
                    aria-pressed={filtered}
                    onClick={() => setSheet('filter')}
                  >
                    <SlidersHorizontal size={17} />
                    <span>筛选</span>
                  </button>
                )}
                <button
                  className="sort"
                  aria-expanded={sortOpen}
                  title="排序"
                  onClick={() => setSortOpen(!sortOpen)}
                >
                  <ArrowDownWideNarrow size={17} />
                  <span>{reverse ? '最早在前' : '最新在前'}</span>
                  <ChevronDown size={14} />
                </button>
                {sortOpen && (
                  <>
                    <div className="backdrop" onClick={() => setSortOpen(false)} />
                    <div className="sortMenu">
                      {['最新在前', '最早在前'].map((option, i) => (
                        <button
                          key={option}
                          onClick={() => {
                            setReverse(!!i)
                            setSortOpen(false)
                          }}
                        >
                          {option}
                          {reverse === !!i && <Check size={16} />}
                        </button>
                      ))}
                    </div>
                  </>
                )}
                <div className="seg">
                  {[LayoutGrid, Grid3X3].map((Icon, i) => (
                    <button
                      key={i}
                      title={i ? '紧凑视图' : '舒展视图'}
                      aria-pressed={small === !!i}
                      onClick={() => {
                        setSmall(!!i)
                        persist('small', !!i)
                      }}
                    >
                      <Icon size={17} />
                    </button>
                  ))}
                </div>
              </div>
            </div>
            {startMonth && (
              <button className="jumpBack" onClick={() => jump('')}>
                <ArrowLeft size={15} />
                回到开头 · 当前从{monthName(startMonth)}开始
              </button>
            )}
            {managed && filtered && (
              <ActiveFilters value={selection} folders={store.folders} reset={() => setSelection({})} />
            )}
            {disk && !reader && current?.id && !filing.albums.some((a) => a.id === current.id) && (
              <div className="fileRow">
                <span>旧版相册保留原有记录。加入待整理后可逐项移入目录相册。</span>
                <button
                  className="soft"
                  onClick={() => void filing.run({ action: 'queue', album: current.id })}
                >
                  加入待整理
                </button>
              </div>
            )}
            {managed && filtered && !visible.length && !reading && !catalog.error && (
              <div className="empty">
                <Images />
                <h2>没有符合条件的内容</h2>
                <p>试试扩大日期范围，或清除筛选。</p>
                <button className="soft" onClick={() => setSheet('filter')}>
                  调整筛选
                </button>
              </div>
            )}
            {!filtered && !visible.length && !reading && !catalog.error && (
              <div className="empty">
                <Images />
                <h2>{page === '收藏' ? '还没有收藏' : album ? '相册里还没有内容' : '这里还是空的'}</h2>
                <p>
                  {page === '收藏'
                    ? '点击照片或视频上的爱心即可收藏。收藏仅自己可见，不影响相册。'
                    : album
                      ? reader
                        ? '相册中暂无可见内容。'
                        : '打开照片或视频，点击文件夹图标来添加。'
                      : managed
                        ? reader
                          ? '还没有可见内容，请联系管理员确认文件夹权限。'
                          : hasFolders
                            ? '检查已选文件夹，或点击顶部的已同步。'
                            : '先选择一个目录，并设置原件的访问权限。'
                        : mac
                          ? '请在「文件夹管理」里添加目录或检查磁盘连接。'
                          : '在「文件夹管理」中连接本机目录，或导入本地媒体。'}
                </p>
                {(!reader || page !== '图库') && (
                  <button className="soft" onClick={() => (page !== '图库' ? go('图库') : go('文件夹管理'))}>
                    {page !== '图库' ? '浏览图库' : '选择文件夹'}
                  </button>
                )}
              </div>
            )}
            {group(visible).map(([date, items]) => {
              const p = parts(date),
                where = items.every((m) => m.location === items[0].location) ? items[0].location : null
              return (
                <section className="day" data-month={date.slice(0, 7)} key={date}>
                  <div className="dayBar">
                    <h2>
                      <time dateTime={date}>
                        {p.year} 年 {p.day.replace('月', ' 月 ').replace('日', ' 日')}
                      </time>
                    </h2>
                    <span>{p.week}</span>
                    {where && (
                      <span className="place">
                        <MapPin size={14} />
                        {where}
                      </span>
                    )}
                  </div>
                  <div
                    className={'photos ' + (small ? 'compact' : '') + (items.length >= 9 ? ' composed' : '')}
                  >
                    {items.map((m, i) => (
                      <Tile
                        lead={!small && i === 0 && items.length >= 9}
                        key={m.id + (m.version ?? '')}
                        item={m}
                        saving={shared.saving}
                        liked={liked(m)}
                        like={() => like(m)}
                        open={() => open(m)}
                      />
                    ))}
                  </div>
                </section>
              )
            })}
            {catalog.more}
          </>
        )}
        {bookList && (
          <>
            <div className="heading">
              <h1>相册</h1>
              {(!reader || filing.spaces.length > 0) && (
                <button
                  className="primary right"
                  onClick={() => {
                    setDraft('')
                    setSheet('album')
                  }}
                >
                  <Plus size={17} />
                  新建相册
                </button>
              )}
            </div>
            {disk && (
              <p className="intro">
                {reader
                  ? '只显示你有权查看的相册内容。'
                  : '每项影像只归属一个相册。更换相册会移动原件，收藏仅自己可见。'}
              </p>
            )}
            {disk && !reader && <LegacyCollections store={shared} compact />}
            {books.length > 0 && (
              <AlbumFeature
                books={books}
                media={all}
                oldest={reverse}
                generation={generation + '-' + shared.revision}
                lock={lock}
                open={enterAlbum}
              />
            )}
            <div className="albumGrid">
              {books.map((a) => {
                if (disk)
                  return (
                    <DiskAlbum
                      key={a.id}
                      album={a}
                      oldest={reverse}
                      generation={generation + '-' + shared.revision}
                      lock={lock}
                      open={() => enterAlbum(a.id!)}
                    />
                  )
                const contents = all.filter((m) => a.ids.includes(m.id))
                return (
                  <button className="album" key={a.id ?? a.name} onClick={() => enterAlbum(a.id ?? a.name)}>
                    <span>
                      {contents[0]?.poster ? <Poster url={contents[0].poster} /> : <Folder size={42} />}
                    </span>
                    <h3>{a.name}</h3>
                    {a.context && <small className="albumContext">{a.context}</small>}
                    <small>{contents.length} 项</small>
                  </button>
                )
              })}
            </div>
            {!books.length && (
              <p className="intro">{reader ? '暂无可见相册。' : '新建相册后，打开照片或视频即可添加。'}</p>
            )}
          </>
        )}
        {page === '超级搜索' && (
          <section className="tool">
            <div className="heading">
              <h1>超级搜索</h1>
              {q && !reading && <span className="subtle">{totalHits} 个结果</span>}
            </div>
            {!mac && (
              <div className="filters">
                {modeList
                  .filter((m) => !managed || m !== '画面' || hasVision)
                  .map((m) => (
                    <button
                      key={m}
                      className={mode === m ? 'active' : ''}
                      onClick={() => {
                        setMode(m)
                        input.current?.focus()
                      }}
                    >
                      {m}
                    </button>
                  ))}
              </div>
            )}
            <p className="intro">
              {reader
                ? '只搜索你有权查看的内容。'
                : visual
                  ? '用中英文描述画面，最多展示 24 项。已索引 ' +
                    photoIndex +
                    ' 张照片、' +
                    videoIndex +
                    ' 个视频。' +
                    (ai.clips.status?.installed ? '点击视频跳到最匹配的片段。' : '')
                  : showDemo
                    ? showcase
                      ? '按实测标签、识别文字、地点或文件名匹配。演示页不运行实时语义检索。'
                      : '试试搜索画面内容或视频中的文字。点击片段可直接播放。'
                    : disk && ocr.status?.engine && flags.ocr
                      ? (ocr.status.photos
                          ? '可按文件名、照片或视频中的文字搜索。已识别 '
                          : '可按文件名或视频里的文字搜索。已识别 ') +
                        (ocr.status.counts?.complete ?? 0) +
                        ' / ' +
                        (ocr.status.photos ? mediaCount + ' 项。' : videoCount + ' 个视频。')
                      : disk
                        ? hasVision
                          ? '切换到「画面」可以用中英文描述搜索画面。'
                          : '当前仅支持文件名搜索。请在插件中心查看文字识别设置。'
                        : mac
                          ? '按文件名搜索本机图库中的照片和视频。'
                          : '导入的文件可按文件名搜索。'}
              {personal.length > 0 && showDemo ? ' 个人文件仅支持文件名。' : ''}
            </p>
            {visual && !ai.status?.online && (
              <p role="alert">画面检索暂时离线。已有索引会保留，连接后自动重试。</p>
            )}
            {visual && searchable && (
              <label className="batchAuto searchBreadth">
                <input type="checkbox" checked={broad} onChange={(e) => setBroad(e.target.checked)} />
                放宽画面匹配范围{broad ? '，可能包含无关结果' : ''}
              </label>
            )}
            {!reader && visual && ai.status?.online && !searchable && (
              <button
                className="textBtn"
                onClick={() => {
                  go('插件中心')
                  selectPanel(ai.status?.installed ? 'photo' : 'video')
                }}
              >
                在插件中心建立画面索引
              </button>
            )}
            {pictures.loading && (
              <p className="intro" role="status">
                正在搜索相似画面…
              </p>
            )}
            {pictures.error && <p role="alert">画面检索暂不可用，请检查本地推理服务后重试。</p>}
            {disk && ocr.problem && <p className="intro">{ocr.problem}</p>}
            {!reader &&
              (managed
                ? !flags.ocr || !ocr.status?.engine
                : !flags.scenes || !flags.ocr || !flags.vision) && (
                <button
                  className="textBtn"
                  onClick={() => {
                    go('插件中心', managed && !ocr.status?.engine)
                    if (ocr.status?.engine) selectPanel('text')
                  }}
                >
                  {managed ? '查看文字识别插件' : '部分搜索插件已关闭，查看插件'} <ChevronRight size={15} />
                </button>
              )}
            {!q.trim() && showDemo && (
              <>
                <h2>试试这些搜索</h2>
                <div className="suggestions">
                  {(mode === '文字'
                    ? ['七里滨', '小船', '林中徒步', '江之电', '渔船']
                    : showcase
                      ? ['海边', '咖啡', '山峰', '狗', '日落']
                      : ['海边', '花', '帐篷', '柴犬', '日落']
                  ).map((word) => (
                    <button className="soft" key={word} onClick={() => setQ(word)}>
                      <Search size={15} />
                      {word}
                    </button>
                  ))}
                </div>
              </>
            )}
            {lookup && matches.error && <p className="intro">无法读取识别结果，请稍后重试。</p>}
            {lookup && matches.loading && !hits.length && <p className="intro">正在查询画面文字…</p>}
            {q.trim() &&
              !hits.length &&
              !pictures.loading &&
              !pictures.error &&
              (!visual || searchable) &&
              !reading &&
              !catalog.error &&
              !(lookup && (matches.loading || matches.error)) && (
                <div className="empty">
                  <Search />
                  <h2>{visual ? '已建立的索引中没有匹配画面' : '没有匹配结果'}</h2>
                  <p>
                    {visual && !broad
                      ? '可以放宽匹配范围，或尝试其他描述。'
                      : mac
                        ? '试试文件名中更短的关键词。'
                        : '试试更短的关键词，或切换搜索范围。'}
                  </p>
                </div>
              )}
            <div className="results">
              {hits.map(({ item, scene, channel, at }) => (
                <button
                  key={item.id + '-' + scene?.at}
                  className="result"
                  onClick={() => open(item, scene?.at ?? at, hitOrder)}
                >
                  <div className="resultPic">
                    {scene || item.poster ? <Poster url={scene?.image ?? item.poster!} /> : <Film />}
                    {item.video && (
                      <span className="duration">
                        <Play fill="white" size={12} />
                        {scene
                          ? time(scene.at)
                          : at != null
                            ? time(at)
                            : item.seconds
                              ? time(item.seconds)
                              : '视频'}
                      </span>
                    )}
                  </div>
                  <h3>{scene && demoFlags(item).ocr ? scene.text : item.title}</h3>
                  <small>
                    {channel} · {scene ? item.title : item.date}
                  </small>
                </button>
              ))}
            </div>
            {catalog.more}
            {lookup && matches.more}
          </section>
        )}
        {managed && !reader && page === '账号管理' && (
          <Accounts
            store={store}
            lock={lock}
            access={(id) => {
              go('文件夹管理')
              setAccessUser(id)
            }}
          />
        )}
        {mac && page === '文件夹管理' && device && <MacFolders store={device} gallery={() => go('图库')} />}
        {!showcase && page === '文件夹管理' && local && (
          <LocalFolders local={local} gallery={() => go('图库')} importFiles={() => setSheet('import')} />
        )}
        {page === '文件夹管理' &&
          managed &&
          !reader &&
          (accessUser !== undefined ? (
            <FolderAccess
              store={store}
              lock={lock}
              initial={accessUser}
              close={() => setAccessUser(undefined)}
              accounts={() => go('账号管理')}
            />
          ) : (
            <FolderPicker
              key={folderVisit}
              onTreeSave={(metadataOnly) => {
                filing.rulesChanged()
                if (!showcase && !metadataOnly) void scan()
              }}
              demoActions={{
                access: () => {
                  setAccessUser('')
                  window.scrollTo(0, 0)
                },
                scanning: busy,
                scan: () => void scan(true),
                organize: (source) => {
                  filing.selectSource(source)
                  go('待整理')
                },
              }}
              store={store}
              done={async (text) => {
                setSheet(null)
                setSelection({})
                go('图库')
                await changed(text)
              }}
            >
              <FilingLocations s={filing} />
              <div className="tool folderExtras">
                <ScanSchedule ocr={ocr} />
                <Trash store={store} changed={changed} />
              </div>
            </FolderPicker>
          ))}
        {managed && !reader && page === '资源监控' && (
          <section className="tool">
            <div className="heading">
              <h1>资源监控</h1>
              {showcase && <span className="chip">模拟数据</span>}
            </div>
            <Resources ocr={ocr} folders={() => go('文件夹管理')} />
          </section>
        )}
        {!reader && page === '插件中心' && (
          <Plugins
            tab={pluginTab}
            choose={(tab, panel) => {
              setPluginTab(tab)
              selectPanel(panel)
            }}
            ai={ai}
            items={demoItems}
            queues={
              managed
                ? {
                    open: (item, items) => open(item, 0, items),
                    photos: total - videos,
                    videos,
                    ocr,
                    store,
                    panel: taskPanel,
                    compareTarget,
                    clearTarget: () => setCompareTarget(undefined),
                    select: selectPanel,
                    search: () => {
                      go('超级搜索')
                      setMode('画面')
                    },
                  }
                : undefined
            }
            flags={flags}
            toggle={(k) => {
              const next = { ...flags, [k]: !flags[k] }
              setFlags(next)
              persist('flags', next)
            }}
          >
            <Tasks
              store={managed ? store : undefined}
              focused={!!focus}
              mediaCount={managed ? (ocr.status?.photos ? total : videos) : undefined}
              onFilter={setTaskFilter}
              ocr={managed ? ocr : undefined}
              enabled={managed || (flags.ocr && flags.scenes)}
              items={taskItems}
              plugins={() => go('插件中心', true)}
              open={(m) => open(m, 0, taskItems)}
            />
            {catalog.more}
          </Plugins>
        )}
      </main>
      {focus && (
        <Viewer
          info={info ?? (focus.item.video || window.matchMedia('(min-width:861px)').matches)}
          setInfo={(on) => {
            setSlideshow(false)
            setInfo(on)
          }}
          order={focus.order}
          select={(item) => {
            setSlideshow(false)
            setFocus({ ...focus, item, at: 0 })
          }}
          slideshow={slideshow && !sheet}
          pause={() => setSlideshow(false)}
          advance={() => step(1)}
          compare={
            reader
              ? undefined
              : (exact) => {
                  const item = focus.item
                  setFocus(null)
                  go('插件中心')
                  selectPanel('duplicates')
                  setCompareTarget({ item, exact })
                }
          }
          related={(item) => {
            // Keep the current browsing context, even when the match is outside this album.
            const order = focus.order.filter((m) => m.id !== item.id)
            if (!order.some((m) => m.id === focus.item.id)) order.push(focus.item)
            order.splice(order.findIndex((m) => m.id === focus.item.id) + 1, 0, item)
            setFocus({ item, at: 0, order })
          }}
          ocr={disk || showcase ? ocr : undefined}
          key={focus.item.id + focus.item.version}
          item={focus.item}
          at={focus.at}
          flags={flags}
          saving={shared.saving}
          liked={liked(focus.item)}
          like={() => like(focus.item)}
          album={
            reader && !focus.item.canFile
              ? undefined
              : () => {
                  setSlideshow(false)
                  setDraft('')
                  setSheet('album')
                }
          }
          canStep={focus.order.length > 1}
          step={(dir) => {
            setSlideshow(false)
            step(dir)
          }}
          close={closeViewer}
          remove={() => setSheet('delete')}
        />
      )}
      {sheet && (
        <Modal
          title={
            {
              settings: showcase ? 'One Pic · v' + appVersion + ' 演示说明' : disk ? '我的账号' : '图库设置',
              filter: '筛选图库',
              manage: '管理相册',
              import: '导入到浏览器',
              album: focus ? '移入相册' : '新建相册',
              delete: focus?.item.writable ? '移入回收站？' : '移除导入副本',
            }[sheet]
          }
          close={() => {
            if (!store.saving) setSheet(null)
          }}
        >
          {sheet === 'filter' && managed && (
            <GalleryFilters
              value={selection}
              videos={page === '视频'}
              folders={store.folders}
              apply={(value) => {
                setSelection(value)
                setSheet(null)
                window.scrollTo(0, 0)
              }}
            />
          )}
          {sheet === 'manage' && disk && current && (
            <AlbumSettings
              store={shared}
              album={current}
              done={(text, removed) => {
                setSheet(null)
                if (removed) {
                  setAlbum('')
                  setSelection({})
                }
                toast(text)
              }}
            />
          )}
          {sheet === 'settings' && showcase && (
            <div className="note">
              <ShieldCheck size={19} />
              <span>
                这里只展示合成素材。插件详情来自本地 CPU
                实测快照，切换插件不会重新推理。任务、账号和资源用量为模拟，不连接 NAS。刷新后重置。
              </span>
            </div>
          )}
          {sheet === 'settings' && !showcase && user && <MyAccount user={user} />}
          {sheet === 'settings' && showcase && (
            <div className="suggestions">
              <button
                className="soft"
                onClick={() => {
                  go('插件中心')
                  selectPanel('duplicates')
                }}
              >
                查看照片查重
              </button>
              <button className="soft" onClick={() => go('资源监控')}>
                查看资源监控
              </button>
              <button className="soft" onClick={() => location.reload()}>
                重置演示
              </button>
            </div>
          )}
          {mac && sheet === 'settings' && (
            <>
              <div className="lineRow">
                <ShieldCheck size={20} />
                <div>
                  <h3>本机只读图库</h3>
                  <p>启动时自动读取已授权的文件夹。媒体按文件修改日期排列，收藏与相册仅保存在此 Mac 上。</p>
                </div>
              </div>
              <button className="soft" onClick={() => go('文件夹管理')}>
                管理文件夹
              </button>
            </>
          )}
          {sheet === 'settings' && !showcase && !disk && !mac && (
            <>
              <div className="lineRow">
                <div>
                  <h3>显示示例图库</h3>
                  <p>18 项合成旅行素材与预设分析结果</p>
                </div>
                <Switch label="显示示例图库" on={showDemo} set={changeDemo} />
              </div>
              <div className="lineRow">
                <ShieldCheck size={20} />
                <div>
                  <h3>仅本机处理</h3>
                  <p>照片和视频不会发送到其他设备</p>
                </div>
              </div>
            </>
          )}
          {!mac && !showcase && sheet === 'import' && (
            <>
              <StorageNote />
              {local?.supported && (
                <button className="textBtn" onClick={() => go('文件夹管理')}>
                  只读关联本机文件夹
                </button>
              )}
              <label
                className="drop"
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault()
                  void importFiles(e.dataTransfer.files)
                }}
              >
                <Upload size={27} />
                <strong>{busy ? '正在导入…' : '选择文件或拖放到这里'}</strong>
                <small>照片或视频 · 支持多选</small>
                <input
                  aria-label="选择媒体"
                  disabled={busy}
                  type="file"
                  accept={formats}
                  multiple
                  onChange={(e) => importFiles(e.target.files)}
                />
              </label>
            </>
          )}
          {sheet === 'album' && managed && (
            <AlbumPanel
              s={filing}
              item={focus?.item}
              done={() => {
                setSheet(null)
                setFocus(null)
              }}
            />
          )}
          {sheet === 'album' && !managed && (
            <>
              {focus &&
                albums.map((a) => (
                  <button
                    key={a.name}
                    className="lineRow full"
                    disabled={shared.saving}
                    onClick={() => putAlbum(a.name)}
                  >
                    <Folder size={19} />
                    {a.name}
                    {(disk ? shared.contains(focus.item, a.id) : containsMedia(a.ids, focus.item)) && (
                      <Check size={18} />
                    )}
                  </button>
                ))}
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  const name = draft.trim()
                  if (!name) return
                  if ((disk || mac ? albums : [...albums, ...demoAlbums]).some((a) => a.name === name)) {
                    toast('相册已存在')
                    return
                  }
                  putAlbum(name)
                }}
              >
                <input
                  autoFocus
                  className="field"
                  maxLength={50}
                  required
                  placeholder="新相册名称"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                />
                <button className="primary" disabled={!draft.trim() || shared.saving}>
                  {focus ? '新建并添加' : '创建'}
                </button>
              </form>
            </>
          )}
          {sheet === 'delete' && focus?.item.writable && (
            <>
              <div className="note">
                {focus.item.folder} / {focus.item.relativeName ?? focus.item.title}
              </div>
              <p>
                {showcase
                  ? '只影响本次演示，刷新后重置。'
                  : '原件将从目录移入回收站，其他应用将无法从原位置读取。已识别的文字和处理进度会清除。'}
              </p>
              <div className="folderButtons">
                <button className="soft" disabled={store.saving} onClick={() => setSheet(null)}>
                  取消
                </button>
                <button className="soft danger" disabled={store.saving} onClick={remove}>
                  确认移入回收站
                </button>
              </div>
            </>
          )}
          {!showcase && sheet === 'delete' && focus?.item.origin === 'browser' && (
            <>
              <p>将从本浏览器移除「{focus?.item.title}」及相关收藏和相册记录，原文件不受影响。</p>
              <button className="soft danger" onClick={remove}>
                确认移除
              </button>
            </>
          )}
        </Modal>
      )}
      {banner}
    </>
  )
}
createRoot(document.getElementById('root')!).render(
  <ThemeProvider>
    {mac ? (
      <MacApp />
    ) : !showcase && disk ? (
      <AccountGate brand={<Brand />}>{(user) => <App key={user.id} user={user} />}</AccountGate>
    ) : showcase ? (
      <App />
    ) : (
      <BrowserApp />
    )}
  </ThemeProvider>,
)
