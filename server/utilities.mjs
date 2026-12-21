// The code ships with the NAS image. Installation enables one capability in
// this library. Removing it must also stop timers and active work.
export function builtin(db, id, initial = false) {
  db.exec('CREATE TABLE IF NOT EXISTS builtin_plugins(id TEXT PRIMARY KEY, installed INTEGER NOT NULL)')
  let installed = !!(
    db.prepare('SELECT installed FROM builtin_plugins WHERE id=?').get(id)?.installed ?? initial
  )
  return {
    get installed() {
      return installed
    },
    set(value) {
      db.prepare('INSERT OR REPLACE INTO builtin_plugins VALUES(?,?)').run(id, Number(value))
      installed = value
    },
  }
}
