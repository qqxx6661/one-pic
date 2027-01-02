// Read a bounded set of camera fields (plus optional GPS coordinates) from the
// already verified descriptor. Never retain the original EXIF block, serial
// numbers or free-form notes.
const cap = 512 * 1024
function validGps(lat, lon) {
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    Math.abs(lat) > 90 ||
    Math.abs(lon) > 180 ||
    (lat === 0 && lon === 0)
  )
    return {}
  return { lat: Math.round(lat * 1e6) / 1e6, lon: Math.round(lon * 1e6) / 1e6 }
}
export function parseIso6709(value) {
  if (typeof value !== 'string') return {}
  const m = value.trim().match(/^([+-]\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)(?:[+-]\d+(?:\.\d+)?)?\/?$/)
  if (!m) return {}
  return validGps(Number(m[1]), Number(m[2]))
}
const uuid = (s) =>
  /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(s) && !/^0[-0]+$/.test(s)
    ? s.toLowerCase()
    : undefined
const clean = (s) =>
  s
    ?.split('\0', 1)[0]
    .replace(/[\x00-\x1f\x7f]/g, '')
    .trim()
    .slice(0, 128) || undefined

function capture(s, offset, subsec) {
  const m = s?.match(/^(\d{4})[:-](\d\d)[:-](\d\d)[ T](\d\d):(\d\d):(\d\d)(?:\.(\d+))?(Z|[+-]\d\d:?\d\d)?$/)
  if (!m) return {}
  const time = m[1] + '-' + m[2] + '-' + m[3] + 'T' + m[4] + ':' + m[5] + ':' + m[6]
  const ms = Date.parse(time + 'Z')
  if (!Number.isFinite(ms) || Number(m[1]) < 1800 || new Date(ms).toISOString().slice(0, 19) !== time)
    return {}
  const part = m[7] || subsec
  const zone = m[8] || offset
  // Group holidays by the day on the camera in the place the photo was taken.
  return {
    takenAt: time + (/^\d+$/.test(part) ? '.' + part.slice(0, 3).padEnd(3, '0') : ''),
    offset:
      zone === 'Z'
        ? '+00:00'
        : /^[+-](?:0\d|1[0-4]):?[0-5]\d$/.test(zone)
          ? zone.slice(0, 3) + ':' + zone.slice(-2)
          : undefined,
  }
}

function tiff(block) {
  if (block.toString('ascii', 0, 6) === 'Exif\0\0') block = block.subarray(6)
  const little = block.toString('ascii', 0, 2) === 'II'
  if (!little && block.toString('ascii', 0, 2) !== 'MM') return {}
  const short = (p) => (little ? block.readUInt16LE(p) : block.readUInt16BE(p))
  const long = (p) => (little ? block.readUInt32LE(p) : block.readUInt32BE(p))
  if (short(2) !== 42) return {}
  function table(pos) {
    const tags = new Map()
    if (!pos || pos + 2 > block.length) return tags
    const count = Math.min(short(pos), 512)
    for (let i = 0, p = pos + 2; i < count && p + 12 <= block.length; i++, p += 12) {
      const type = short(p + 2)
      const countVal = long(p + 4)
      const unit = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8][type]
      const bytes = unit * countVal
      if (!bytes) continue
      const at = bytes <= 4 ? p + 8 : long(p + 8)
      if (at + bytes > block.length) continue
      const tag = short(p)
      if (type === 2) tags.set(tag, clean(block.toString('utf8', at, at + Math.min(256, bytes))))
      if (type === 3 || type === 4) tags.set(tag, type === 3 ? short(at) : long(at))
      if (type === 5) {
        if (countVal === 1 && long(at + 4)) tags.set(tag, long(at) / long(at + 4))
        else if (countVal === 3 && at + 24 <= block.length) {
          const vals = []
          for (let j = 0; j < 3; j++) {
            const den = long(at + j * 8 + 4)
            vals.push(den ? long(at + j * 8) / den : NaN)
          }
          if (vals.every(Number.isFinite)) tags.set(tag, vals)
        }
      }
      if (type === 7 && tag === 0x927c) tags.set(tag, block.subarray(at, at + bytes))
    }
    return tags
  }
  const root = table(long(4))
  const exif = table(Number(root.get(0x8769)))
  const gpsIfd = table(Number(root.get(0x8825)))
  let gps = {}
  const latDms = gpsIfd.get(0x0002)
  const lonDms = gpsIfd.get(0x0004)
  if (Array.isArray(latDms) && Array.isArray(lonDms)) {
    const latRef = String(gpsIfd.get(0x0001) ?? 'N').toUpperCase()
    const lonRef = String(gpsIfd.get(0x0003) ?? 'E').toUpperCase()
    const rawLat = latDms[0] + latDms[1] / 60 + latDms[2] / 3600
    const rawLon = lonDms[0] + lonDms[1] / 60 + lonDms[2] / 3600
    gps = validGps(latRef === 'S' ? -rawLat : rawLat, lonRef === 'W' ? -rawLon : rawLon)
  }
  const text = (v) => (typeof v === 'string' ? v : undefined)
  const number = (v) => (typeof v === 'number' && v > 0 && v <= 1e6 ? v : undefined)
  const maker = exif.get(0x927c)
  let contentId
  if (Buffer.isBuffer(maker) && maker.length >= 16 && maker.toString('ascii', 0, 10) === 'Apple iOS\0') {
    const le = maker.toString('ascii', 12, 14) === 'II'
    const u16 = (p) => (le ? maker.readUInt16LE(p) : maker.readUInt16BE(p))
    const u32 = (p) => (le ? maker.readUInt32LE(p) : maker.readUInt32BE(p))
    for (let i = 0, p = 16; i < Math.min(256, u16(14)) && p + 12 <= maker.length; i++, p += 12) {
      if (u16(p) === 0x11 && u16(p + 2) === 2 && [36, 37].includes(u32(p + 4))) {
        const at = u32(p + 8)
        contentId = uuid(maker.toString('utf8', at, at + 36))
      }
    }
  }
  return {
    ...capture(
      text(exif.get(0x9003)) || text(exif.get(0x9004)),
      text(exif.get(0x9011)),
      text(exif.get(0x9291)),
    ),
    make: text(root.get(0x10f)),
    model: text(root.get(0x110)),
    lens: text(exif.get(0xa434)),
    iso: number(exif.get(0x8827)),
    aperture: number(exif.get(0x829d)),
    exposure: number(exif.get(0x829a)),
    focalLength: number(exif.get(0x920a)),
    width: number(exif.get(0xa002)),
    height: number(exif.get(0xa003)),
    contentId,
    ...gps,
  }
}

