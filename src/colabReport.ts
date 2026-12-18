// Report values are untrusted. The only playable URLs are existing, reviewed sample assets.
export const sampleHashes = {
  '2': '27982abaf64a40f07aa1fa77a3682a197013872738274ca012fb7ee8c3ec146b',
  '5': '97ede7f4a1db8062fe2cf5fd6abc54b4f0945887e950e98fe36dec1dc903ad45',
  '11': '67b5663ff2d373ade5eb576d1c1bd6b8f4153878a040a4ab1f98216993cea14a',
  '16': 'dfad892b4f9a7314e1fa1db35b410772157da88d3182caa75a4a8d86eb527556',
}
export type Cue = { clip: string; atMs: number; caption?: string }
export type ResultRow = { text: string; points: Cue[] }
export type Evaluation = {
  device: string
  seconds: number
  peak: number | null
  incomplete: boolean
  vision: ResultRow[]
  text: ResultRow[]
  summaries: ResultRow[]
  top1: number
  queries: number
  exact: number
  total: number
}

type RecordData = Record<string, unknown>
function check(test: unknown): asserts test {
  if (!test) throw new Error('报告格式或短片版本不匹配')
}
function record(value: unknown): RecordData {
  check(value && typeof value === 'object' && !Array.isArray(value))
  return value as RecordData
}
function list(value: unknown, max: number) {
  check(Array.isArray(value) && value.length <= max)
  return value as unknown[]
}
function line(value: unknown, max = 1000) {
  check(typeof value === 'string' && value.trim() && value.length <= max)
  return value
}
function count(value: unknown, max: number) {
  check(typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max)
  return value
}
function cue(clip: unknown, ms: unknown): Cue {
  check(typeof clip === 'string' && Object.hasOwn(sampleHashes, clip))
  const atMs = count(ms, 14000)
  check(atMs % 2000 === 0)
  return { clip, atMs }
}

export function parseReport(raw: string): Evaluation {
  check(raw.length <= 65536)
  const data = record(JSON.parse(raw))
  check(data.schema === 'onepic.colab.v1')
  const hashes = record(data.samples)
  check(Object.keys(hashes).length === 4)
  for (const [id, sha] of Object.entries(sampleHashes)) check(hashes[id] === sha)
  const text = Object.entries(record(data.ocr ?? {})).flatMap(([clip, hits]) => {
    check(Object.hasOwn(sampleHashes, clip))
    return list(hits, 8).map((value) => {
      const row = record(value)
      return { text: line(row.text), points: [cue(clip, row.atMs)] }
    })
  })
  const vision = list(data.search ?? [], 5).map((value) => {
    const row = record(value)
    const points = list(row.hits, 3).map((v) => {
      const hit = record(v)
      return cue(hit.clip, hit.atMs)
    })
    check(points.length)
    return { text: line(row.query, 200), points }
  })
  const summaries = Object.entries(record(data.summaries ?? {})).map(([clip, value]) => {
    const row = record(value)
    const points = list(row.evidenceMs, 4).map((ms) => cue(clip, ms))
    check(points.length === 4 && points.every((p, i) => p.atMs === 2000 + 4000 * i))
    if (row.captions !== undefined) {
      const captions = list(row.captions, 4)
      check(captions.length === 4)
      for (const [i, value] of captions.entries()) points[i].caption = line(value, 400)
    }
    return { text: line(row.text), points }
  })
  const metrics = record(data.metrics)
  const queries = count(metrics.queries, 4)
  const total = count(metrics.ocrTotal, 16)
  check(queries <= vision.length && count(metrics.summaries, 4) === summaries.length)
  check(total === Object.keys(record(data.ocr ?? {})).length * 4)
  check(vision.length + text.length + summaries.length > 0 || Object.keys(record(data.errors)).length > 0)
  const seconds = record(data.seconds).total
  check(typeof seconds === 'number' && seconds >= 0 && seconds < 86400)
  return {
    device: line(data.device, 100),
    seconds,
    peak: data.peakMiB === null ? null : count(data.peakMiB, 1000000),
    vision,
    text,
    summaries,
    top1: count(metrics.top1, queries),
    queries,
    exact: count(metrics.ocrExact, total),
    total,
    incomplete: Object.keys(record(data.errors)).length > 0,
  }
}
