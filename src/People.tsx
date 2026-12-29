import { useCallback, useEffect, useState } from 'react'
import {
  ArrowLeft,
  Check,
  Eye,
  EyeOff,
  Merge,
  PencilLine,
  RefreshCw,
  ScanFace,
  Scissors,
  Users,
} from 'lucide-react'
import { operation } from './operations'
import type { Media } from './library'
import { Poster } from './Previews'
import './people.css'

export type PersonSummary = {
  id: number
  name: string
  hidden: boolean
  photoCount: number
  faceCount: number
  cover: {
    faceId: number
    mediaId: string
    poster: string
    box: [number, number, number, number]
  } | null
}

type PeopleResponse = {
  installed: boolean
  people: PersonSummary[]
  summary: { named: number; unnamed: number; hidden: number; totalFaces: number }
}

type PersonMediaEntry = {
  faceId: number
  box: [number, number, number, number]
  score: number
  duplicateInPhoto: boolean
  item: Media
}

export function FaceAvatar({
  poster,
  box,
  size = 84,
  alt = '',
}: {
  poster?: string
  box?: [number, number, number, number]
  size?: number
  alt?: string
}) {
  const [dims, setDims] = useState<{ w: number; h: number }>()
  if (!poster || !box) {
    return (
      <span className="faceAvatar empty" style={{ width: size, height: size }}>
        <ScanFace size={Math.round(size * 0.45)} />
      </span>
    )
  }
  const [x, y, bw, bh] = box
  let style: React.CSSProperties = { width: '100%', height: '100%', objectFit: 'cover' }
  if (dims && dims.w > 0 && dims.h > 0) {
    const fx = x * dims.w
    const fy = y * dims.h
    const fw = Math.max(1, bw * dims.w)
    const fh = Math.max(1, bh * dims.h)
    const cx = fx + fw / 2
    const cy = fy + fh * 0.46
    // Frame the face with ~45% head/chin breathing room in a square crop.
    const crop = Math.max(fw, fh) * 1.9
    const scale = size / Math.min(Math.max(crop, 24), Math.min(dims.w, dims.h))
    const dispW = dims.w * scale
    const dispH = dims.h * scale
    const left = Math.min(0, Math.max(size - dispW, size / 2 - cx * scale))
    const top = Math.min(0, Math.max(size - dispH, size / 2 - cy * scale))
    style = {
      position: 'absolute',
      width: dispW,
      height: dispH,
      left,
      top,
      maxWidth: 'none',
    }
  }
  return (
    <span className="faceAvatar" style={{ width: size, height: size }}>
      <img
        loading="lazy"
        decoding="async"
        src={poster}
        alt={alt}
        style={style}
        onLoad={(e) => {
          const img = e.currentTarget
          if (img.naturalWidth && img.naturalHeight) {
            setDims({ w: img.naturalWidth, h: img.naturalHeight })
          }
        }}
      />
    </span>
  )
}

