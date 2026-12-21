import { join } from 'node:path'
import { realpathSync, lstatSync, linkSync, mkdirSync, rmdirSync, unlinkSync } from 'node:fs'

export const usage = () => ({})
export const finish = () => process.exit(0)
export const resolve = (bookmark) => bookmark.toString('utf8')
const stat = (p) => lstatSync(p, { bigint: true })
const matches = (s, stamp) => s.isFile() && [s.dev, s.ino, s.size, s.mtimeNs].join(':') === stamp
export function modify(action, parent, name, id, stamp) {
  const trash = join(parent, '.onepic-trash-' + id)
  if (realpathSync(parent) !== parent) throw Error('Directory changed')
  if (action === 'trash') mkdirSync(trash)
  if (realpathSync(trash) !== trash || !stat(trash).isDirectory()) throw Error('Trash changed')
  const media = join(parent, name),
    bin = join(trash, 'original')
  const src = action === 'trash' ? media : bin,
    dest = action === 'trash' ? bin : media
  const s = stat(src)
  if (!matches(s, stamp) || s.nlink !== 1n) throw Error('Source changed')
  if (action !== 'purge') {
    linkSync(src, dest)
    if (!matches(stat(dest), stamp) || !matches(stat(src), stamp) || stat(src).nlink !== 2n)
      throw Error('Source changed')
  }
  unlinkSync(src)
  if (action !== 'trash')
    try {
      rmdirSync(trash)
    } catch {}
}
