import { useMemo, type ReactNode } from 'react'
import {
  ArrowDownWideNarrow,
  ArrowLeft,
  Check,
  ChevronDown,
  Ellipsis,
  Grid3X3,
  Images,
  LayoutGrid,
  MapPin,
  Play,
  SlidersHorizontal,
} from 'lucide-react'
import { AlbumMode, type useFiling } from '../Filing'
import { ActiveFilters, type Selection } from '../GalleryFilters'
import type { FolderInfo } from '../Folders'
import { mac, parts, type Album, type Media } from '../library'
import { monthName } from '../Timeline'
import { Tile } from './Tile'

function groupByDate(items: Media[]) {
  const m = new Map<string, Media[]>()
  for (const item of items) {
    if (!m.has(item.date)) m.set(item.date, [])
    m.get(item.date)!.push(item)
  }
  return [...m]
}

type Props = {
  page: string
  album: string
  current?: Album
  disk: boolean
  managed: boolean
  reader: boolean
  hasFolders: boolean
  filing: ReturnType<typeof useFiling>
  folders: FolderInfo[]
  visible: Media[]
  reading: boolean
  catalogError: boolean
  totalItems: number
  totalVideo: number
  filtered: boolean
  selection: Selection
  startMonth?: string
  reverse: boolean
  sortOpen: boolean
  small: boolean
  saving: boolean
  liked: (m: Media) => boolean
  like: (m: Media) => void
  open: (m: Media) => void
  onBackAlbum: () => void
  onManageLegacy: () => void
  onSlideshow: () => void
  onOpenFilter: () => void
  onResetFilter: () => void
  onJump: (month: string) => void
  onToggleSort: () => void
  onSetReverse: (reverse: boolean) => void
  onSetSmall: (small: boolean) => void
  onNavigateEmpty: () => void
  catalogMore: ReactNode
}

export function GalleryGrid({
  page,
  album,
  current,
  disk,
  managed,
  reader,
  hasFolders,
  filing,
  folders,
  visible,
  reading,
  catalogError,
  totalItems,
  totalVideo,
  filtered,
  selection,
  startMonth,
  reverse,
  sortOpen,
  small,
  saving,
  liked,
  like,
  open,
  onBackAlbum,
  onManageLegacy,
  onSlideshow,
  onOpenFilter,
  onResetFilter,
  onJump,
  onToggleSort,
  onSetReverse,
  onSetSmall,
  onNavigateEmpty,
  catalogMore,
}: Props) {
  const days = useMemo(() => groupByDate(visible), [visible])
  const isLegacyAlbum =
    disk && !reader && !!current?.id && !filing.albums.some((a) => a.id === current.id)

  return (
    <>
      <div className="heading">
        {album && (
          <button className="icon" title="返回相册" onClick={onBackAlbum}>
            <ArrowLeft size={21} />
          </button>
        )}
        <h1 className={album ? 'albumTitle' : undefined}>{current?.name || page}</h1>
        {current && managed && <AlbumMode s={filing} id={current.id ?? current.name} />}
        {isLegacyAlbum && (
          <button className="icon" title="管理旧相册" onClick={onManageLegacy}>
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
            <button className="playBook" title="播放影集" onClick={onSlideshow}>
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
              onClick={onOpenFilter}
            >
              <SlidersHorizontal size={17} />
              <span>筛选</span>
            </button>
          )}
          <button className="sort" aria-expanded={sortOpen} title="排序" onClick={onToggleSort}>
            <ArrowDownWideNarrow size={17} />
            <span>{reverse ? '最早在前' : '最新在前'}</span>
            <ChevronDown size={14} />
          </button>
          {sortOpen && (
            <>
              <div className="backdrop" onClick={onToggleSort} />
              <div className="sortMenu">
                {['最新在前', '最早在前'].map((option, i) => (
                  <button
                    key={option}
                    onClick={() => {
                      onSetReverse(!!i)
                      onToggleSort()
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
                onClick={() => onSetSmall(!!i)}
              >
                <Icon size={17} />
              </button>
            ))}
          </div>
        </div>
      </div>
      {startMonth && (
        <button className="jumpBack" onClick={() => onJump('')}>
          <ArrowLeft size={15} />
          回到开头 · 当前从{monthName(startMonth)}开始
        </button>
      )}
      {managed && filtered && <ActiveFilters value={selection} folders={folders} reset={onResetFilter} />}
      {isLegacyAlbum && (
        <div className="fileRow">
          <span>旧版相册保留原有记录。加入待整理后可逐项移入目录相册。</span>
          <button className="soft" onClick={() => void filing.run({ action: 'queue', album: current!.id })}>
            加入待整理
          </button>
        </div>
      )}
      {managed && filtered && !visible.length && !reading && !catalogError && (
        <div className="empty">
          <Images />
          <h2>没有符合条件的内容</h2>
          <p>试试扩大日期范围，或清除筛选。</p>
          <button className="soft" onClick={onOpenFilter}>
            调整筛选
          </button>
        </div>
      )}
      {!filtered && !visible.length && !reading && !catalogError && (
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
            <button className="soft" onClick={onNavigateEmpty}>
              {page !== '图库' ? '浏览图库' : '选择文件夹'}
            </button>
          )}
        </div>
      )}
      {days.map(([date, items]) => {
        const p = parts(date)
        const where = items.every((m) => m.location === items[0].location) ? items[0].location : null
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
                  saving={saving}
                  liked={liked(m)}
                  like={() => like(m)}
                  open={() => open(m)}
                />
              ))}
            </div>
          </section>
        )
      })}
      {catalogMore}
    </>
  )
}
