// Grants remain the outer boundary. A rule controls only direct children of
// one directory. Adopt old grants in the same transaction as the first scan.
// Read-only originals already visible before upgrade stay visible until mapped.
import { accessSync, constants } from 'node:fs'
import { opendir } from 'node:fs/promises'
import { basename, dirname, extname, join, relative, sep } from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { directory, target, scopeRevision, visibleDirectory } from './directories.mjs'
import { key } from './mounts.mjs'
import { check, transaction } from './filing.mjs'

const within = (path, base) => !base || path === base || path.startsWith(base + '/')
const parent = (path) => path.slice(0, Math.max(0, path.lastIndexOf('/')))
const rel = (root, path) => relative(root.path, path).split(sep).join('/')
const absolute = (root, path) => join(root.path, ...path.split('/'))
const writable = (path) => {
  try {
    accessSync(path, constants.W_OK | constants.X_OK)
    return true
  } catch {
    return false
  }
}
const limit = 1000
function checkLimit(n) {
  check(n <= limit, 413, '一次最多导入 1,000 个子文件夹，请先拆分或选择下级目录。')
}
export const folderKey = (mount, path) => key(mount + '\0' + path)
export const visibleChild = (name, desktop) =>
  visibleDirectory(name) &&
  !(
    desktop &&
    /(?:\.(?:photoslibrary|photolibrary|app|bundle|framework|package|library|sparsebundle)|^#recycle$|^System Volume Information$)/i.test(
      name,
    )
  )

