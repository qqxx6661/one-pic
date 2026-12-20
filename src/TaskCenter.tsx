import { useState, type ReactNode } from 'react'
import { Film, Images, Play, ScanText } from 'lucide-react'
import { Batch } from './Batch'
import { Disclosure } from './Disclosure'
import type { useFolders } from './Folders'
import type { Inference } from './Inference'
import type { Ocr } from './Ocr'
import { Priorities } from './Queue'
import { queueSummary } from './queueSummary'

export type TaskPanel = 'text' | 'photo' | 'video'
type Props = {
  ocr: Ocr
  ai: Inference
  store: ReturnType<typeof useFolders>
  panel?: TaskPanel
  select: (key?: TaskPanel) => void
  search: () => void
  plugins: () => void
  children: ReactNode
}

export function TaskCenter({ ocr, ai, store, panel, select, search, plugins, children }: Props) {
  const [resuming, busy] = useState(false)
  const [resumeError, report] = useState('')
  const indexes = [ai, ai.clips].filter((control) => control.status?.installed)
  const text = !!ocr.status?.engine
  const paused = indexes.filter((control) => control.status?.configured && control.status.suspended)
  const resumeText = text && ocr.status?.suspended
  const pausedCount = paused.length + Number(!!resumeText)
  const hold = ocr.status?.hold
  const empty = !text && !indexes.length

  async function resume() {
    busy(true)
    report('')
    const errors: string[] = []
    try {
      // Each response contains both indexes. Apply the updates in order.
      for (const control of paused) {
        if (!(await control.change('resume'))) errors.push(control.title)
      }
      if (resumeText && !(await ocr.suspend(false))) errors.push('画面文字')
      if (errors.length) report(errors.join('、') + '未能恢复，请检查连接后重试。')
    } finally {
      busy(false)
    }
  }
  function row(key: TaskPanel, body: ReactNode, index?: Inference['clips']) {
    const info = index ? index.status : ocr.status
    if (!info) return null
    return (
      <Disclosure
        key={key}
        title={index?.title ?? '画面文字'}
        icon={index ? (index.video ? Film : Images) : ScanText}
        color={index ? 'blue' : 'green'}
        {...queueSummary(info, hold)}
        expanded={panel === key}
        onToggle={(open) => select(open ? key : undefined)}
      >
        {index && !index.status?.configured ? (
          <p>请在部署时启用本地推理容器，原有索引和队列已保留。</p>
        ) : (
          body
        )}
      </Disclosure>
    )
  }
  return (
    <section className="tool queueCenter">
      <div className="queueNote">
        <p>重启后自动续跑，手动暂停会保留。展开插件可选文件夹、设置自动加入或优先处理。</p>
        {!!pausedCount && (
          <button className="soft" disabled={resuming || ai.pending} onClick={resume}>
            <Play size={15} />
            {resuming ? '正在恢复…' : '恢复暂停的队列 · ' + pausedCount}
          </button>
        )}
      </div>
      {pausedCount > 0 && <p className="holdNote">恢复队列不会启动单独暂停的项目。</p>}
      {hold && (
        <p className="holdNote" role="status">
          {hold === 'disk' ? '数据卷空间不足或暂时不可用' : '可用内存不足'}，资源恢复后会自动继续。
        </p>
      )}
      {((pausedCount && resumeError) || ocr.problem || ai.error) && (
        <p role="alert">{(pausedCount && resumeError) || ocr.problem || ai.error}</p>
      )}
      <Priorities ocr={ocr} ai={ai} store={store} />
      {text && row('text', children)}
      {indexes.map((index) => {
        const current = index.status?.current
        return row(
          index.video ? 'video' : 'photo',
          <div className="indexTasks">
            <div className="row">
              <p>
                {index.video ? '视频每 5 秒采样一次。' : '在本地为照片建立索引。'}
                {current?.durationMs
                  ? ' 当前视频 ' +
                    current.done +
                    ' / ' +
                    Math.ceil(current.durationMs / (index.status?.stepMs ?? 5000)) +
                    ' 帧'
                  : ''}
              </p>
              <button className="textBtn" onClick={search}>
                搜索画面
              </button>
            </div>
            <Batch ocr={ocr} store={store} vision={index} />
          </div>,
          index,
        )
      })}
      {empty &&
        (ocr.status && ai.status ? (
          <div className="pluginEmpty">
            还没有启用识别插件。
            <button className="textBtn" onClick={plugins}>
              选择插件
            </button>
          </div>
        ) : (
          <p className="intro">正在读取队列…</p>
        ))}
    </section>
  )
}
