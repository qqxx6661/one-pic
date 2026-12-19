// Run inside the NAS container. Credentials never appear in a URL, argv or
// the application log. There is no HTTP endpoint to issue a recovery code.
import { DatabaseSync } from 'node:sqlite'
import { createHash, randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { existsSync } from 'node:fs'

export const digest = (value) => createHash('sha256').update(value).digest()
export const newCode = () => randomBytes(16).toString('hex')
export function issueRecovery(file) {
  if (!existsSync(file)) throw Error('Start One Pic first')
  const db = new DatabaseSync(file, { timeout: 5000 })
  try {
    const code = newCode()
    db.exec('BEGIN IMMEDIATE')
    const admin = db.prepare("SELECT id FROM users WHERE role='admin'").get()
    db.prepare('INSERT OR REPLACE INTO recovery(id,account,digest,expires) VALUES(1,?,?,?)').run(
      admin?.id ?? 'setup',
      digest(code),
      Date.now() + 600000,
    )
    db.exec('COMMIT')
    return code
  } finally {
    db.close()
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = join(process.env.ONEPIC_DATA || '.onepic', 'library.sqlite')
  console.log('One Pic · 一次性管理员恢复码，10 分钟内有效。请仅在本机使用。')
  console.log(issueRecovery(file))
}