export function PeoplePanel({
  open,
  selectedPersonId,
  onSelectPerson,
  onOpenFullPage,
  compact = false,
}: {
  open: (item: Media, items: Media[]) => void
  selectedPersonId?: number
  onSelectPerson?: (id?: number) => void
  onOpenFullPage?: (personId?: number) => void
  compact?: boolean
}) {
  const [filter, setFilter] = useState<'visible' | 'named' | 'unnamed' | 'hidden'>('visible')
  const [query, setQuery] = useState('')
  const [data, setData] = useState<PeopleResponse>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')

  const [mergeMode, setMergeMode] = useState(false)
  const [mergeIds, setMergeIds] = useState<number[]>([])

  const [internalPerson, setInternalPerson] = useState<number>()
  const activeId = selectedPersonId ?? internalPerson
  const selectPerson = (id?: number) => {
    if (onSelectPerson) onSelectPerson(id)
    else setInternalPerson(id)
  }

  const [personEntries, setPersonEntries] = useState<PersonMediaEntry[]>([])
  const [personMeta, setPersonMeta] = useState<{ id: number; name: string; hidden: boolean }>()
  const [personNext, setPersonNext] = useState<number | null>(null)
  const [personLoading, setPersonLoading] = useState(false)
  const [editingName, setEditingName] = useState(false)
  const [draftName, setDraftName] = useState('')
  const [mergeTarget, setMergeTarget] = useState('')
  const [splitMode, setSplitMode] = useState(false)
  const [splitFaceIds, setSplitFaceIds] = useState<number[]>([])

  const loadPeople = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const hidden = filter === 'hidden' ? 'hidden' : 'visible'
      const res = await operation('faces/people', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hidden, query }),
      })
      if (!res.ok) throw Error()
      const next: PeopleResponse = await res.json()
      setData(next)
    } catch {
      setError('无法读取人物列表，请稍后重试。')
    } finally {
      setLoading(false)
    }
  }, [filter, query])

  useEffect(() => {
    void loadPeople()
  }, [loadPeople])

  const loadPersonMedia = useCallback(async (personId: number, offset = 0) => {
    setPersonLoading(true)
    setError('')
    try {
      const res = await operation('faces/media', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ personId, offset, limit: 60 }),
      })
      if (!res.ok) throw Error()
      const next = await res.json()
      setPersonMeta(next.person)
      setDraftName(next.person.name)
      setPersonNext(next.next)
      setPersonEntries((old) => (offset ? [...old, ...next.entries] : next.entries))
    } catch {
      setError('无法读取该人物的照片，可能已被合并或无权限访问。')
    } finally {
      setPersonLoading(false)
    }
  }, [])

  useEffect(() => {
    if (activeId) {
      setEditingName(false)
      setSplitMode(false)
      setSplitFaceIds([])
      setMergeTarget('')
      void loadPersonMedia(activeId, 0)
    } else {
      setPersonMeta(undefined)
      setPersonEntries([])
    }
  }, [activeId, loadPersonMedia])

  async function manage(body: object, message: string, after?: () => void) {
    if (busy) return
    setBusy(true)
    setError('')
    setStatus('')
    try {
      const res = await operation('faces/manage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!res.ok) throw Error()
      setStatus(message)
      after?.()
      await loadPeople()
    } catch {
      setError('操作未完成，请稍后重试。')
    } finally {
      setBusy(false)
    }
  }

  const allPeople = data?.people ?? []
  const shownPeople = allPeople.filter((p) =>
    filter === 'named' ? !!p.name : filter === 'unnamed' ? !p.name : true,
  )

  if (compact) {
    const top = allPeople.slice(0, 8)
    return (
      <div className="peopleCompact">
        {data && (
          <div className="peopleCompactHead">
            <small>
              已识别 {data.summary.totalFaces} 张人脸 · 已命名 {data.summary.named} 位 · 未命名{' '}
              {data.summary.unnamed} 组{data.summary.hidden ? ` · 已隐藏 ${data.summary.hidden}` : ''}
            </small>
            {onOpenFullPage && (
              <button className="textBtn" onClick={() => onOpenFullPage()}>
                打开人物页
              </button>
            )}
          </div>
        )}
        {top.length > 0 && (
          <div className="peopleStrip">
            {top.map((p) => (
              <button
                key={p.id}
                className="personChip"
                onClick={() => (onOpenFullPage ? onOpenFullPage(p.id) : selectPerson(p.id))}
              >
                <FaceAvatar poster={p.cover?.poster} box={p.cover?.box} size={52} alt={p.name || '未命名人物'} />
                <span>{p.name || `未命名 #${p.id}`}</span>
                <small>{p.photoCount} 张</small>
              </button>
            ))}
          </div>
        )}
        {!loading && !top.length && (
          <p className="peopleEmpty">尚未检测到人脸。点击下方「补齐未处理」即可开始识别图库中的照片。</p>
        )}
      </div>
    )
  }

  if (activeId && personMeta) {
    const uniqueItems = personEntries.filter((e) => !e.duplicateInPhoto).map((e) => e.item)
    const activeSummary = allPeople.find((p) => p.id === activeId)
    const mergeCandidates = allPeople.filter((p) => p.id !== activeId && !p.hidden)
    return (
      <section className="peoplePage">
        <div className="peopleNav">
          <button className="soft" onClick={() => selectPerson(undefined)}>
            <ArrowLeft size={16} />
            全部人物
          </button>
          <div className="peopleNavActions">
            <button
              className={splitMode ? 'primary' : 'soft'}
              disabled={busy || !personEntries.length}
              onClick={() => {
                setSplitMode((on) => !on)
                setSplitFaceIds([])
              }}
            >
              <Scissors size={15} />
              {splitMode ? '退出拆分' : '拆分误识'}
            </button>
            <button
              className="soft"
              disabled={busy}
              onClick={() =>
                void manage(
                  { action: personMeta.hidden ? 'unhide' : 'hide', personId: personMeta.id },
                  personMeta.hidden ? '已取消隐藏该人物。' : '已隐藏该人物，可在「已隐藏」标签中恢复。',
                  () => selectPerson(undefined),
                )
              }
            >
              {personMeta.hidden ? <Eye size={15} /> : <EyeOff size={15} />}
              {personMeta.hidden ? '取消隐藏' : '隐藏'}
            </button>
          </div>
        </div>

        <div className="personHero">
          <FaceAvatar
            poster={activeSummary?.cover?.poster ?? personEntries[0]?.item.poster}
            box={activeSummary?.cover?.box ?? personEntries[0]?.box}
            size={92}
            alt={personMeta.name || '人物头像'}
          />
          <div className="personHeroMeta">
            {editingName ? (
              <form
                className="personRename"
                onSubmit={(e) => {
                  e.preventDefault()
                  void manage(
                    { action: 'rename', personId: personMeta.id, name: draftName },
                    draftName.trim() ? `已命名为「${draftName.trim()}」` : '已清除名称',
                    () => {
                      setPersonMeta({ ...personMeta, name: draftName.trim() })
                      setEditingName(false)
                    },
                  )
                }}
              >
                <input
                  type="text"
                  maxLength={40}
                  placeholder="输入姓名或昵称"
                  value={draftName}
                  onChange={(e) => setDraftName(e.target.value)}
                  autoFocus
                />
                <button className="primary" type="submit" disabled={busy}>
                  <Check size={15} />
                  保存
                </button>
                <button className="soft" type="button" onClick={() => setEditingName(false)}>
                  取消
                </button>
              </form>
            ) : (
              <div className="personTitleRow">
                <h1>{personMeta.name || `未命名人物 #${personMeta.id}`}</h1>
                <button className="soft" onClick={() => setEditingName(true)}>
                  <PencilLine size={15} />
                  {personMeta.name ? '改名' : '命名'}
                </button>
              </div>
            )}
            <p className="peopleHint">
              共 {uniqueItems.length}
              {personNext !== null ? '+' : ''} 张可见照片 · 仅对当前账号保存命名与分组。
            </p>
            {mergeCandidates.length > 0 && (
              <div className="personMergeBar">
                <select
                  aria-label="合并到其他人物"
                  value={mergeTarget}
                  onChange={(e) => setMergeTarget(e.target.value)}
                  disabled={busy}
                >
                  <option value="">合并到其他人物…</option>
                  {mergeCandidates.map((p) => (
                    <option key={p.id} value={String(p.id)}>
                      {(p.name || `未命名 #${p.id}`) + ` (${p.photoCount} 张)`}
                    </option>
                  ))}
                </select>
                {mergeTarget && (
                  <button
                    className="primary"
                    disabled={busy}
                    onClick={() => {
                      const targetId = Number(mergeTarget)
                      void manage(
                        { action: 'merge', targetId, sourceIds: [personMeta.id] },
                        '已合并人物。',
                        () => selectPerson(targetId),
                      )
                    }}
                  >
                    <Merge size={15} />
                    确认合并
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        {status && <p role="status" className="peopleStatus">{status}</p>}
        {error && <p role="alert" className="mountWarning">{error}</p>}

        {splitMode && (
          <div className="peopleActionBar">
            <span>请勾选不属于此人物的照片（已选 {splitFaceIds.length} 项）</span>
            <button
              className="primary"
              disabled={busy || !splitFaceIds.length}
              onClick={() =>
                void manage(
                  { action: 'split', faceIds: splitFaceIds },
                  `已将 ${splitFaceIds.length} 处人脸拆分为新人物。`,
                  () => {
                    setSplitMode(false)
                    setSplitFaceIds([])
                    void loadPersonMedia(personMeta.id, 0)
                  },
                )
              }
            >
              拆分为新人物
            </button>
          </div>
        )}

        <div className="personPhotoGrid">
          {personEntries.map((entry) => {
            const checked = splitFaceIds.includes(entry.faceId)
            return (
              <button
                key={entry.faceId}
                className={'personPhotoTile' + (checked ? ' selected' : '')}
                onClick={() => {
                  if (splitMode) {
                    setSplitFaceIds((old) =>
                      old.includes(entry.faceId)
                        ? old.filter((id) => id !== entry.faceId)
                        : [...old, entry.faceId],
                    )
                  } else {
                    open(entry.item, uniqueItems)
                  }
                }}
              >
                {entry.item.poster ? <Poster url={entry.item.poster} alt={entry.item.title} /> : null}
                {splitMode && (
                  <span className={'tileCheck' + (checked ? ' on' : '')}>
                    {checked && <Check size={14} />}
                  </span>
                )}
                <small>{entry.item.date}</small>
              </button>
            )
          })}
        </div>
        {personLoading && <p role="status">正在加载照片…</p>}
        {personNext !== null && !personLoading && (
          <div className="peopleMore">
            <button className="soft" onClick={() => void loadPersonMedia(personMeta.id, personNext)}>
              加载更多照片
            </button>
          </div>
        )}
      </section>
    )
  }

  return (
    <section className="peoplePage">
      <div className="heading">
        <h1>
          <Users size={22} />
          人物
        </h1>
        <div className="peopleTopBtns">
          {shownPeople.length > 1 && (
            <button
              className={mergeMode ? 'primary' : 'soft'}
              disabled={busy}
              onClick={() => {
                setMergeMode((on) => !on)
                setMergeIds([])
              }}
            >
              <Merge size={15} />
              {mergeMode ? '退出合并' : '批量合并'}
            </button>
          )}
          <button
            className="soft"
            disabled={busy}
            onClick={() =>
              void manage(
                { action: 'recluster' },
                '已重新自动聚类（保留你手动合并与拆分的记录）。',
              )
            }
          >
            <RefreshCw size={15} />
            重新聚类
          </button>
        </div>
      </div>

      <p className="intro">
        {data
          ? `共识别 ${data.summary.totalFaces} 张人脸 · 已命名 ${data.summary.named} 位 · 未命名 ${data.summary.unnamed} 组。所有检测与聚类均在本地 CPU 完成，不上传云端。`
          : '正在读取人物分组…'}
      </p>

      <div className="peopleFilters">
        <div className="filters">
          {(
            [
              ['visible', '全部'],
              ['named', '已命名'],
              ['unnamed', '未命名'],
              ['hidden', '已隐藏'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              className={filter === key ? 'active' : ''}
              aria-pressed={filter === key}
              onClick={() => {
                setFilter(key)
                setMergeIds([])
              }}
            >
              {label}
            </button>
          ))}
        </div>
        {(allPeople.length > 6 || query) && (
          <input
            type="search"
            className="peopleSearch"
            placeholder="按姓名筛选…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        )}
      </div>

      {status && <p role="status" className="peopleStatus">{status}</p>}
      {error && <p role="alert" className="mountWarning">{error}</p>}

      {mergeMode && (
        <div className="peopleActionBar">
          <span>请点选要合并为同一人的多组头像（已选 {mergeIds.length} 组）</span>
          <button
            className="primary"
            disabled={busy || mergeIds.length < 2}
            onClick={() => {
              const [targetId, ...sourceIds] = mergeIds
              void manage(
                { action: 'merge', targetId, sourceIds },
                `已将 ${mergeIds.length} 组人物合并为一组。`,
                () => {
                  setMergeMode(false)
                  setMergeIds([])
                },
              )
            }}
          >
            合并已选 {mergeIds.length} 组
          </button>
        </div>
      )}

      <div className="peopleGrid">
        {shownPeople.map((p) => {
          const picked = mergeIds.includes(p.id)
          return (
            <button
              key={p.id}
              className={'personCard' + (picked ? ' selected' : '')}
              onClick={() => {
                if (mergeMode) {
                  setMergeIds((old) =>
                    old.includes(p.id) ? old.filter((id) => id !== p.id) : [...old, p.id],
                  )
                } else {
                  selectPerson(p.id)
                }
              }}
            >
              <FaceAvatar poster={p.cover?.poster} box={p.cover?.box} size={96} alt={p.name || '人物'} />
              <strong>{p.name || `未命名 #${p.id}`}</strong>
              <small>{p.photoCount} 张照片</small>
            </button>
          )
        })}
      </div>
      {!loading && !shownPeople.length && (
        <p className="peopleEmpty">
          {filter === 'hidden'
            ? '没有隐藏的人物。'
            : data?.installed === false
              ? '尚未安装「人脸识别」插件，请前往「插件中心」安装。'
              : '暂无匹配的人物。可在「插件中心 → 人脸识别」中开始索引照片。'}
        </p>
      )}
    </section>
  )
}
