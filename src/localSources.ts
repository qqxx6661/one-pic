// Used only by the standalone browser app. The NAS and Pages builds never open
// a browser directory. Keep directory references separate from imported copies.
import { formats, localItem, type Media } from './library.ts'

export type Directory = FileSystemDirectoryHandle & {
  values: () => AsyncIterableIterator<FileSystemFileHandle | Directory>
  requestPermission?: (options: { mode: 'read' }) => Promise<PermissionState>
}
export type Reference = { id: string; handle: Directory }
export const pickDirectory = () => {
  const picker = (window as Window & { showDirectoryPicker?: (o: { mode: 'read' }) => Promise<Directory> })
    .showDirectoryPicker
  return window.isSecureContext && picker ? () => picker.call(window, { mode: 'read' }) : undefined
}

export async function references(change?: Reference | string) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('onepic-local-folders', 1)
    req.onupgradeneeded = () => req.result.createObjectStore('references', { keyPath: 'id' })
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  try {
    return await new Promise<Reference[]>((resolve, reject) => {
      const tx = db.transaction('references', change ? 'readwrite' : 'readonly')
      const store = tx.objectStore('references')
      if (typeof change === 'string') store.delete(change)
      else if (change) store.put({ id: change.id, handle: change.handle })
      const req = store.getAll()
      tx.oncomplete = () => resolve(req.result)
      tx.onabort = () => reject(tx.error)
    })
  } finally {
    db.close()
  }
}
export async function overlaps(candidate: Directory, sources: Reference[]) {
  for (const { handle } of sources) {
    if (
      (await handle.isSameEntry(candidate)) ||
      (await handle.resolve(candidate)) ||
      (await candidate.resolve(handle))
    )
      return true
  }
  return false
}

const types = new Set(formats.split(','))
const excludedFolders = new Set([
  '@Recycle',
  '@Recently-Snapshot',
  '@eaDir',
  '#recycle',
  'System Volume Information',
])
export function release(items: Media[]) {
  for (const item of items) URL.revokeObjectURL(item.url)
}

// Read metadata sequentially. Do not save media bytes or file paths in IndexedDB.
// IDs stay stable across reconnects, without exposing local paths in album records.
export async function scanFolder(source: Reference, signal: AbortSignal, progress: (n: number) => void) {
  const items: Media[] = []
  const encoder = new TextEncoder()
  async function visit(dir: Directory, prefix: string) {
    signal.throwIfAborted()
    for await (const entry of dir.values()) {
      signal.throwIfAborted()
      if (entry.name.startsWith('.') || entry.name.startsWith('$')) continue
      const path = prefix + entry.name
      if (entry.kind === 'directory') {
        if (!excludedFolders.has(entry.name)) await visit(entry, path + '/')
        continue
      }
      if (!/\.(?:jpe?g|jfif|png|webp|gif|avif|mp4|m4v|webm|mov|qt)$/i.test(entry.name)) continue
      const file = await entry.getFile()
      if (!types.has(file.type)) continue
      const hash = await crypto.subtle.digest('SHA-256', encoder.encode(source.id + '/' + path))
      const id = 'local-' + Array.from(new Uint8Array(hash), (v) => v.toString(16).padStart(2, '0')).join('')
      items.push({
        ...localItem({ id, file }),
        origin: 'linked',
        folder: source.handle.name,
        relativeName: path,
      })
      if (items.length % 25 === 0) progress(items.length)
    }
  }
  try {
    await visit(source.handle, '')
    signal.throwIfAborted()
    return items
  } catch (e) {
    release(items)
    throw e
  }
}
