import type { ReactNode } from 'react'
import { ChevronRight, Film, Folder, Play, Search } from 'lucide-react'
import { mac, modeList, showcase, time, type Album, type Features, type Hit, type Media, type Mode } from '../library'
import { Poster } from '../Previews'

export type AlbumMatch = {
  album: Album
  count?: number
  cover?: string
}

type Props = {
  disk: boolean
  managed: boolean
  reader: boolean
  showDemo: boolean
  hasVision: boolean
  visual: boolean
  searchable: boolean
  broad: boolean
  setBroad: (value: boolean) => void
  q: string
  setQ: (value: string) => void
  mode: Mode
  setMode: (mode: Mode) => void
  focusInput: () => void
  reading: boolean
  totalHits: number
  photoIndex: number
  videoIndex: number
  videoInstalled: boolean
  aiOnline: boolean
  ocrEngine?: string | null
  ocrPhotos?: boolean
  ocrComplete: number
  ocrProblem?: string
  mediaCount: number
  videoCount: number
  personalCount: number
  flags: Features
  picturesLoading: boolean
  picturesError?: string | false
  lookup: boolean
  matchesLoading: boolean
  matchesError: boolean
  catalogError: boolean
  hits: Hit[]
  hitOrder: Media[]
  matchedAlbums?: AlbumMatch[]
  openAlbum?: (album: Album) => void
  demoFlags: (item: Media) => Features
  open: (item: Media, at?: number, order?: Media[]) => void
  openVisionSetup: () => void
  openTextPlugin: () => void
  catalogMore: ReactNode
  matchesMore: ReactNode
}

export function SearchView({
  disk,
  managed,
  reader,
  showDemo,
  hasVision,
  visual,
  searchable,
  broad,
  setBroad,
  q,
  setQ,
  mode,
  setMode,
  focusInput,
  reading,
  totalHits,
  photoIndex,
  videoIndex,
  videoInstalled,
  aiOnline,
  ocrEngine,
  ocrPhotos,
  ocrComplete,
  ocrProblem,
  mediaCount,
  videoCount,
  personalCount,
  flags,
  picturesLoading,
  picturesError,
  lookup,
  matchesLoading,
  matchesError,
  catalogError,
  hits,
  hitOrder,
  matchedAlbums = [],
  openAlbum,
  demoFlags,
  open,
  openVisionSetup,
  openTextPlugin,
  catalogMore,
  matchesMore,
}: Props) {
  return (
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
                  focusInput()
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
              (videoInstalled ? '点击视频跳到最匹配的片段。' : '')
            : showDemo
              ? showcase
                ? '按实测标签、识别文字、地点或文件名匹配。演示页不运行实时语义检索。'
                : '试试搜索画面内容或视频中的文字。点击片段可直接播放。'
              : disk && ocrEngine && flags.ocr
                ? (ocrPhotos
                    ? '可按文件名、照片或视频中的文字搜索。已识别 '
                    : '可按文件名或视频里的文字搜索。已识别 ') +
                  ocrComplete +
                  ' / ' +
                  (ocrPhotos ? mediaCount + ' 项。' : videoCount + ' 个视频。')
                : disk
                  ? hasVision
                    ? '切换到「画面」可以用中英文描述搜索画面。'
                    : '当前仅支持文件名搜索。请在插件中心查看文字识别设置。'
                  : mac
                    ? '按文件名搜索本机图库中的照片和视频。'
                    : '导入的文件可按文件名搜索。'}
        {personalCount > 0 && showDemo ? ' 个人文件仅支持文件名。' : ''}
      </p>
      {visual && !aiOnline && <p role="alert">画面检索暂时离线。已有索引会保留，连接后自动重试。</p>}
      {visual && searchable && (
        <label className="batchAuto searchBreadth">
          <input type="checkbox" checked={broad} onChange={(e) => setBroad(e.target.checked)} />
          放宽画面匹配范围{broad ? '，可能包含无关结果' : ''}
        </label>
      )}
      {!reader && visual && aiOnline && !searchable && (
        <button className="textBtn" onClick={openVisionSetup}>
          在插件中心建立画面索引
        </button>
      )}
      {picturesLoading && (
        <p className="intro" role="status">
          正在搜索相似画面…（首次加载模型约需数秒）
        </p>
      )}
      {picturesError && (
        <p role="alert">
          {typeof picturesError === 'string' ? picturesError : '画面检索暂不可用，请检查本地推理服务后重试。'}
        </p>
      )}
      {disk && ocrProblem && <p className="intro">{ocrProblem}</p>}
      {!reader &&
        (managed ? !flags.ocr || !ocrEngine : !flags.scenes || !flags.ocr || !flags.vision) && (
          <button className="textBtn" onClick={openTextPlugin}>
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
      {lookup && matchesError && <p className="intro">无法读取识别结果，请稍后重试。</p>}
      {lookup && matchesLoading && !hits.length && <p className="intro">正在查询画面文字…</p>}
      {q.trim() &&
        !hits.length &&
        !matchedAlbums.length &&
        !picturesLoading &&
        !picturesError &&
        (!visual || searchable) &&
        !reading &&
        !catalogError &&
        !(lookup && (matchesLoading || matchesError)) && (
          <div className="empty">
            <Search />
            <h2>
              {visual
                ? '已建立的索引中没有匹配画面'
                : mode === '相册'
                  ? '没有名称匹配的相册'
                  : '没有匹配结果'}
            </h2>
            <p>
              {visual && !broad
                ? '可以放宽匹配范围，或尝试其他描述。'
                : mode === '相册'
                  ? '试试相册名中的部分关键词，例如年份或地点。'
                  : mac
                    ? '试试文件名中更短的关键词。'
                    : '试试更短的关键词，或切换搜索范围。'}
            </p>
          </div>
        )}
      {matchedAlbums.length > 0 && openAlbum && (
        <section className="searchAlbums" aria-label="匹配的相册">
          <h2 className="searchSectionTitle">相册（{matchedAlbums.length} 本）</h2>
          <div className="searchAlbumGrid">
            {matchedAlbums.map(({ album, count, cover }) => (
              <button
                key={album.id ?? album.name}
                type="button"
                className="searchAlbumCard"
                onClick={() => openAlbum(album)}
              >
                <div className="searchAlbumCover">
                  {cover ? <Poster url={cover} alt={album.name} /> : <Folder size={22} />}
                </div>
                <div className="searchAlbumMeta">
                  <strong title={album.name}>{album.name}</strong>
                  <small>
                    {count !== undefined
                      ? (album.group ? album.group + ' · ' : '') + count + ' 项'
                      : album.relative || album.group || '点击打开相册'}
                  </small>
                </div>
              </button>
            ))}
          </div>
        </section>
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
      {catalogMore}
      {lookup && matchesMore}
    </section>
  )
}
