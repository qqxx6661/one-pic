import { useState } from 'react'
import { ArrowUpRight, ChevronLeft, ChevronRight, Folder } from 'lucide-react'
import { useCatalog } from './Catalog'
import { Poster } from './Previews'
import { showcase, type Album, type Media } from './library'

// Request only the current cover on the NAS. Never use a hidden or filtered member as art.
export function AlbumFeature({
  books,
  media,
  oldest,
  generation,
  lock,
  open,
}: {
  books: Album[]
  media: Media[]
  oldest: boolean
  generation: string
  lock: () => void
  open: (id: string) => void
}) {
  const [selected, choose] = useState(0)
  const index = selected % books.length
  const book = books[index]
  const remote = showcase ? undefined : book.id
  const result = useCatalog(remote ? { collection: remote, limit: 1, oldest } : null, generation, lock)
  const items = remote ? result.items : media.filter((m) => book.ids.includes(m.id))
  const cover = items.find((m) => m.origin === 'sample' && m.id === 's4') ?? items[0]
  const total = remote ? result.total : items.length
  const videos = remote ? result.videos : items.filter((m) => m.video).length
  const show = () => open(book.id ?? book.name)
  const number = (v: number) => String(v).padStart(2, '0')
  return (
    <section className="albumFeature" aria-label="相册封面">
      <div className="featureText">
        <div className="featureIndex">
          <i /> {book.context || cover?.location || '我的相册'}{' '}
          {cover && <time>{cover.date.replaceAll('-', '.')}</time>}
        </div>
        <button className="featureName" onClick={show}>
          {book.name}
        </button>
        <span>
          {result.error
            ? '暂时无法读取'
            : remote && !cover && result.waiting
              ? '正在读取…'
              : total
                ? total - videos + ' 张照片　·　' + videos + ' 个视频'
                : '空相册'}
        </span>
        <div className="featureNav">
          <button className="enterBook" onClick={show}>
            打开相册 <ArrowUpRight size={17} />
          </button>
          {books.length > 1 && (
            <>
              <button title="上一本" onClick={() => choose((index + books.length - 1) % books.length)}>
                <ChevronLeft size={16} />
              </button>
              <em>
                {number(index + 1)}　/　{number(books.length)}
              </em>
              <button title="下一本" onClick={() => choose((index + 1) % books.length)}>
                <ChevronRight size={16} />
              </button>
            </>
          )}
        </div>
      </div>
      <button className="featureCover" aria-label={'打开相册 ' + book.name} onClick={show}>
        {cover?.poster ? (
          <Poster key={cover.id} url={cover.origin === 'sample' && !cover.video ? cover.url : cover.poster} />
        ) : (
          <Folder size={46} />
        )}
      </button>
    </section>
  )
}
