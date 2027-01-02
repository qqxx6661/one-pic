export type Scene = { at: number; labelAt?: number; text: string; image: string; tags: string }
export type Media = {
  atMs?: number
  id: string
  title: string
  url: string
  date: string
  video: boolean
  poster?: string
  display?: string
  camera?: {
    takenAt?: string
    offset?: string
    make?: string
    model?: string
    lens?: string
    iso?: number
    aperture?: number
    exposure?: number
    focalLength?: number
    width?: number
    height?: number
  }
  live?: { id: string; title: string; bytes: number; url: string; fallback?: string }
  gps?: { lat: number; lon: number }
  location?: string
  sampleText?: string
  tags?: string
  summary?: string
  scenes?: Scene[]
  seconds?: number
  origin: 'sample' | 'browser' | 'disk' | 'linked'
  bytes?: number
  folder?: string
  canFile?: boolean
  previousAlbums?: string[]
  placement?: string
  filingMount?: string
  filingOwner?: string
  writable?: boolean
  relativeName?: string
  version?: string
  collections?: string[]
}
// Albums from before pairing may refer to either or both original IDs.
export function containsMedia(ids: string[], item: Media) {
  return ids.includes(item.id) || (!!item.live && ids.includes(item.live.id))
}
export function toggleMedia(ids: string[], item: Media) {
  return containsMedia(ids, item)
    ? ids.filter((id) => id !== item.id && id !== item.live?.id)
    : [...ids, item.id]
}
export type Album = {
  id?: string
  name: string
  ids: string[]
  context?: string
  group?: string
  mount?: string
  relative?: string
}
export type Mode = '全部' | '画面' | '文字' | '相册' | '文件名'
export type Feature = 'scenes' | 'vision' | 'ocr' | 'summary'
export type Features = Record<Feature, boolean>
export type Hit = { item: Media; at?: number; scene?: Scene; channel?: string }
export const modeList: Mode[] = ['全部', '画面', '文字', '相册', '文件名']

declare global {
  interface Window {
    onePicSamples?: Record<string, string>
  }
}
export const desktop = import.meta.env?.MODE === 'desktop'
export const mac = import.meta.env?.MODE === 'mac'
export const showcase = import.meta.env?.MODE === 'showcase'
const asset = (name: string) =>
  showcase ? './demo/' + name : (globalThis.window?.onePicSamples?.[name] ?? '/demo/' + name)
const poster = (i: number) => (showcase ? './thumbs/' + i + '.webp' : asset(i + '.webp'))

const pictures = [
  ['开往海边的电车', '夏天 铁路 绿色列车 江之电 道口 蓝天 海边 火车'],
  ['窗边的冰拿铁', '咖啡 木桌 冰块 牛奶 饮料 阳光 下午茶'],
  ['沿着湘南海岸', '海边 海浪 海滩 沙滩 冲浪的人 蓝色 大海 江之岛'],
  ['雨后的绣球花', '蓝色 紫阳花 花朵 植物 花丛 夏天'],
  ['江之岛的风', '女生 白裙子 海边 戴草帽的人 背影 白衣女孩 大海 栏杆'],
  ['漫步镰仓小巷', '红色邮筒 木屋 街道 街角 日本 夏天 绿树'],
  ['遇见柴犬', '狗 小狗 宠物 动物 微笑 柴犬'],
  ['日落时分', '日落 海边 夕阳 橙色 晚霞 渔船 大海 黄昏'],
  ['午餐的海鲜丼', '午饭 三文鱼 日式料理 美食 海鲜 鱼子 饭'],
  ['多洛米蒂的夏天', '山脉 阿尔卑斯山 山峰 草原 木屋 高山 风景 草地'],
  ['从帐篷望出去', '露营 帐篷 湖边 群山 靴子 阳光 山湖'],
  ['徒步湖区', '湖水 小船 木船 蓝色 湖面 码头 倒影 森林'],
  ['深入松林', '雾气 山林 徒步 黄色衣服 背包 登山 森林里的人'],
  ['山间雏菊', '白色 花朵 阳光 草地 花丛 野花 自然'],
  ['盘山公路', '航拍 森林 弯道 红色汽车 公路 自驾'],
  ['牧场来客', '牛 牧场 高地牛 动物 草地'],
  ['阿尔卑斯旅行手记', '雪山 晚霞 日落 山脉 粉色 夕阳'],
  ['山野露营', '篝火 露营 帐篷 夜晚 夜景 蓝调 山顶'],
]
const clips: Record<number, [string, [number, string][]]> = {
  2: [
    '从七里滨的冲浪者到江之岛的海风，绿色电车沿海岸驶过。傍晚，渔船停在落日余晖里。',
    [
      [2, '七里滨的浪'],
      [4, '江之岛的海风'],
      [0, '江之电经过海边'],
      [7, '落日下的渔船'],
    ],
  ],
  5: [
    '从街角的红色邮筒出发，沿路看见绣球花和小柴犬，最后在咖啡店歇脚。',
    [
      [5, '街角的红色邮筒'],
      [3, '初夏的绣球花'],
      [6, '偶遇小柴犬'],
      [1, '午后的冰拿铁'],
    ],
  ],
  11: [
    '小船停靠在湖边。穿过松林，群山出现在眼前，夜晚在营地生起篝火。',
    [
      [11, '湖畔的小船'],
      [12, '林中徒步'],
      [9, '多洛米蒂群峰'],
      [17, '星空下的营地'],
    ],
  ],
  16: [
    '日落时的山峰、林间弯道、晨光里的帐篷和草地上的小花，组成一段山间旅行回忆。',
    [
      [16, '日照金山'],
      [14, '盘山公路'],
      [10, '帐篷里的清晨'],
      [13, '草地上的雏菊'],
    ],
  ],
}
export const samples: Media[] = [0, 1, 2, 4, 3, 5, 6, 7, 8, 9, 12, 11, 10, 14, 13, 17, 15, 16].map((i) => {
  const clip = clips[i]
  const gps =
    i < 9
      ? { lat: +(35.304 + (i % 5) * 0.0045).toFixed(6), lon: +(139.482 + Math.floor(i / 3) * 0.012).toFixed(6) }
      : { lat: +(46.535 + ((i - 9) % 5) * 0.009).toFixed(6), lon: +(12.115 + Math.floor((i - 9) / 3) * 0.018).toFixed(6) }
  return {
    id: 's' + i,
    origin: 'sample',
    title: pictures[i][0],
    tags: pictures[i][1],
    video: !!clip,
    poster: poster(i),
    url: asset(i + (clip ? '.mp4' : '.webp')),
    gps,
    location: i < 9 ? '日本 · 镰仓' : '意大利 · 多洛米蒂',
    date: i < 9 ? '2026-06-14' : '2026-06-08',
    seconds: clip ? 16 : undefined,
    summary: clip?.[0],
    scenes: clip?.[1].map(([n, text], j) => ({ at: j * 4, text, image: poster(n), tags: pictures[n][1] })),
  }
})
export const initialFeatures: Features = { scenes: true, vision: true, ocr: true, summary: true }
export const time = (s: number) =>
  [Math.floor(s / 60), Math.floor(s % 60)].map((n) => String(n).padStart(2, '0')).join(':')