export function folderRules(db, mounts, types, options) {
  db.exec(`CREATE TABLE IF NOT EXISTS directory_scopes(
    mount TEXT,relative TEXT,token TEXT NOT NULL,PRIMARY KEY(mount,relative));
    CREATE TABLE IF NOT EXISTS directory_rules(
    mount TEXT,relative TEXT,token TEXT NOT NULL,kind TEXT NOT NULL,mode TEXT NOT NULL,
    album TEXT,label TEXT,notice INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(mount,relative));
    CREATE TABLE IF NOT EXISTS directory_state(id INTEGER PRIMARY KEY,revision INTEGER);
    INSERT OR IGNORE INTO directory_state VALUES(1,0);`)
  db.function('onepic_dir', { deterministic: true }, (path) => dirname(path))
  db.function('onepic_source', { deterministic: true }, folderKey)
  const all = db.prepare('SELECT * FROM directory_rules WHERE mount=? ORDER BY relative')
  const scopes = db.prepare('SELECT * FROM directory_scopes WHERE mount=?')
  const lookup = db.prepare('SELECT * FROM directory_rules WHERE mount=? AND relative=?')
  const store = db.prepare('INSERT OR REPLACE INTO directory_rules VALUES(?,?,?,?,?,?,?,?)')
  const rev = db.prepare('SELECT revision FROM directory_state WHERE id=1')
  const bump = () =>
    db.exec(
      'UPDATE directory_state SET revision=revision+1; UPDATE collection_state SET revision=revision+1 WHERE id=1',
    )
  const version = (root) => scopeRevision(root) + '-' + rev.get().revision
  const location = db.prepare('SELECT * FROM locations WHERE mount=? AND relative=?')
  // Only old logical albums have a name but no location. Both administrator
  // and reader favorites have NULL names. Never treat either as an album.
  const logicalAlbum = 'c.name IS NOT NULL AND NOT EXISTS (SELECT 1 FROM locations WHERE id=c.id)'
  const hasLegacyAlbum = db.prepare(`SELECT 1 FROM collections c WHERE ${logicalAlbum} LIMIT 1`)
  const legacyLinks = `SELECT i.album,i.media,i.root,c.name,m.path,m.version
    FROM collections c JOIN collection_items i ON i.album=c.id
    JOIN media m ON m.id=i.media AND m.mount=i.root
    WHERE ${logicalAlbum} AND m.parent IS NULL`
  const directLinks = legacyLinks + ' AND m.mount=? AND m.path>=? AND m.path<? AND onepic_dir(m.path)=?'
  const protectedFile = db.prepare(directLinks + ' LIMIT 1')
  // Keep the confirmation bound to the exact members, even when an album
  // happens to have the same name and count after a move on another device.
  function legacyGroups(oneFolder) {
    const groups = new Map()
    if (!hasLegacyAlbum.get()) return groups
    const links = db.prepare((oneFolder ? directLinks : legacyLinks) + ' ORDER BY i.album,i.media')
    for (const item of links.iterate(...(oneFolder ?? []))) {
      const id = folderKey(item.root, dirname(item.path))
      let group = groups.get(id)
      if (!group) {
        group = { count: 0, albums: new Map(), digest: createHash('sha256') }
        groups.set(id, group)
      }
      group.count++
      group.albums.set(item.name, (group.albums.get(item.name) ?? 0) + 1)
      group.digest.update(JSON.stringify([item.album, item.name, item.media, item.version]))
    }
    for (const [id, g] of groups) {
      groups.set(id, {
        count: g.count,
        albums: Array.from(g.albums, ([name, count]) => ({ name, count })),
        stamp: g.digest.digest('hex'),
      })
    }
    return groups
  }
  const count = db.prepare(
    `SELECT count(*) n FROM media WHERE mount=? AND path>=? AND path<? AND onepic_dir(path)=?`,
  )
  const range = (root, path) => {
    const dir = absolute(root, path)
    return [root.id, dir + sep, dir + String.fromCharCode(sep.charCodeAt(0) + 1), dir]
  }
  const baseFor = (root, path) => root.selection.find((c) => within(path, c.relative))
  const canWrite = (root, dir) => root.allowWrite && root.mode !== 'ro' && writable(dir)
  const isMedia = (name) =>
    types.has(extname(name).toLowerCase()) || (options.desktop && /\.(?:m4v|tiff?)$/i.test(name))
  const current = (root, dir) => lookup.get(root.id, rel(root, dir))
  function managed(root, choice) {
    return scopes.all(root.id).some((s) => s.relative === choice.relative && s.token === choice.token)
  }
  // A changed grant must never turn an exclusion into an unfiltered scan.
  function checkScope(root, choice) {
    for (const s of scopes.all(root.id)) {
      if (!within(choice.relative, s.relative) && !within(s.relative, choice.relative)) continue
      check(
        s.relative === choice.relative && s.token === choice.token,
        409,
        '此范围已有逐目录设置，请从原扫描范围管理，或添加独立的目录',
      )
    }
  }
  function revisionCheck(root, data) {
    check(data.revision === version(root), 409, '目录设置已变化，请重新打开文件夹管理')
  }
  function protectedPaths(root) {
    // Preserve previous album locations and private upload trees, including
    // their access controls. Independent managed albums have a reserved base.
    return new Set(
      db
        .prepare("SELECT relative FROM locations WHERE mount=? AND (base IS NULL OR base<>'directory')")
        .all(root.id)
        .map((r) => r.relative),
    )
  }
  function protectedBy(paths, path) {
    for (;;) {
      if (paths.has(path)) return true
      if (!path) return false
      path = parent(path)
    }
  }
  function save(row) {
    store.run(
      row.mount,
      row.relative,
      row.token,
      row.kind,
      row.mode,
      row.album ?? null,
      row.label ?? null,
      row.notice ?? 0,
    )
  }
  function directoryInfo(root, path, token) {
    const dir = target(root, { relative: path, token })
    return { path, token, canWrite: canWrite(root, dir), source: folderKey(root.id, dir) }
  }
  function describe(root) {
    const preserved = [...protectedPaths(root)]
      .filter((p) => baseFor(root, p))
      .map((path) => ({ path, name: location.get(root.id, path)?.name }))
    return {
      id: root.id,
      name: root.name,
      mode: root.mode,
      allowWrite: root.allowWrite,
      shared: !!root.shared,
      preserved,
      preferWrite: root.preferWrite,
      basePath: options.desktop || options.containerPaths ? root.path : root.name,
      platform: options.desktop
        ? process.platform === 'win32'
          ? 'Windows'
          : 'macOS'
        : options.containerPaths
          ? 'Docker'
          : '服务器',
      version: version(root),
      selection: root.selection.map((c) => ({ ...c, managed: managed(root, c) })),
    }
  }
  function list() {
    const legacy = hasLegacyAlbum.get() ? legacyGroups() : new Map()
    const stats = new Map()
    for (const m of db
      .prepare(
        `SELECT mount,onepic_dir(path) dir,count(*) n,sum(type LIKE 'video/%') videos,min(id||'/'||version||'.jpg') cover
      FROM media WHERE parent IS NULL GROUP BY mount,onepic_dir(path)`,
      )
      .iterate())
      stats.set(folderKey(m.mount, m.dir), m)
    const result = []
    for (const root of mounts.roots) {
      const info = describe(root)
      info.rows = []
      for (const r of all.all(root.id)) {
        if (!baseFor(root, r.relative) || !['album', 'inbox', 'prompt'].includes(r.kind)) continue
        let meta
        try {
          meta = directoryInfo(root, r.relative, r.token)
        } catch {
          meta = { path: r.relative, token: r.token, canWrite: false, offline: true }
        }
        const s = stats.get(meta.source)
        const l = location.get(root.id, r.relative)
        info.rows.push({
          ...meta,
          kind: r.kind,
          legacy: r.kind === 'inbox' ? legacy.get(meta.source) : undefined,
          name: l?.name ?? r.label,
          mode: meta.canWrite ? (l?.mode ?? r.mode) : 'ro',
          notice: !!r.notice,
          count: s?.n ?? 0,
          videos: s?.videos ?? 0,
          cover: options.covers?.() ? s?.cover : undefined,
        })
      }
      result.push(info)
    }
    return { roots: result }
  }
  // Enumeration is a dry run. It neither grants access nor sends a single
  // original to a plugin. Directory tokens bind confirmation to the same disk.
  async function preview(data) {
    const root = mounts.get(data.mount)
    const base = data.base ?? { relative: '', token: root.id }
    check(typeof base.relative === 'string' && typeof base.token === 'string', 400)
    check(!base.relative || base.relative.split('/').every((n) => visibleChild(n, options.desktop)), 403)
    const start = target(root, base)
    checkScope(root, base)
    const existing = root.selection.find((c) => c.relative === base.relative)
    check(
      existing
        ? existing.token === base.token
        : !root.selection.some((c) => within(base.relative, c.relative) || within(c.relative, base.relative)),
      409,
      '与已选范围重叠，请从原范围管理',
    )
    // Re-enabling an entire grant must keep each old rule, including exclusions.
    if (!existing && managed(root, base))
      return { root: describe(root), base, rows: [], protectedRows: [], resume: true }
    const keep = protectedPaths(root)
    const rows = [],
      protectedRows = []
    let found = 0
    async function visit(dir, path) {
      if (protectedBy(keep, path)) {
        protectedRows.push(path)
        return
      }
      const d = directory(root, path)
      const prior = lookup.get(root.id, path)
      if (prior && prior.kind !== 'excluded')
        check(prior.token === d.token, 409, '文件夹已替换，请重新核对来源')
      let files = 0
      for await (const entry of await opendir(dir)) {
        if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue
        if (entry.isDirectory() && visibleChild(entry.name, options.desktop)) {
          checkLimit(++found)
          await visit(join(dir, entry.name), [path, entry.name].filter(Boolean).join('/'))
        } else if (entry.isFile() && isMedia(entry.name)) files++
      }
      target(root, d)
      if (prior && ['album', 'inbox', 'prompt'].includes(prior.kind)) return
      if (path === base.relative && found && !files && !prior) return
      if (protectedFile.get(...range(root, path))) {
        protectedRows.push(path)
        return
      }
      rows.push({
        ...directoryInfo(root, path, d.token),
        count: files,
        name: prior?.label,
        removed: prior?.kind === 'excluded',
      })
    }
    await visit(start, base.relative)
    rows.sort((a, b) => a.path.localeCompare(b.path, 'zh-CN', { numeric: true }))
    return { root: describe(root), base, rows, protectedRows }
  }

  // Collect changes beside the scan staging tables. Never publish partial
  // choices after a failed walk, an offline disk, or an invalidated preview.
  const inherited = new Set(
    options.adoptSelections ? mounts.roots.flatMap((root) => root.selection.map((c) => c.token)) : [],
  )
  const addScope = db.prepare(
    'INSERT INTO directory_scopes VALUES(?,?,?) ON CONFLICT(mount,relative) DO NOTHING',
  )
  function scan(edit, changedRoot) {
    const claimed = []
    const updates = new Map()
    const stats = { addedFolders: 0, readOnlyFolders: 0 }
    const set = (root, row) => updates.set(root.id + '\0' + row.relative, row)
    if (edit) for (const row of edit.rows) set(edit.root, row)
    const verified = []
    function start(root, choice) {
      checkScope(root, choice)
      const initial = edit?.root === root && edit?.base?.relative === choice.relative
      const adopting = !initial && !managed(root, choice)
      if (adopting) {
        // Include existing selections, including empty roots, and newly confirmed
        // changes to the system grant. Never claim an unselected Docker mapping.
        if (!inherited.has(choice.token) && !(options.folderManagement && root === changedRoot)) return
        claimed.push([root.id, choice.relative, choice.token])
      }
      const keep = protectedPaths(root)
      const known = new Map(all.all(root.id).map((r) => [r.relative, r]))
      if (edit?.root === root) for (const r of edit.rows) known.set(r.relative, r)
      const ancestors = new Set()
      for (let p of [...keep, ...known.keys()]) {
        while (p) {
          p = parent(p)
          ancestors.add(p)
        }
      }
      const seen = new Set()
      let added = 0
      function decide(folder, loose = false) {
        const path = rel(root, folder)
        if (protectedBy(keep, path)) return true
        const r = known.get(path)
        if (r && r.kind !== 'excluded') {
          if (!seen.has(path)) {
            target(root, r)
            verified.push([root, r])
            seen.add(path)
          }
          // 0.23.1 persisted 'legacy' for a whole directory if even one file
          // belonged to a logical album. Ownership now lives only on the file.
          if (r.kind === 'legacy') {
            const migrated = { ...r, kind: 'inbox', mode: canWrite(root, folder) ? 'rw' : 'ro' }
            known.set(path, migrated)
            set(root, migrated)
          } else if (r.kind === 'inbox' && r.mode === 'ro' && canWrite(root, folder)) {
            // This folder had no write grant before the administrator enabled it.
            const ready = { ...r, mode: 'rw' }
            known.set(path, ready)
            set(root, ready)
          }
          return r.kind !== 'prompt'
        }
        if (r?.kind === 'excluded') return ancestors.has(path) ? false : 'skip'
        let ancestor
        if (path !== choice.relative) {
          let p = parent(path)
          while (true) {
            ancestor = known.get(p)
            if (ancestor || p === choice.relative || !p) break
            p = parent(p)
          }
          if (ancestor?.kind === 'excluded') return ancestors.has(path) ? false : 'skip'
        }
        if (!adopting && path === choice.relative && !loose) return false
        // The import limit applies to new discoveries, never truncate an existing library.
        if (!adopting || !inherited.has(choice.token)) checkLimit(++added)
        const d = directory(root, path)
        const rw = canWrite(root, folder) && ancestor?.mode !== 'ro'
        const row = {
          mount: root.id,
          ...d,
          kind: rw || adopting ? 'inbox' : 'prompt',
          mode: rw ? 'rw' : 'ro',
          notice: adopting ? 0 : 1,
        }
        known.set(path, row)
        set(root, row)
        verified.push([root, row])
        if (adopting) return true
        if (rw) stats.addedFolders++
        else stats.readOnlyFolders++
        return rw
      }
      return decide
    }
    function commit() {
      for (const [root, r] of verified) target(root, r)
      for (const args of claimed) addScope.run(...args)
      if (edit) {
        check(edit.valid(), 401)
        for (const row of edit.rows) {
          const dir = target(edit.root, row)
          if (row.mode === 'rw') check(canWrite(edit.root, dir), 403, '目录已不可写，请核对授权')
        }
        if (edit.base) addScope.run(edit.root.id, edit.base.relative, edit.base.token)
      }
      for (const r of updates.values()) {
        const old = lookup.get(r.mount, r.relative)
        if (old?.kind === 'album' && r.kind !== 'album') {
          check(location.get(r.mount, r.relative)?.base === 'directory')
          db.prepare('DELETE FROM locations WHERE id=?').run(old.album)
          db.prepare('DELETE FROM collections WHERE id=?').run(old.album)
        }
        if (r.kind === 'album') {
          db.prepare('INSERT OR IGNORE INTO collections VALUES(?,?)').run(r.album, 'album:' + r.album)
          db.prepare(
            `INSERT INTO locations VALUES(?,?,?,?,'directory',?,'',?)
            ON CONFLICT(id) DO UPDATE SET name=excluded.name,mode=excluded.mode,token=excluded.token`,
          ).run(r.album, r.mount, r.relative, r.token, r.label, r.mode)
        }
        save(r)
      }
      if (edit) bump()
      // Adopting a grant or discovering a directory never edits an album.
      else if (updates.size || claimed.length) db.exec('UPDATE directory_state SET revision=revision+1')
    }
    return { start, commit, stats }
  }
  async function configure(data, valid, rescan) {
    const root = mounts.get(data.mount)
    revisionCheck(root, data)
    const adding = !!data.base
    let inventory
    if (adding) inventory = await preview(data)
    const rows = [],
      unique = new Set()
    const changes = data.changes
    check(Array.isArray(changes) && changes.length <= limit + 1, 400)
    if (inventory?.resume) {
      check(data.resume === true && changes.length === 0, 409, '请先确认恢复原有范围')
      if (data.confirmWrite) check(canWrite(root, target(root, data.base)), 403)
    } else check(changes.length > 0 && !data.resume, 400)
    const candidates = new Map(inventory?.rows.map((r) => [r.path, r]))
    if (adding) check(changes.length === candidates.size, 409, '目录已变化，请重新预览')
    const keep = protectedPaths(root)
    for (const c of changes) {
      check(c && typeof c.path === 'string' && typeof c.token === 'string' && !unique.has(c.path), 400)
      unique.add(c.path)
      const old = lookup.get(root.id, c.path)
      if (adding) check(candidates.get(c.path)?.token === c.token)
      else
        check(
          old &&
            old.token === c.token &&
            baseFor(root, c.path) &&
            ['album', 'inbox', 'prompt'].includes(old.kind),
        )
      check(!protectedBy(keep, c.path), 403)
      const dir = target(root, { relative: c.path, token: c.token })
      const role = c.role
      if (old?.kind === 'inbox' && role !== 'inbox')
        check(!protectedFile.get(...range(root, c.path)), 409, '请先解除本层的旧版相册关联')
      check(['album', 'inbox', 'excluded'].includes(role), 400)
      if (role === 'excluded') check(!adding && data.confirmRemove === true, 400)
      else {
        check(['ro', 'rw'].includes(c.access), 400)
        if (c.access === 'rw')
          check(
            data.confirmWrite === true && canWrite(root, dir) && old?.kind !== 'prompt',
            403,
            '请先核对读写授权',
          )
        if (role === 'inbox') check(c.access === 'rw', 403, '待整理需要读写权限')
        if (role === 'album')
          check(
            typeof c.name === 'string' &&
              c.name.trim() &&
              c.name.length <= 100 &&
              !/[\x00-\x1f\x7f]/.test(c.name),
            400,
            '请填写相册名称',
          )
      }
      rows.push({
        mount: root.id,
        relative: c.path,
        token: c.token,
        kind: role,
        mode: role === 'excluded' ? 'ro' : c.access,
        album: old?.album ?? (role === 'album' ? randomBytes(16).toString('hex') : null),
        label: role === 'album' ? c.name.trim() : old?.label,
      })
    }
    const previous = { mode: root.mode, selection: root.selection }
    if (adding && !baseFor(root, data.base.relative)) {
      check(root.selection.length < 128, 413)
      root.selection = [...root.selection, { relative: data.base.relative, token: data.base.token }]
      root.mode ??=
        rows.some((r) => r.mode === 'rw') || (inventory?.resume && data.confirmWrite === true) ? 'rw' : 'ro'
    }
    try {
      await rescan(root, false, { root, rows, base: inventory?.base, valid })
    } catch (e) {
      Object.assign(root, previous)
      throw e
    }
    return { ok: true }
  }
  // The inbox schema is installed by filingStore after the rules are built.
  function inboxWriter() {
    const enqueue = db.prepare(`INSERT OR IGNORE INTO inbox(media,root,ordinal)
     SELECT m.id,m.mount,?+row_number() OVER (ORDER BY m.sortTime DESC,m.id)
     FROM media m WHERE m.mount=? AND m.path>=? AND m.path<? AND onepic_dir(m.path)=?
     AND m.parent IS NULL AND NOT EXISTS(SELECT 1 FROM inbox WHERE media=m.id)
     AND NOT EXISTS(SELECT 1 FROM collection_items c JOIN collections k ON k.id=c.album
       WHERE c.media=m.id AND c.root=m.mount AND k.name IS NOT NULL)`)
    let ordinal = db.prepare('SELECT coalesce(max(ordinal),0) n FROM inbox').get().n
    return (root, row) => {
      if (root.mode !== 'rw' || row?.kind !== 'inbox' || row.mode !== 'rw' || !baseFor(root, row.relative))
        return 0
      const added = enqueue.run(ordinal, ...range(root, row.relative)).changes
      ordinal += added
      return added
    }
  }
  function reconcile() {
    const enqueueFolder = inboxWriter()
    for (const root of mounts.roots) {
      if (root.mode !== 'rw') continue
      for (const row of all.all(root.id)) enqueueFolder(root, row)
    }
  }
  // Called after a logical album is deleted, inside its transaction. A folder
  // may span several old albums, so enqueue only newly unassigned originals.
  function albumDeleted(dirs) {
    const enqueueFolder = inboxWriter()
    for (const { mount, dir } of dirs) {
      const root = mounts.roots.find((r) => r.id === mount)
      if (root && canWrite(root, dir) && access(root, dir, true)) enqueueFolder(root, current(root, dir))
    }
  }
  function detachLegacy(data) {
    check(data.confirm === 'detach' && typeof data.path === 'string' && typeof data.stamp === 'string', 400)
    const root = mounts.get(data.mount)
    return transaction(db, () => {
      revisionCheck(root, data)
      const row = lookup.get(root.id, data.path)
      check(row?.kind === 'inbox' && row.token === data.token && baseFor(root, row.relative))
      check(!protectedBy(protectedPaths(root), row.relative) && !location.get(root.id, row.relative), 403)
      const dir = target(root, row)
      check(root.mode === 'rw' && row.mode === 'rw' && canWrite(root, dir), 403, '转换为待整理需要读写权限')
      const args = range(root, row.relative)
      const group = legacyGroups(args).get(folderKey(root.id, dir))
      check(group && group.stamp === data.stamp, 409, '旧版相册关联已变化，请刷新后核对')
      const result = db
        .prepare(
          `DELETE FROM collection_items WHERE (album,media,root)
        IN (SELECT album,media,root FROM (${directLinks}))`,
        )
        .run(...args)
      check(result.changes === group.count)
      const added = inboxWriter()(root, row)
      bump()
      return { detached: result.changes, added }
    })
  }
  function completion(row) {
    const root = mounts.get(row.mount)
    const r = current(root, dirname(row.path))
    if (r?.kind !== 'inbox' || count.get(...range(root, r.relative)).n) return
    return {
      mount: root.id,
      path: r.relative,
      token: r.token,
      source: folderKey(root.id, dirname(row.path)),
      revision: version(root),
      name: basename(dirname(row.path)),
      absolute:
        options.desktop || options.containerPaths
          ? dirname(row.path)
          : [root.name, r.relative].filter(Boolean).join('/'),
    }
  }
  async function removeEmpty(data, valid) {
    const root = mounts.get(data.mount)
    revisionCheck(root, data)
    check(typeof data.path === 'string', 400)
    const r = lookup.get(root.id, data.path)
    check(r?.kind === 'inbox' && r.token === data.token && baseFor(root, r.relative))
    const dir = target(root, r)
    check(!count.get(...range(root, r.relative)).n)
    for await (const e of await opendir(dir)) {
      if (e.isFile() && ((!e.name.startsWith('.') && isMedia(e.name)) || /^\.onepic-.*\.part$/.test(e.name)))
        check(false, 409, '文件夹内有新的影像或上传任务，已保留文件夹')
    }
    check(valid(), 401)
    mounts.verify(root)
    revisionCheck(root, data)
    target(root, r)
    transaction(db, () => {
      save({ ...r, kind: 'excluded', notice: 0 })
      bump()
    })
    return { ok: true }
  }
  function dismiss(data) {
    const root = mounts.get(data.mount)
    check(typeof data.path === 'string', 400)
    db.prepare("UPDATE directory_rules SET notice=0 WHERE mount=? AND relative=? AND kind='inbox'").run(
      root.id,
      data.path,
    )
    return { ok: true }
  }
  function upgradeNestedAlbumNames() {
    const nested = db
      .prepare("SELECT mount,relative,album,label FROM directory_rules WHERE kind='album' AND relative<>''")
      .all()
    if (!nested.length) return 0
    const updRule = db.prepare('UPDATE directory_rules SET label=? WHERE mount=? AND relative=?')
    const updLoc = db.prepare("UPDATE locations SET name=? WHERE id=? AND base='directory' AND name=?")
    let changed = 0
    transaction(db, () => {
      for (const row of nested) {
        const root = mounts.roots.find((r) => r.id === row.mount)
        if (!root) continue
        const leaf = basename(row.relative)
        if (row.label !== leaf) continue
        const qualified = [root.name, ...row.relative.split('/').filter(Boolean)].join(' - ').slice(0, 100)
        if (!qualified || qualified === row.label) continue
        updRule.run(qualified, row.mount, row.relative)
        if (row.album) updLoc.run(qualified, row.album, leaf)
        changed++
      }
      if (changed) bump()
    })
    return changed
  }
  function notices() {
    return db
      .prepare('SELECT mount,relative FROM directory_rules WHERE notice=1')
      .all()
      .filter((r) => mounts.roots.some((root) => root.id === r.mount && baseFor(root, r.relative))).length
  }
  function access(root, dir, write) {
    const r = current(root, dir)
    if (!r) return true
    if (r.kind === 'prompt' || r.kind === 'excluded') return false
    if (write && r.mode !== 'rw') return false
    try {
      return target(root, r) === dir
    } catch {
      return false
    }
  }
  function mode(l, mode) {
    if (l.base !== 'directory') return
    db.prepare('UPDATE directory_rules SET mode=? WHERE album=?').run(mode, l.id)
    bump()
  }
  function created(root, d, id, name, mode) {
    const choice = baseFor(root, d.relative)
    if (!choice || !managed(root, choice)) return false
    check(!lookup.get(root.id, d.relative), 409, '目录已有管理记录，请先通过文件夹管理恢复')
    save({ ...d, mount: root.id, kind: 'album', album: id, label: name, mode })
    bump()
    return true
  }
  function promoted(root, oldRel, d, id, name, mode) {
    if (oldRel && oldRel !== d.relative) {
      db.prepare('DELETE FROM directory_rules WHERE mount=? AND relative=?').run(root.id, oldRel)
    }
    const choice = baseFor(root, d.relative)
    if (!choice || !managed(root, choice)) return false
    save({ ...d, mount: root.id, kind: 'album', album: id, label: name, mode })
    bump()
    return true
  }
  return {
    list,
    preview,
    scan,
    configure,
    reconcile,
    upgradeNestedAlbumNames,
    albumDeleted,
    detachLegacy,
    completion,
    removeEmpty,
    dismiss,
    notices,
    access,
    current,
    managed,
    mode,
    created,
    promoted,
  }
}
