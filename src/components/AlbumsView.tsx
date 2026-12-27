import { Folder, Plus } from 'lucide-react'
import { AlbumFeature } from '../AlbumFeature'
import { DiskAlbum } from '../Catalog'
import { LegacyCollections, type useCollections } from '../Collections'
import { Poster } from '../Previews'
import { showcase, type Album, type Media } from '../library'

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
  onCreate: () => void
  enterAlbum: (id: string) => void
}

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
  onCreate,
  enterAlbum,
}: Props) {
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
      {books.length > 0 && (
        <AlbumFeature
          books={books}
          media={all}
          oldest={reverse}
          generation={generation}
          lock={lock}
          open={enterAlbum}
        />
      )}
      <div className="albumGrid">
        {books.map((a) => {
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
      {!books.length && (
        <p className="intro">{reader ? '暂无可见相册。' : '新建相册后，打开照片或视频即可添加。'}</p>
      )}
    </>
  )
}
