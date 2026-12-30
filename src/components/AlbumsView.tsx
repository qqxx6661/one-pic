import { useMemo, useState } from 'react'
import { ArrowLeft, ArrowUpDown, Folder, FolderTree, LayoutGrid, Plus, Search, X } from 'lucide-react'
import { AlbumFeature } from '../AlbumFeature'
import { AlbumGroupCard, DiskAlbum } from '../Catalog'
import { LegacyCollections, type useCollections } from '../Collections'
import { Poster } from '../Previews'
import { read, save, showcase, type Album, type Media } from '../library'

type Props = {
  disk: boolean
  reader: boolean
  canCreate: boolean
  books: Album[]
  all: Media[]
  reverse: boolean
  generation: string
  shared: ReturnType<typeof useCollections>
  lock: () => void
  activeGroup?: string
  onSelectGroup?: (group: string) => void
  onCreate: () => void
  enterAlbum: (id: string) => void
}

type AlbumGroup = { id: string; title: string; members: Album[] }
type TopEntry =
  | { kind: 'group'; key: string; sortKey: string; group: AlbumGroup }
  | { kind: 'album'; key: string; sortKey: string; album: Album }

const compareText = (a: string, b: string) => a.localeCompare(b, 'zh-CN', { numeric: true })

export function AlbumsView({
  disk,
  reader,
  canCreate,
  books,
  all,
  reverse,
  generation,
  shared,
  lock,
  activeGroup = '',
  onSelectGroup,
  onCreate,
  enterAlbum,
}: Props) {
  const [query, setQuery] = useState('')
  const [grouped, setGrouped] = useState(() => (showcase ? true : read('albums-grouped', true)))
  const [order, setOrder] = useState<'desc' | 'asc'>(() =>
    showcase ? 'desc' : read<'desc' | 'asc'>('albums-order', 'desc'),
  )

  const groupsByMount = useMemo(() => {
    const map = new Map<string, AlbumGroup>()
    for (const book of books) {
      if (!book.mount || !book.group) continue
      let g = map.get(book.mount)
      if (!g) {
        g = { id: book.mount, title: book.group, members: [] }
        map.set(book.mount, g)
      }
      g.members.push(book)
    }
    for (const g of map.values()) {
      g.members.sort((a, b) => {
        const aRoot = !a.relative
        const bRoot = !b.relative
        if (aRoot !== bRoot) return aRoot ? -1 : 1
        return compareText(a.name, b.name)
      })
    }
    return map
  }, [books])

  const multiGroups = useMemo(
    () => new Map([...groupsByMount.entries()].filter(([, g]) => g.members.length >= 2)),
    [groupsByMount],
  )
  const hasGroups = !showcase && disk && multiGroups.size > 0
  const currentGroup = hasGroups && activeGroup ? multiGroups.get(activeGroup) : undefined
  const trimmed = query.trim()
  const lower = trimmed.toLowerCase()
  const dir = order === 'desc' ? -1 : 1

  const sortedBooks = useMemo(() => {
    if (showcase) return books
    return [...books].sort((a, b) => compareText(a.name, b.name) * dir)
  }, [books, dir])

  const filteredBooks = useMemo(() => {
    if (!lower) return sortedBooks
    return sortedBooks.filter(
      (a) =>
        a.name.toLowerCase().includes(lower) ||
        (a.group ? a.group.toLowerCase().includes(lower) : false),
    )
  }, [sortedBooks, lower])

  const topEntries = useMemo<TopEntry[]>(() => {
    if (!hasGroups || !grouped || lower) return []
    const entries: TopEntry[] = []
    const handled = new Set<string>()
    for (const book of books) {
      if (book.mount && multiGroups.has(book.mount)) {
        if (handled.has(book.mount)) continue
        handled.add(book.mount)
        const group = multiGroups.get(book.mount)!
        entries.push({ kind: 'group', key: 'g:' + group.id, sortKey: group.title, group })
      } else {
        entries.push({ kind: 'album', key: book.id ?? book.name, sortKey: book.name, album: book })
      }
    }
    entries.sort((a, b) => compareText(a.sortKey, b.sortKey) * dir)
    return entries
  }, [books, hasGroups, grouped, lower, multiGroups, dir])

  function toggleGrouped(next: boolean) {
    setGrouped(next)
    if (!showcase) save('albums-grouped', next)
    if (!next && activeGroup) onSelectGroup?.('')
  }

  function toggleOrder() {
    const next = order === 'desc' ? 'asc' : 'desc'
    setOrder(next)
    if (!showcase) save('albums-order', next)
  }

  if (currentGroup && !lower) {
    return (
      <>
        <div className="heading albumGroupHeader">
          <button
            className="soft albumGroupBack"
            onClick={() => onSelectGroup?.('')}
          >
            <ArrowLeft size={16} />
            全部相册
          </button>
          <h1>{currentGroup.title}</h1>
          <span className="albumGroupCount">{currentGroup.members.length} 个相册</span>
        </div>
        <p className="intro">
          该主文件夹包含 {currentGroup.members.length} 个子文件夹相册，点开任一项即可浏览照片和视频。
        </p>
        <div className="albumGrid">
          {currentGroup.members.map((a) => (
            <DiskAlbum
              key={a.id}
              album={a}
              oldest={reverse}
              generation={generation}
              lock={lock}
              open={() => enterAlbum(a.id!)}
            />
          ))}
        </div>
      </>
    )
  }

  return (
    <>
      <div className="heading">
        <h1>相册</h1>
        {canCreate && (
          <button className="primary right" onClick={onCreate}>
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
      {!showcase && disk && !reader && <LegacyCollections store={shared} compact />}
      {!lower && sortedBooks.length > 0 && (
        <AlbumFeature
          books={sortedBooks}
          media={all}
          oldest={reverse}
          generation={generation}
          lock={lock}
          open={enterAlbum}
        />
      )}
      {!showcase && books.length > 1 && (
        <div className="albumToolbar">
          <label className="albumSearch">
            <Search size={15} />
            <input
              type="search"
              placeholder="搜索相册或主文件夹"
              aria-label="搜索相册"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {query && (
              <button
                type="button"
                className="albumSearchClear"
                aria-label="清除搜索"
                onClick={() => setQuery('')}
              >
                <X size={14} />
              </button>
            )}
          </label>
          <div className="albumControls">
            {hasGroups && (
              <div className="albumViewSwitch" role="group" aria-label="相册展示方式">
                <button
                  type="button"
                  aria-pressed={grouped}
                  onClick={() => toggleGrouped(true)}
                >
                  <FolderTree size={14} />
                  按文件夹分组
                </button>
                <button
                  type="button"
                  aria-pressed={!grouped}
                  onClick={() => toggleGrouped(false)}
                >
                  <LayoutGrid size={14} />
                  全部平铺
                </button>
              </div>
            )}
            <button
              type="button"
              className="soft albumOrderBtn"
              onClick={toggleOrder}
              title="切换相册排序方向"
            >
              <ArrowUpDown size={14} />
              {order === 'desc' ? '名称倒序' : '名称正序'}
            </button>
          </div>
        </div>
      )}
      {hasGroups && grouped && !lower ? (
        <div className="albumGrid">
          {topEntries.map((entry) =>
            entry.kind === 'group' ? (
              <AlbumGroupCard
                key={entry.key}
                title={entry.group.title}
                members={entry.group.members}
                oldest={reverse}
                generation={generation}
                lock={lock}
                open={() => onSelectGroup?.(entry.group.id)}
              />
            ) : (
              <DiskAlbum
                key={entry.key}
                album={entry.album}
                oldest={reverse}
                generation={generation}
                lock={lock}
                open={() => enterAlbum(entry.album.id!)}
              />
            ),
          )}
        </div>
      ) : (
        <div className="albumGrid">
          {filteredBooks.map((a) => {
            if (!showcase && disk)
              return (
                <DiskAlbum
                  key={a.id}
                  album={a}
                  oldest={reverse}
                  generation={generation}
                  lock={lock}
                  open={() => enterAlbum(a.id!)}
                />
              )
            const contents = all.filter((m) => a.ids.includes(m.id))
            return (
              <button className="album" key={a.id ?? a.name} onClick={() => enterAlbum(a.id ?? a.name)}>
                <span>{contents[0]?.poster ? <Poster url={contents[0].poster} /> : <Folder size={42} />}</span>
                <h3>{a.name}</h3>
                {a.context && <small className="albumContext">{a.context}</small>}
                <small>{contents.length} 项</small>
              </button>
            )
          })}
        </div>
      )}
      {lower && !filteredBooks.length && (
        <p className="intro">没有找到匹配「{trimmed}」的相册。</p>
      )}
      {!books.length && (
        <p className="intro">{reader ? '暂无可见相册。' : '新建相册后，打开照片或视频即可添加。'}</p>
      )}
    </>
  )
}
