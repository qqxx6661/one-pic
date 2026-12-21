import React, { useState, useRef, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Sun,
  Moon,
  Monitor,
  Search,
  Heart,
  Play,
  Images,
  Clapperboard,
  Album,
  Copy,
  ChevronLeft,
  ChevronRight,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  LayoutGrid,
  X,
  MapPin,
  ScanText,
  ScanEye,
  Maximize2,
  Minimize2,
  ArrowDownWideNarrow,
  ArrowUpWideNarrow,
  Trash2,
  RotateCcw,
  Image,
  Grid2X2,
  PanelRight,
  CheckCircle2,
  MoveRight,
  Pause,
  SwatchBook,
} from 'lucide-react'
import { measured } from '../src/demo-results.ts'
import { samples, time } from '../src/library.ts'
import './style.css'
const collections = [
  {
    title: '镰仓的夏天',
    name: 'Kamakura',
    place: '日本 · 镰仓',
    date: '2026 年 6 月 14 日',
    dateShort: '2026.06.14',
    ids: [0, 4, 2, 1, 3, 5, 6, 8, 7],
    cover: 4,
  },
  {
    title: '山间徒步',
    name: 'Dolomites',
    place: '意大利 · 多洛米蒂',
    date: '2025 年 9 月 8 日',
    dateShort: '2025.09.08',
    ids: [9, 10, 11, 12, 13, 14, 15, 17, 16],
    cover: 9,
  },
  {
    title: '分享与备份',
    name: 'Keepsakes',
    place: '本地副本',
    date: '2025 年 3 月 10 日',
    dateShort: '2025.03.10',
    ids: ['0-small', '1-small', '6-copy', '10-copy'],
    cover: 6,
  },
]
const media = collections.flatMap((group, gi) =>
  group.ids.map((n) => {
    const id = 's' + n,
      key = id.split('-')[0],
      original = samples.find((m) => m.id === key)
    const file = window.media[id] ?? window.media[key]
    return {
      ...original,
      ...file,
      id,
      gi,
      group,
      poster: file.poster || file.src,
      title: original.title + (id.includes('-') ? (id.endsWith('copy') ? ' · 副本' : ' · 小图') : ''),
      ...measured[id],
    }
  }),
)
const lookup = (id) => media.find((m) => m.id === id)
const pic = (n) => lookup('s' + n).poster
const zero = (n) => String(n).padStart(2, '0')
const size = (m) => (m.bytes / 1024).toFixed(1) + ' KB'
const number = (items) => {
  const v = items.filter((m) => m.video).length
  return (
    [items.length - v > 0 && items.length - v + ' 张照片', v > 0 && v + ' 段视频']
      .filter(Boolean)
      .join(' · ') || '0 项'
  )
}
const styles = ['海盐', '旅刊', '暗房']
const modes = [
  ['自动', Monitor],
  ['日间', Sun],
  ['夜间', Moon],
]
const navigation = [
  ['图库', Images],
  ['相册', Album],
  ['视频', Clapperboard],
  ['收藏', Heart],
  ['查重', Copy],
]
function Icon({ name: Glyph, title, onClick, on = false, extra = '', ...attrs }) {
  return (
    <button
      className={'icon ' + extra}
      aria-label={title}
      title={title}
      aria-pressed={on}
      onClick={onClick}
      {...attrs}
    >
      <Glyph size={18} />
    </button>
  )
}
function Mark() {
  return (
    <svg className="mark" width="33" height="33" viewBox="0 0 34 34" fill="none" aria-hidden="true">
      <path d="M17 1C8 1 1 8 1 17c0 3 1 6 2.4 8.4L17 12V1Z" fill="currentColor" />
      <path d="M1 28 17 16 26.8 31A17 17 0 0 1 1 28Z" fill="currentColor" />
      <path d="m20 14 9 15A17 17 0 0 0 20 1v13Z" fill="currentColor" opacity=".5" />
      <circle cx="25" cy="10" r="4.5" fill="var(--paper)" />
    </svg>
  )
}
function App() {
  const [style, styleSet] = useState(0),
    [mode, modeSet] = useState(0)
  const [view, viewSet] = useState('图库'),
    [book, bookSet] = useState(null),
    [filter, filterSet] = useState('全部'),
    [sort, sortSet] = useState(false)
  const [query, querySet] = useState(''),
    [fav, favSet] = useState(['s4', 's6', 's9', 's10', 's15']),
    [zoom, zoomSet] = useState(0)
  const [inspect, inspectSet] = useState(null),
    [selected, select] = useState('s1'),
    [expanded, expand] = useState(false),
    [showInfo, infoSet] = useState(true)
  const [comparison, compareSet] = useState(null),
    [hidden, hide] = useState([]),
    [marked, mark] = useState(null),
    [playing, play] = useState(false)
  const [hero, heroSet] = useState(0),
    [menu, menuSet] = useState(false)
  const search = useRef(null),
    video = useRef(null),
    strip = useRef(null)
  const [system, systemSet] = useState(matchMedia('(prefers-color-scheme:dark)').matches)
  const dark = mode === 2 || (mode === 0 && system)
  const all = media.filter((m) => !hidden.includes(m.id))
  const available = all.filter(
    (m) =>
      (book === null || book === m.gi) &&
      (view !== '视频' || m.video) &&
      (view !== '收藏' || fav.includes(m.id)) &&
      (filter === '全部' || m.video === (filter === '视频')),
  )
  const results = available.filter((m) =>
    [m.title, m.group.title, m.group.place, ...m.text.map((h) => h[1]), ...m.labels.flatMap((h) => h[1])]
      .join(' ')
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  )
  if (sort) results.reverse()
  const groups = collections
    .map((g, i) => ({ ...g, gi: i, items: results.filter((m) => m.gi === i) }))
    .filter((g) => g.items.length)
  if (sort) groups.reverse()
  const desk = style === 2 && view !== '相册' && view !== '查重' && view !== '回收站'
  const active = lookup(inspect) || (desk ? results.find((m) => m.id === selected) || results[0] : null)
  const pairs = all.filter((m) => !m.id.includes('-') && m.related.some(([id]) => !hidden.includes('s' + id)))
  const compare = lookup(comparison),
    match = compare && lookup('s' + compare.related[0]?.[0])
  const story = groups.find((g) => g.gi === hero) || groups[0]
  const cover = story && (story.items.find((m) => m.id === 's' + story.cover) || story.items[0])
  const title = query
    ? '搜索结果'
    : book !== null
      ? collections[book].title
      : view === '图库'
        ? '所有影像'
        : view
  function go(v, g = null) {
    viewSet(v)
    bookSet(g)
    filterSet('全部')
    sortSet(false)
    querySet('')
    inspectSet(null)
    compareSet(null)
    play(false)
    menuSet(false)
    expand(false)
    window.scrollTo(0, 0)
  }
  function switchStyle(i) {
    styleSet(i)
    expand(false)
    infoSet(true)
    zoomSet(0)
    play(false)
    window.scrollTo(0, 0)
  }
  function like(m) {
    favSet((prev) => (prev.includes(m.id) ? prev.filter((id) => id !== m.id) : [...prev, m.id]))
  }
  function show(m) {
    select(m.id)
    inspectSet(desk && results.includes(m) ? null : m.id)
    infoSet(true)
    expand(false)
  }
  function close() {
    if (marked) mark(null)
    else if (comparison) compareSet(null)
    else if (expanded) expand(false)
    else if (inspect) {
      inspectSet(null)
      play(false)
    } else if (query) querySet('')
    else if (menu) menuSet(false)
  }
  const order =
    playing && active
      ? results.filter((x) => x.gi === active.gi)
      : active && !results.includes(active)
        ? [active, ...results]
        : results
  function shift(n) {
    if (!active) return
    const i = order.indexOf(active)
    const next = order[(i + n + order.length) % order.length]
    if (next) {
      select(next.id)
      if (inspect) inspectSet(next.id)
    }
  }
  function review(m) {
    compareSet(m.id)
    play(false)
  }
  useEffect(() => {
    const mq = matchMedia('(prefers-color-scheme:dark)'),
      listener = () => systemSet(mq.matches)
    mq.addEventListener('change', listener)
    return () => mq.removeEventListener('change', listener)
  }, [])
  useEffect(() => {
    const key = (e) => {
      if (e.key === 'Escape') close()
      if (e.target.tagName === 'INPUT' || comparison) return
      if (e.key === 'ArrowLeft') shift(-1)
      if (e.key === 'ArrowRight') shift(1)
      if (e.key === '/' && !inspect) {
        e.preventDefault()
        search.current?.focus()
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  useEffect(() => {
    if (!playing || !inspect) return
    const timer = setTimeout(() => shift(1), 4000)
    return () => clearTimeout(timer)
  }, [playing, inspect])
  useEffect(() => {
    strip.current?.querySelector('.chosen')?.scrollIntoView({ block: 'nearest', inline: 'center' })
    document.querySelector('.metadata')?.scrollTo(0, 0)
  }, [active?.id, style, inspect])
  useEffect(() => {
    document.body.style.overflow = inspect || comparison ? 'hidden' : ''
  }, [inspect, comparison])
  const nav = (
    <>
      {navigation.map(([v, Glyph]) => (
        <button
          key={v}
          aria-label={v}
          title={v}
          className={'navitem ' + (view === v && book === null ? 'on' : '')}
          onClick={() => go(v)}
        >
          <Glyph size={18} />
          <span>{v}</span>
          {v === '查重' && !!pairs.length && <em>{pairs.length}</em>}
        </button>
      ))}
    </>
  )
  const brand = (
    <button className="brand" onClick={() => go('图库')}>
      <Mark />
      <b>One Pic</b>
    </button>
  )
  const field = (
    <div className="field">
      <Search size={17} />
      <input
        ref={search}
        value={query}
        placeholder="搜索画面、文字或地点"
        onChange={(e) => querySet(e.target.value)}
        aria-label="搜索照片视频"
      />
      {query ? <Icon name={X} title="清空搜索" onClick={() => querySet('')} /> : <kbd>/</kbd>}
    </div>
  )
  const profile = (
    <button className="profile" title="图库信息" onClick={() => menuSet(!menu)}>
      <img src={pic(12)} alt="我的图库" />
    </button>
  )
  const recycle = (
    <button className="navitem bin" onClick={() => go('回收站')} aria-label="回收站" title="回收站">
      <Trash2 size={17} />
      <span>回收站</span>
      {hidden.length > 0 && <em>{hidden.length}</em>}
    </button>
  )
  const tabs = (
    <div className="tabs">
      {['全部', '照片', '视频'].map((t) => (
        <button key={t} className={filter === t ? 'on' : ''} onClick={() => filterSet(t)}>
          {t}
        </button>
      ))}
    </div>
  )
  const tools = (
    <div className="tools">
      {view !== '视频' && tabs}
      <i />
      <Icon name={zoom ? Grid2X2 : LayoutGrid} title="切换网格密度" onClick={() => zoomSet(zoom ? 0 : 1)} />
      <Icon
        name={sort ? ArrowUpWideNarrow : ArrowDownWideNarrow}
        title="切换时间顺序"
        onClick={() => sortSet(!sort)}
      />
    </div>
  )
  function tile(m, i) {
    return (
      <article key={m.id} className="tile">
        <button className="frame" onClick={() => show(m)} aria-label={'打开' + m.title}>
          <img src={m.poster} alt={m.title} />
          {m.video && (
            <span className="duration">
              <Play size={10} fill="currentColor" />
              0:16
            </span>
          )}
        </button>
        <button
          className={'heart ' + (fav.includes(m.id) ? 'liked' : '')}
          title="切换收藏"
          aria-label={'收藏' + m.title}
          onClick={() => like(m)}
        >
          <Heart size={16} fill={fav.includes(m.id) ? 'currentColor' : 'none'} />
        </button>
        {style === 1 && (
          <div className="caption">
            <i>{zero(i + 1)}</i>
            {m.title}
            <ArrowUpRight size={13} />
          </div>
        )}
      </article>
    )
  }
  const collectionView = (
    <div className="books">
      {groups.map((g) => (
        <button key={g.gi} onClick={() => go('图库', g.gi)}>
          <img src={(g.items.find((m) => m.id === 's' + g.cover) || g.items[0]).poster} />
          <strong>
            {g.title} <ChevronRight size={17} />
          </strong>
          <small>{number(g.items)}</small>
        </button>
      ))}
    </div>
  )
  const empty = (
    <div className="noresult">
      <Image size={36} />
      <h2>{view === '回收站' ? '回收站为空' : '没有符合条件的影像'}</h2>
      <button className="action" onClick={() => go('图库')}>
        回到图库
      </button>
    </div>
  )
  function openVideo(at) {
    if (video.current) {
      video.current.currentTime = at
      video.current.play().catch(() => {})
    }
  }
  function details(m) {
    const found = m.related.filter(([n]) => !hidden.includes('s' + n))
    return (
      <aside className="metadata" key={m.id}>
        <div className="metaTop">
          <span>影像信息</span>
          <Icon name={Heart} title="切换收藏" on={fav.includes(m.id)} onClick={() => like(m)} />
        </div>
        <h2>{m.title}</h2>
        <p className="location">
          {m.group.dateShort}　{m.video ? 'MP4' : 'WebP'}　{size(m)}
        </p>
        <p className="location">
          <MapPin size={14} />
          {m.group.place}
        </p>
        <div className="source">
          <span />
          本地模型实测 · 结果快照
        </div>
        <section>
          <h3>
            <ScanText />
            画面文字<small>增强 OCR</small>
          </h3>
          {!m.text.length && <p>未识别到文字</p>}
          {m.text.map(([at, line]) =>
            m.video ? (
              <button className="line" key={at} onClick={() => openVideo(at)}>
                <time>{time(at)}</time>
                {line}
              </button>
            ) : (
              <div key={at} className="ocr">
                {line}
              </div>
            ),
          )}
        </section>
        <section>
          <h3>
            <ScanEye />
            画面检索<small>候选标签</small>
          </h3>
          {m.labels.map(([at, values]) => {
            const tags = values.length ? (
              <span className="tags">
                {values.map((t) => (
                  <b key={t}>{t}</b>
                ))}
              </span>
            ) : (
              <span className="quiet">暂无可靠匹配</span>
            )
            return m.video ? (
              <button key={at} className="line" onClick={() => openVideo(at)}>
                <time>{time(at)}</time>
                {tags}
              </button>
            ) : (
              <div key={at}>{tags}</div>
            )
          })}
        </section>
        {!m.video && (
          <section>
            <h3>
              <Copy />
              重复与相似照片<small>{found.length} 张</small>
            </h3>
            {found.length ? (
              <>
                {found.map(([n, exact]) => (
                  <button className="relative" key={n} onClick={() => show(lookup('s' + n))}>
                    <img src={lookup('s' + n).poster} />
                    <span>
                      {lookup('s' + n).title}
                      <small>{exact ? '完全重复' : '画面相似'}</small>
                    </span>
                    <ChevronRight size={16} />
                  </button>
                ))}
                <button className="action review" onClick={() => review(m)}>
                  前往本组查重 <MoveRight size={17} />
                </button>
              </>
            ) : (
              <p>未发现相似照片</p>
            )}
          </section>
        )}
      </aside>
    )
  }
  function workspace(m, overlay) {
    return (
      <section
        className={
          'workspace ' +
          (overlay ? 'overlay ' : '') +
          (expanded ? 'large ' : '') +
          (showInfo ? 'withInfo' : '')
        }
        role={overlay ? 'dialog' : undefined}
      >
        <div className="viewHead">
          {overlay && (
            <Icon
              name={ArrowLeft}
              title="返回图库"
              onClick={() => {
                expand(false)
                inspectSet(null)
                play(false)
              }}
            />
          )}
          <strong>{m.title}</strong>
          <span className="sequence">
            {zero(order.indexOf(m) + 1)} / {zero(order.length)}
          </span>
          <div className="spacer" />
          {playing && <Icon name={Pause} title="暂停轮播" onClick={() => play(false)} />}
          <Icon name={expanded ? Minimize2 : Maximize2} title="沉浸查看" onClick={() => expand(!expanded)} />
          <Icon name={PanelRight} title="影像信息" on={showInfo} onClick={() => infoSet(!showInfo)} />
        </div>
        <div className="stage">
          <button className="turn prev" title="上一张" onClick={() => shift(-1)}>
            <ChevronLeft />
          </button>
          {m.video ? (
            <video key={m.id} src={m.src} ref={video} poster={m.poster} controls muted playsInline autoPlay />
          ) : (
            <img src={m.src} alt={m.title} onDoubleClick={() => expand(!expanded)} />
          )}
          <button className="turn next" title="下一张" onClick={() => shift(1)}>
            <ChevronRight />
          </button>
        </div>
        <div className="filmstrip" ref={strip}>
          {order.map((x) => (
            <button
              key={x.id}
              aria-label={x.title}
              className={x.id === m.id ? 'chosen' : ''}
              onClick={() => {
                play(false)
                select(x.id)
                if (overlay) inspectSet(x.id)
              }}
            >
              <img src={x.poster} />
              {x.video && <Play fill="white" size={11} />}
            </button>
          ))}
        </div>
        {showInfo && !expanded && details(m)}
      </section>
    )
  }
  function compareView() {
    return (
      <div className="compareOverlay" role="dialog">
        <section className="comparison">
          <div className="row">
            <span className="eyebrow">
              <Copy size={15} />
              重复与相似照片
            </span>
            <div className="spacer" />
            <Icon name={X} title="退出查重" onClick={() => compareSet(null)} />
          </div>
          <h2>{compare.related[0][1] ? '完全重复' : '画面相似'}</h2>
          <p>
            {compare.related[0][1]
              ? '两份文件内容完全一致。'
              : '画面接近，原图大小或画面文字可能不同。请核对后选择。'}
          </p>
          <div className="pair">
            {[compare, match].map((m, i) => (
              <article key={m.id}>
                <img src={m.src} />
                <strong>{m.title}</strong>
                <small>
                  {size(m)} · {m.group.title}
                </small>
                <button className="remove" onClick={() => mark(m)}>
                  <Trash2 size={15} />
                  移入回收站
                </button>
              </article>
            ))}
          </div>
          <p className="fine">本地演示仅模拟清理，刷新即恢复。不会修改任何原件。</p>
          {marked && (
            <div className="confirm">
              <div>
                <h3>将「{marked.title}」移入回收站？</h3>
                <p>这是一次模拟操作，可随时撤销。</p>
                <div className="row">
                  <button onClick={() => mark(null)}>取消</button>
                  <button
                    className="action"
                    onClick={() => {
                      hide([...hidden, marked.id])
                      if (inspect === marked.id) inspectSet(null)
                      select(marked.id === compare.id ? match.id : compare.id)
                      mark(null)
                      compareSet(null)
                    }}
                  >
                    确认移入
                  </button>
                </div>
              </div>
            </div>
          )}
        </section>
      </div>
    )
  }
  const other = ['查重', '回收站', '相册'].includes(view)
  const section = (
    <div className="ordinary">
      <div className="titleline">
        <h1>{title}</h1>
        {view === '查重' && <span>{pairs.length} 组</span>}
      </div>
      {view === '相册'
        ? groups.length
          ? collectionView
          : empty
        : view === '回收站'
          ? hidden.length
            ? hidden.map((id) => (
                <button className="pairLink" key={id} onClick={() => hide(hidden.filter((h) => h !== id))}>
                  <img src={lookup(id).poster} />
                  {lookup(id).title}
                  <div className="spacer" />
                  <RotateCcw size={16} />
                  恢复
                </button>
              ))
            : empty
          : pairs.length
            ? pairs.map((m) => (
                <button className="pairLink" key={m.id} onClick={() => review(m)}>
                  <img src={m.poster} />
                  <img src={lookup('s' + m.related[0][0]).poster} />
                  <span>
                    {m.title}
                    <small>{m.related[0][1] ? '完全重复' : '画面相似'}</small>
                  </span>
                  <div className="spacer" />
                  查看本组
                  <ChevronRight size={16} />
                </button>
              ))
            : empty}
    </div>
  )
  const grid = (
    <>
      {!groups.length
        ? empty
        : groups.map((g) => (
            <section className="group" key={g.gi} id={'day' + g.gi}>
              <div className="groupTitle">
                <h2>{style === 0 ? g.date : g.title}</h2>
                <span>
                  {style === 0 ? (
                    <>
                      <MapPin size={13} />
                      {g.place}
                    </>
                  ) : (
                    g.dateShort
                  )}
                </span>
                <div className="spacer" />
                <small>{g.items.length} 项</small>
              </div>
              <div className={'grid ' + (zoom ? 'tight' : '')}>{g.items.map(tile)}</div>
            </section>
          ))}
    </>
  )
  const heroVisible = style === 1 && cover && view === '图库' && !query && filter === '全部'
  const journal = heroVisible && (
    <section className="story">
      <div className="copy">
        <div className="eyebrow">
          <span className="red" />
          {story.place}　 /　 {story.dateShort}
        </div>
        <h1>{story.title}</h1>
        <i>{story.name}</i>
        <button
          className="storyPlay"
          onClick={() => {
            show(cover)
            play(true)
          }}
        >
          <span>
            <Play size={14} fill="currentColor" />
          </span>
          播放影集
        </button>
        {groups.length > 1 && (
          <div className="storyStep">
            <Icon
              name={ChevronLeft}
              title="上一本"
              onClick={() => heroSet(groups[(groups.indexOf(story) - 1 + groups.length) % groups.length].gi)}
            />
            <span>
              {zero(groups.indexOf(story) + 1)} <b>/</b> {zero(groups.length)}
            </span>
            <Icon
              name={ChevronRight}
              title="下一本"
              onClick={() => heroSet(groups[(groups.indexOf(story) + 1) % groups.length].gi)}
            />
          </div>
        )}
      </div>
      <button className="storyImage" aria-label="打开封面" onClick={() => show(cover)}>
        <img src={cover.poster} />
        <span>
          {number(story.items)} <ArrowUpRight size={16} />
        </span>
      </button>
    </section>
  )
  const library = (
    <div className="library">
      {journal}
      <div className="titleline">
        <div>
          <h1>{title}</h1>
          <p>{number(results)}</p>
        </div>
        {tools}
      </div>
      {grid}
      {style === 0 && groups.length > 1 && (
        <div className="rail">
          {groups.map((g) => (
            <a
              key={g.gi}
              href={'#day' + g.gi}
              onClick={(e) => {
                e.preventDefault()
                document.getElementById('day' + g.gi)?.scrollIntoView()
              }}
              title={g.date}
            >
              {g.gi === 2 ? '03' : g.gi === 1 ? '2025' : '2026'}
              <b />
            </a>
          ))}
        </div>
      )}
    </div>
  )
  return (
    <div className={'app s' + style + (dark ? ' dark' : ' light') + (desk ? ' desk' : '')}>
      <div className="toolbar">
        <div className="label">
          <SwatchBook size={16} />
          设计预览
        </div>
        <div className="variants">
          {styles.map((s, i) => (
            <button key={s} aria-pressed={style === i} onClick={() => switchStyle(i)}>
              <b>{'ABC'[i]}</b>
              {s}
            </button>
          ))}
        </div>
        <div className="modes">
          {modes.map(([s, Glyph], i) => (
            <button
              key={s}
              aria-label={s === '自动' ? '跟随系统' : s}
              title={s === '自动' ? '跟随系统' : s}
              aria-pressed={mode === i}
              onClick={() => modeSet(i)}
            >
              <Glyph size={15} />
              <span>{s}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="shell">
        <nav>
          {brand}
          <div className="links">{nav}</div>
          {style === 0 && (
            <div className="asideBooks">
              <h4>我的相册</h4>
              {collections.map((g, i) => (
                <button key={g.name} onClick={() => go('图库', i)} className={book === i ? 'on' : ''}>
                  <img src={pic(g.cover)} />
                  {g.title}
                </button>
              ))}
            </div>
          )}
          <div className="spacer" />
          {recycle}
          {style !== 0 && profile}
          {style === 0 && (
            <div className="owner">
              {profile}
              <span>
                我的图库<small>仅本地演示</small>
              </span>
            </div>
          )}
        </nav>
        <main>
          <header>
            {style === 2 && (
              <strong>
                {title} <span>{results.length}</span>
              </strong>
            )}
            {style === 1 && brand}
            {style === 1 && <div className="links">{nav}</div>}
            {!['查重', '回收站'].includes(view) && field}
            {style !== 1 && <div className="spacer" />}
            {style === 0 && (
              <div className="sync">
                <CheckCircle2 size={15} />
                本地图库
              </div>
            )}
            {style === 1 && recycle}
            {profile}
            {style === 2 && desk && tools}
          </header>
          {other ? section : desk ? (inspect ? null : active ? workspace(active, false) : empty) : library}
        </main>
      </div>
      <div className="bottomNav">{nav}</div>
      {menu && (
        <div className="compareOverlay" onClick={() => menuSet(false)}>
          <section className="comparison about">
            <h2>本地设计预览</h2>
            <p>
              22 项合成素材。插件结果由 One Pic 0.17 的增强 OCR、SigLIP
              和照片查重实际运行得到。此文件离线回放结果，操作刷新后重置。
            </p>
            {hidden.length > 0 && recycle}
            <button className="action">知道了</button>
          </section>
        </div>
      )}
      {inspect && workspace(lookup(inspect), true)}
      {comparison && match && compareView()}
      {!!hidden.length && !comparison && view !== '回收站' && (
        <div className="toast">
          已模拟移入 {hidden.length} 项 <button onClick={() => hide(hidden.slice(0, -1))}>撤销</button>
        </div>
      )}
    </div>
  )
}
createRoot(document.getElementById('root')).render(<App />)