// ISO BMFF boxes may use 64-bit lengths. Stop on malformed lengths and
// constrain entry counts, including when a file advertises a huge data area.
function header(b, p, end) {
  let size = b.readUInt32BE(p),
    start = p + 8
  if (size === 1) {
    size = Number(b.readBigUInt64BE(start))
    start += 8
  }
  if (size === 0) size = end - p
  if (size < start - p || !Number.isSafeInteger(size) || p + size > end) throw Error('Invalid media box')
  return { kind: b.toString('latin1', p + 4, p + 8), start, end: p + size }
}
function* boxes(b, p = 0) {
  for (let i = 0; i < 4096 && p + 8 <= b.length; i++) {
    const box = header(b, p, b.length)
    yield { ...box, data: b.subarray(box.start, box.end) }
    p = box.end
  }
}

// Locate the Exif item using its declared extents, not the first occurrence
// of "Exif" (often an item label in an iPhone grid).
async function heif(meta, read) {
  let info, locations, inline
  for (const box of boxes(meta, 4)) {
    if (box.kind === 'iinf') info = box.data
    if (box.kind === 'iloc') locations = box.data
    if (box.kind === 'idat') inline = box.data
  }
  if (!info || !locations) return {}
  let target
  for (const { kind, data } of boxes(info, info[0] === 0 ? 6 : 8)) {
    if (kind !== 'infe' || ![2, 3].includes(data[0])) continue
    const p = data[0] === 2 ? 8 : 10
    if (data.toString('ascii', p, p + 4) === 'Exif') {
      target = data[0] === 2 ? data.readUInt16BE(4) : data.readUInt32BE(4)
      break
    }
  }
  if (!target || locations[0] > 2) return {}
  let pos = 6
  function take(n) {
    if (!n) return 0
    const v = n === 8 ? Number(locations.readBigUInt64BE(pos)) : locations.readUIntBE(pos, n)
    pos += n
    if (!Number.isSafeInteger(v)) throw Error('Invalid item offset')
    return v
  }
  const v = locations[0],
    idBytes = v === 2 ? 4 : 2
  const count = take(idBytes)
  for (let i = 0; i < Math.min(count, 4096); i++) {
    const id = take(idBytes)
    const method = v ? take(2) & 15 : 0
    const ref = take(2),
      base = take(locations[5] >> 4),
      n = take(2)
    if (n > 256) return {}
    for (let j = 0; j < n; j++) {
      if (v) take(locations[5] & 15)
      const at = base + take(locations[4] >> 4),
        length = take(locations[4] & 15)
      if (id !== target) continue
      if (ref || n !== 1 || method > 1 || length > cap || length < 12) return {}
      const item = method === 1 ? inline?.subarray(at, at + length) : await read(at, length)
      if (!item) return {}
      return tiff(item.subarray(4 + item.readUInt32BE(0)))
    }
  }
  return {}
}