export const parts = (date: string) => {
  const d = new Date(date + 'T12:00:00')
  return {
    day: `${d.getMonth() + 1}月${d.getDate()}日`,
    week: '星期' + '日一二三四五六'[d.getDay()],
    year: d.getFullYear(),
  }
}

// These labels describe the demo photos. Imported files never receive synthetic predictions.
export function search(items: Media[], query: string, mode: Mode, features: Features): Hit[] {
  const q = query.trim()
  if (!q) return []
  const terms = q.toLowerCase().split(/\s+/)
  const match = (s: string) => terms.every((t) => s.toLowerCase().includes(t))
  return items.flatMap<Hit>((item) => {
    const found: Hit[] = []
    const name = (mode === '全部' || mode === '文件名') && match(item.title)
    const visual = (mode === '全部' || mode === '画面') && features.vision
    const ocr = (mode === '全部' || mode === '文字') && features.ocr
    if (features.scenes)
      for (const scene of item.scenes ?? []) {
        const channel =
          ocr && scene.text.includes(q)
            ? '画面文字'
            : visual && match(scene.tags + ' ' + item.location)
              ? '画面'
              : undefined
        if (channel) {
          const hit = channel === '画面' && scene.labelAt != null ? { ...scene, at: scene.labelAt } : scene
          found.push({ item, scene: hit, channel })
        }
      }
    if (found.length) return found
    if (ocr && item.sampleText?.includes(q)) return [{ item, channel: '画面文字' }]
    if (name) return [{ item, channel: '文件名' }]
    if (!item.video && visual && item.tags && match(item.tags + ' ' + item.location))
      return [{ item, channel: '画面' }]
    return []
  })
}

export function read<T>(key: string, initial: T): T {
  try {
    const val = localStorage.getItem('onepic:' + key)
    return val === null ? initial : JSON.parse(val)
  } catch {
    return initial
  }
}
export function save(key: string, value: unknown) {
  try {
    const serialized = JSON.stringify(value)
    localStorage.setItem('onepic:' + key, serialized)
    if (desktop && ['theme', 'disk-collapsed', 'disk-small', 'disk-flags'].includes(key)) {
      const host = window as Window & {
        webkit?: { messageHandlers?: { appearance?: { postMessage: (message: object) => void } } }
      }
      host.webkit?.messageHandlers?.appearance?.postMessage({ key, serialized })
    }
    return true
  } catch {
    return false
  }
}

type Entry = { id: string; file: File }
function openStore() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('onepic-browser', 1)
    req.onupgradeneeded = () => req.result.createObjectStore('media', { keyPath: 'id' })
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}
export async function files(change?: Entry[] | string) {
  const db = await openStore()
  try {
    return await new Promise<Entry[]>((resolve, reject) => {
      const tx = db.transaction('media', change ? 'readwrite' : 'readonly')
      const store = tx.objectStore('media')
      if (typeof change === 'string') store.delete(change)
      else for (const item of change ?? []) store.put(item)
      const result = store.getAll()
      tx.oncomplete = () => resolve(result.result)
      tx.onabort = () => reject(tx.error)
    })
  } finally {
    db.close()
  }
}
export function localItem({ id, file }: Entry): Media {
  const video = file.type.startsWith('video/'),
    url = URL.createObjectURL(file)
  const d = new Date(file.lastModified)
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset())
  return {
    id,
    origin: 'browser',
    title: file.name,
    url,
    video,
    bytes: file.size,
    date: d.toISOString().slice(0, 10),
    poster: video ? undefined : url,
  }
}
export const formats =
  'image/jpeg,image/png,image/webp,image/gif,image/avif,video/mp4,video/webm,video/quicktime'
