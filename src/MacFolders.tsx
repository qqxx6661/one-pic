import { useEffect, useRef, useState } from 'react'
import { FolderOpen, FolderPlus, RefreshCw, ShieldCheck, Play } from 'lucide-react'
import type { Media } from './library'

type Command = 'load' | 'add' | 'refresh' | 'remove' | 'authorize' | 'play'
type RecordItem = Pick<Media, 'id' | 'version' | 'date' | 'title' | 'bytes' | 'relativeName' | 'video'>
type Report = { id: string; name: string; issue: string; items: RecordItem[] }
type Source = Omit<Report, 'items'> & { items: Media[] }

async function request(action: Command, id?: string) {
  const native = window as Window & {
    webkit?: {
      messageHandlers: {
        library: { postMessage: (msg: { action: Command; id?: string }) => Promise<Report[] | null> }
      }
    }
  }
  const channel = native.webkit?.messageHandlers?.library
  if (!channel) throw Error('请从 One Pic 应用打开本机图库。')
  return channel.postMessage(id ? { action, id } : { action })
}
function unpack(root: Report): Source {
  return {
    ...root,
    items: root.items.map((m) => {
      const suffix = '/' + m.id + '?' + m.version
      return {
        ...m,
        folder: root.name,
        origin: 'linked',
        url: 'onepic-media://photo' + suffix,
        poster: 'onepic-media://thumb' + suffix,
      }
    }),
  }
}
export function useMacFolders() {
  const [sources, set] = useState<Source[]>([])
  const [busy, working] = useState(false)
  const [error, fail] = useState('')
  const [ready, loaded] = useState(false)
  const lock = useRef(false)
  async function change(action: Command, id?: string) {
    if (lock.current) return false
    lock.current = true
    working(true)
    fail('')
    try {
      const data = await request(action, id)
      if (!data) return false
      const next = data.map(unpack)
      set(next)
      return next.some(
        (root) => root.items.length > 0 && !sources.some((old) => old.id === root.id && old.items.length > 0),
      )
    } catch (err) {
      fail(err instanceof Error ? err.message : '未能读取图库文件夹。')
      return false
    } finally {
      lock.current = false
      working(false)
      loaded(true)
    }
  }
  useEffect(() => {
    void change('load')
  }, [])
  return { sources, change, error, busy, ready }
}

export function MacFolders({
  store,
  gallery,
}: {
  store: ReturnType<typeof useMacFolders>
  gallery: () => void
}) {
  const { busy, change, error, sources } = store
  const [remove, setRemove] = useState('')
  const empty = !sources.length
  const add = (
    <button
      className="primary"
      onClick={async () => {
        setRemove('')
        if (await change('add')) gallery()
      }}
      disabled={busy}
    >
      <FolderPlus size={17} />
      添加文件夹
    </button>
  )
  return (
    <section className="tool folderPage macFolders">
      <div className="heading">
        <h1>文件夹管理</h1>
        {!empty && add}
      </div>
      {empty ? (
        <div className="macStart">
          <div className="macStack" aria-hidden="true">
            <i />
            <i />
            <FolderOpen size={43} strokeWidth={1.35} />
          </div>
          <h2>从一个文件夹开始</h2>
          <p>
            选择 Mac 或外接硬盘上的文件夹，
            <br />
            照片和视频会按日期一起显示。
          </p>
          {add}
        </div>
      ) : (
        <div className="folderInventory">
          {sources.map((root) => {
            const videos = root.items.filter((m) => m.video).length
            return (
              <div className="folderSource" key={root.id}>
                <FolderOpen size={21} />
                <span>
                  <strong>{root.name}</strong>
                  {root.issue ? (
                    <small className="unavailable">{root.issue}</small>
                  ) : (
                    <small>
                      {root.items.length
                        ? root.items.length - videos + ' 张照片 · ' + videos + ' 个视频'
                        : '还没有支持的照片或视频'}{' '}
                      · 只读
                    </small>
                  )}
                </span>
                {remove === root.id ? (
                  <>
                    <small>仅移出图库，保留原件</small>
                    <button className="textBtn" disabled={busy} onClick={() => setRemove('')}>
                      取消
                    </button>
                    <button
                      className="danger textBtn"
                      disabled={busy}
                      onClick={async () => {
                        await change('remove', root.id)
                        setRemove('')
                      }}
                    >
                      确认移除
                    </button>
                  </>
                ) : (
                  <>
                    {root.issue && (
                      <button
                        className="textBtn"
                        disabled={busy}
                        onClick={() => void change('authorize', root.id)}
                      >
                        重新授权
                      </button>
                    )}
                    <button
                      className="textBtn"
                      disabled={busy}
                      onClick={() => void change('refresh', root.id)}
                    >
                      <RefreshCw size={14} />
                      重新扫描
                    </button>
                    <button className="textBtn" disabled={busy} onClick={() => setRemove(root.id)}>
                      移除
                    </button>
                  </>
                )}
              </div>
            )
          })}
        </div>
      )}
      {busy && <p role="status">正在检查文件夹…</p>}
      {error && <p role="alert">{error}</p>}
      <p className="macPrivacy">
        <ShieldCheck size={16} />
        只读访问所选目录和子目录。原件留在原处，不会上传。
      </p>
    </section>
  )
}

export function MacMovie({ item, pause }: { item: Media; pause: () => void }) {
  const [error, setError] = useState(false)
  return (
    <>
      <img src={item.url} alt={item.title} />
      <button
        className="macPlay"
        onClick={async () => {
          pause()
          setError(false)
          try {
            await request('play', item.id)
          } catch {
            setError(true)
          }
        }}
      >
        <Play fill="currentColor" size={17} />
        播放视频
      </button>
      {error && (
        <p role="alert" className="macPlayError">
          请关闭已打开的播放窗口，或重新扫描文件夹。
        </p>
      )}
    </>
  )
}