function movieMeta(b) {
  let keys, values
  // QuickTime uses a plain meta atom. ISO uses a full box.
  for (const box of boxes(b, b.readUInt32BE(0) === 0 ? 4 : 0)) {
    if (box.kind === 'keys') keys = box.data
    if (box.kind === 'ilst') values = box.data
  }
  if (!keys || !values) return {}
  const names = [null]
  for (const { kind, data } of boxes(keys, 8))
    names.push(kind === 'mdta' ? data.toString('utf8', 0, 96) : null)
  const tags = new Map()
  for (const { kind, data } of boxes(values)) {
    const name = names[Buffer.from(kind, 'latin1').readUInt32BE()]
    if (!name?.startsWith('com.apple.quicktime.')) continue
    for (const field of boxes(data))
      if (field.kind === 'data')
        tags.set(name.slice('com.apple.quicktime.'.length), clean(field.data.toString('utf8', 8, 264)))
  }
  return {
    ...capture(tags.get('creationdate')),
    ...parseIso6709(tags.get('location.ISO6709') || tags.get('location.iso6709')),
    make: tags.get('make'),
    model: tags.get('model'),
    contentId: uuid(tags.get('content.identifier')),
  }
}

async function isoMedia(read, size, photo) {
  let result = {}
  async function visit(start, end, level) {
    for (let p = start, i = 0; p + 8 <= end && i < 128; i++) {
      const h = await read(p, Math.min(end - p, 16))
      const box = header(h, 0, end - p)
      const from = p + box.start,
        to = p + box.end
      if (box.kind === 'meta' && to - from <= cap) {
        const data = await read(from, to - from)
        if (photo) return await heif(data, read)
        for (const [key, value] of Object.entries(movieMeta(data)))
          if (value !== undefined) result[key] = value
      } else if (!photo && box.kind === '\xa9xyz' && to - from >= 6 && to - from <= 256) {
        const data = await read(from, to - from)
        const strLen = data.readUInt16BE(0)
        if (4 + strLen <= data.length) {
          const parsed = parseIso6709(data.toString('utf8', 4, 4 + strLen))
          if (parsed.lat !== undefined) Object.assign(result, parsed)
        }
      } else if (!photo && ((box.kind === 'moov' && level === 0) || (box.kind === 'udta' && level === 1))) {
        await visit(from, to, level + 1)
      }
      p = to
    }
    return result
  }
  return visit(0, size, 0)
}

export async function readMetadata(handle, size, type) {
  if (size < 12 || !Number.isSafeInteger(size) || type === 'video/webm' || type === 'image/gif') return {}
  let budget = cap * 2,
    calls = 0
  async function read(pos, length) {
    if (
      !Number.isSafeInteger(pos) ||
      pos < 0 ||
      length < 0 ||
      pos + length > size ||
      ++calls > 256 ||
      (budget -= length) < 0
    )
      throw Error('Metadata limit')
    const b = Buffer.alloc(length)
    if ((await handle.read(b, 0, length, pos)).bytesRead !== length) throw Error('Truncated metadata')
    return b
  }
  try {
    if (['image/heic', 'image/heif', 'image/avif', 'video/mp4', 'video/quicktime'].includes(type)) {
      return await isoMedia(read, size, type.startsWith('image/'))
    }
    const head = await read(0, Math.min(size, 65536))
    if (type === 'image/jpeg' && head.readUInt16BE(0) === 0xffd8) {
      for (let p = 2; p + 4 <= head.length && head[p] === 255; ) {
        const marker = head[p + 1],
          n = head.readUInt16BE(p + 2)
        if (marker === 0xda || marker === 0xd9 || n < 2) break
        if (marker === 0xe1 && head.toString('ascii', p + 4, p + 10) === 'Exif\0\0')
          return tiff(p + 2 + n <= head.length ? head.subarray(p + 4, p + 2 + n) : await read(p + 4, n - 2))
        p += 2 + n
      }
    }
    if (type === 'image/png' || type === 'image/webp') {
      const png = type === 'image/png'
      for (let p = png ? 8 : 12, i = 0; p + 8 <= size && i < 128; i++) {
        const h = p + 8 <= head.length ? head.subarray(p, p + 8) : await read(p, 8)
        const tag = png ? h.toString('ascii', 4, 8) : h.toString('ascii', 0, 4)
        const n = png ? h.readUInt32BE(0) : h.readUInt32LE(4)
        if (tag === (png ? 'eXIf' : 'EXIF') && n <= cap) return tiff(await read(p + 8, n))
        p += 8 + n + (png ? 4 : n % 2)
      }
    }
  } catch {
    // A damaged/unsupported metadata block must not break a whole library.
  }
  return {}
}
