import { folderRules, visibleChild } from './folder-rules.mjs'
import { uploads } from './uploads.mjs'
import { filingStore, check } from './filing.mjs'
import { importPreviewLists } from './desktop-collections.mjs'
import { accounts } from './accounts.mjs'
import { maintenance, spaceGuard } from './maintenance.mjs'
import { createScenes } from './scenes.mjs'
import { createInsights } from './insights.mjs'
import { createDuplicates } from './duplicates.mjs'
import { createVision } from './vision.mjs'
import { createFaces } from './faces.mjs'
import { createWorkload } from './workload.mjs'
import { setTimeout as sleep } from 'node:timers/promises'
import { DatabaseSync } from 'node:sqlite'
import { key, mountStore, version, inside, prepareState } from './mounts.mjs'
import { constants } from 'node:fs'
import { lstat, open, opendir, realpath } from 'node:fs/promises'
import { dirname, extname, join, relative } from 'node:path'
import { matchesScope, target } from './directories.mjs'
import { taskRegistry } from './tasks.mjs'
import { collectionStore } from './collections.mjs'
import { mediaPages } from './pages.mjs'
import { readMetadata } from './metadata.mjs'
import { createPreviews } from './previews.mjs'
import { createTextIndex } from './ocr.mjs'

const types = new Map(
  Object.entries({
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.heic': 'image/heic',
    '.heif': 'image/heif',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.avif': 'image/avif',
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
    '.mov': 'video/quicktime',
  }),
)
const isHeif = (type) => type === 'image/heic' || type === 'image/heif'

export async function library(
  directory,
  database,
  recognizer,
  scanDelayMs = 0,
  previewOptions,
  livePhotos = true,
  ai,
  options = {},
) {
  if (!Number.isInteger(scanDelayMs) || scanDelayMs < 0 || scanDelayMs > 5000)
    throw Error('Expected ONEPIC_SCAN_DELAY_MS between 0 and 5000')
  const configs = typeof directory === 'string' ? [{ path: directory, legacy: true }] : directory
  prepareState(configs, database, options.desktop)
  const cache = database === ':memory:' ? database : join(dirname(database), 'previews.sqlite')
  if (previewOptions) prepareState(configs, cache, options.desktop)
  const space = spaceGuard(database, options)
  const db = new DatabaseSync(database)
  db.exec(`PRAGMA journal_mode=WAL;
    PRAGMA cache_size=-4096;
    PRAGMA temp_store=FILE;
    PRAGMA temp.cache_size=-2048;
    CREATE TABLE IF NOT EXISTS media(
      id TEXT PRIMARY KEY, path TEXT NOT NULL, name TEXT NOT NULL, type TEXT NOT NULL,
      bytes INTEGER NOT NULL, modified REAL NOT NULL, date TEXT NOT NULL
    )`)
  const fields = db.prepare('PRAGMA table_info(media)').all()
  for (const name of ['mount', 'version', 'details', 'cid', 'motion', 'parent', 'sortTime', 'lat', 'lon', 'gps_checked'])
    if (!fields.some((field) => field.name === name))
      db.exec(
        'ALTER TABLE media ADD COLUMN ' +
          name +
          (name === 'sortTime' || name === 'lat' || name === 'lon'
            ? ' REAL'
            : name === 'gps_checked'
              ? ' INTEGER NOT NULL DEFAULT 0'
              : ' TEXT'),
      )
  options.logger?.attachDb(db)
  const workload = createWorkload(db, {
    diskLow: space.diskLow,
    sample: previewOptions?.sample,
    scanMs: scanDelayMs,
    previewMs: previewOptions?.delayMs,
  })
  let mounts, previews
  try {
    mounts = mountStore(db, configs, database, options.desktop)
    if (previewOptions) previews = createPreviews(db, cache, openMedia, previewOptions, workload)
  } catch (error) {
    db.close()
    throw error
  }
  // Stage only new and changed metadata. A failed walk never replaces a
  // good catalog. Unchanged entries cost a single integer in the temporary set.
  db.exec(`DROP INDEX IF EXISTS media_order;
    DROP INDEX IF EXISTS media_video_order;
    CREATE INDEX IF NOT EXISTS timeline ON media(-sortTime,name,id) WHERE parent IS NULL;
    CREATE INDEX IF NOT EXISTS live_assets ON media(mount,cid) WHERE cid IS NOT NULL;
    CREATE INDEX IF NOT EXISTS media_gps ON media(lat,lon) WHERE parent IS NULL AND lat IS NOT NULL AND lon IS NOT NULL;
    CREATE TEMP TABLE staging AS SELECT * FROM media WHERE 0;
    CREATE UNIQUE INDEX temp.staging_ids ON staging(id);
    CREATE TEMP TABLE seen(rid INTEGER PRIMARY KEY);
    CREATE TEMP TABLE pairs(photo TEXT PRIMARY KEY,video TEXT UNIQUE)`)
  // A third file may be a preserved edit. Only resolve the precise sibling
  // pattern within one mount and one Apple ID. Never infer a pair from names alone.
  db.function('onepic_old_sibling', { deterministic: true }, (photo, video, extra) => {
    if (!photo || !video || !extra || dirname(photo) !== dirname(video) || dirname(photo) !== dirname(extra))
      return 0
    const stem = (p) => p.slice(0, -extname(p).length)
    return Number(stem(photo) === stem(video) && stem(extra) === stem(photo) + '-old')
  })
  const put = db.prepare(`INSERT INTO staging
    (id,path,name,type,bytes,modified,date,mount,version,sortTime,details,cid,lat,lon,gps_checked)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
  const keep = db.prepare('INSERT INTO seen VALUES(?)')
  const previous = db.prepare('SELECT rowid AS rid,version,mount,path,sortTime FROM media WHERE id=?')
  const get = db.prepare('SELECT * FROM media WHERE id=?')
  const collections = collectionStore(db, (dirs) => rules.albumDeleted(dirs), mounts)
  const pages = mediaPages(db, present)
  const order = ' ORDER BY -sortTime,name,id LIMIT 128'
  const first = db.prepare('SELECT * FROM media WHERE parent IS NULL' + order)
  const next = db.prepare(
    'SELECT * FROM media WHERE parent IS NULL AND -sortTime>=? AND (-sortTime,name,id) > (?,?,?)' + order,
  )
  let ready = false
  let revision = 0
  let backgroundRevision = 0
  const rules = folderRules(db, mounts, types, {
    ...options,
    // A bare path used by the standalone reader has no folder-management UI.
    adoptSelections: Array.isArray(directory) || options.containerPaths || options.folderManagement,
    covers: () => previews?.installed,
  })
  const filing = filingStore(db, mounts, rules, () => {
    backgroundRevision = ++revision
  })
  rules.upgradeNestedAlbumNames()
  const incoming = uploads(db, filing, types, space)
  let lastScan,
    syncedAt = null,
    scanFailed = false,
    walking = false,
    retryAt = 0
  // Resolve each path again when serving a file. Never accept a user-supplied path.
  async function access(root, path) {
    if ((await realpath(path)) !== path || !inside(root.path, path)) throw Error('Outside library')
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = await handle.stat()
      if (!stat.isFile() || (await realpath(path)) !== path) throw Error('Not a regular media file')
      return { handle, stat, stamp: version(await handle.stat({ bigint: true })) }
    } catch (error) {
      await handle.close()
      throw error
    }
  }
  async function scan(changedRoot, scheduled = false, edit) {
    filing.recover()
    walking = true
    try {
      await walk(changedRoot, scheduled, edit)
      scanFailed = !!lastScan?.unavailable
      if (!scanFailed) syncedAt = Date.now()
    } catch (err) {
      scanFailed = true
      throw err
    } finally {
      walking = false
    }
  }
  async function walk(changedRoot, scheduled, edit) {
    const batch = rules.scan(edit, changedRoot)
    const entries = []
    const stats = { added: 0, updated: 0, removed: 0, reused: 0, live: 0 }
    let walked = 0,
      opened = 0
    function flush() {
      db.exec('BEGIN')
      try {
        for (const row of entries)
          if (typeof row === 'number') keep.run(row)
          else put.run(...row)
        db.exec('COMMIT')
        entries.length = 0
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    }
    async function visit(root, folder, decide) {
      let collect = decide ? decide(folder) : true,
        checked = false
      if (collect === 'skip') return
      if ((await realpath(folder)) !== folder) throw Error('Directory changed')
      for await (const dirent of await opendir(folder)) {
        if (scheduled && (closed || space.diskLow())) throw Error('Automatic scan interrupted')
        if (scanDelayMs && ++walked % 512 === 0) await sleep(workload.plan().scanMs)
        if (dirent.isSymbolicLink() || dirent.name.startsWith('.')) continue
        // QTS can expose recycle bins and snapshots inside a shared folder.
        if (dirent.isDirectory() && !visibleChild(dirent.name, options.desktop)) continue
        const path = join(folder, dirent.name)
        if (dirent.isDirectory()) {
          await visit(root, path, decide)
          continue
        }
        const ext = extname(path).toLowerCase()
        const type =
          types.get(ext) ??
          (options.desktop && { '.m4v': 'video/mp4', '.tiff': 'image/tiff', '.tif': 'image/tiff' }[ext])
        if (!dirent.isFile() || !type) continue
        if (!collect && !checked) {
          collect = decide(folder, true)
          checked = true
        }
        if (!collect) continue
        const alias = filing.identity(root.id, path)
        const id = alias.id
        const prev = previous.get(id)
        const info = prev && (await lstat(path, { bigint: true }))
        if (
          prev &&
          prev.mount === root.id &&
          prev.path === path &&
          prev.sortTime !== null &&
          info.isFile() &&
          (alias.physical === version(info) ? alias.logical : version(info)) === prev.version
        ) {
          entries.push(prev.rid)
          stats.reused++
        } else {
          if (scanDelayMs && ++opened % 64 === 0) await sleep(workload.plan().scanMs)
          const { handle, stat, stamp } = await access(root, path)
          try {
            const { contentId, lat, lon, ...metadata } = await readMetadata(handle, stat.size, type)
            if (version(await handle.stat({ bigint: true })) !== stamp)
              throw Error('File changed during scan')
            const time = metadata.takenAt
              ? Date.parse(metadata.takenAt + 'Z')
              : stat.mtimeMs - stat.mtime.getTimezoneOffset() * 60000
            const details = JSON.stringify(metadata)
            entries.push([
              id,
              path,
              dirent.name,
              type,
              stat.size,
              stat.mtimeMs,
              new Date(time).toISOString().slice(0, 10),
              root.id,
              alias.physical === stamp ? alias.logical : stamp,
              time,
              details === '{}' ? null : details,
              contentId ? key(contentId) : null,
              lat ?? null,
              lon ?? null,
              1,
            ])
            if (prev) stats.updated++
            else stats.added++
          } finally {
            await handle.close()
          }
        }
        if (entries.length >= 128) flush()
      }
    }
    db.exec('DELETE FROM staging; DELETE FROM seen; DELETE FROM pairs')
    const visited = []
    for (const root of mounts.roots) {
      if (!root.mode) continue
      mounts.verify(root)
      for (const choice of root.selection) {
        let folder
        try {
          folder = target(root, choice)
        } catch (error) {
          if (scheduled || root === changedRoot) throw error
          // Never fall back to scanning a parent or a replacement directory.
          stats.unavailable = (stats.unavailable ?? 0) + 1
          continue
        }
        await visit(root, folder, batch.start(root, choice))
        visited.push([root, choice])
      }
    }
    if (entries.length) flush()
    for (const root of mounts.roots) if (root.mode) mounts.verify(root)
    for (const [root, choice] of visited) target(root, choice)
    if (scheduled && (closed || space.diskLow())) throw Error('Automatic scan interrupted')
    mounts.reconcile()
    db.exec('BEGIN IMMEDIATE')
    try {
      if (changedRoot) mounts.persist(changedRoot)
      batch.commit()
      if (batch.stats.addedFolders || batch.stats.readOnlyFolders) Object.assign(stats, batch.stats)
      stats.removed = db
        .prepare(
          `DELETE FROM media WHERE rowid NOT IN (SELECT rid FROM seen)
        AND id NOT IN (SELECT id FROM staging)`,
        )
        .run().changes
      db.exec(`DELETE FROM ocr_jobs WHERE id IN (
          SELECT m.id FROM staging s JOIN media m ON m.id=s.id WHERE m.version IS NOT s.version
        );
        INSERT OR REPLACE INTO media SELECT * FROM staging;
        DELETE FROM seen`)
      // A shared identifier is sufficient across folders of one mount, but
      // never across mounts or for ambiguous copies of a pair.
      if (livePhotos) {
        stats.live = db
          .prepare(
            `INSERT INTO pairs
          SELECT max(CASE WHEN type IN ('image/jpeg','image/heic','image/heif') THEN id END) AS photoId,
                 max(CASE WHEN type IN ('video/quicktime','video/mp4') THEN id END) AS videoId
          FROM media WHERE cid IS NOT NULL GROUP BY mount,cid
          HAVING count(*)=2 AND photoId IS NOT NULL AND videoId IS NOT NULL`,
          )
          .run().changes
        // Exactly two photos and one video. Keep the -old photo independently
        // visible, including its album membership, favorites and recognition.
        stats.live += db.prepare(`WITH triples AS (
          SELECT mount,cid FROM media WHERE cid IS NOT NULL GROUP BY mount,cid
          HAVING count(*)=3 AND sum(type IN ('video/quicktime','video/mp4'))=1
        )
        INSERT INTO pairs
        SELECT p.id,v.id FROM triples t
        JOIN media p USING(mount,cid)
        JOIN media v USING(mount,cid)
        JOIN media e USING(mount,cid)
        WHERE p.type IN ('image/jpeg','image/heic','image/heif')
          AND v.type IN ('video/quicktime','video/mp4')
          AND e.type IN ('image/jpeg','image/heic','image/heif') AND e.id<>p.id
          AND onepic_old_sibling(p.path,v.path,e.path)`).run().changes
      }
      db.exec(`UPDATE media SET motion=(SELECT video FROM pairs WHERE photo=media.id),
            parent=(SELECT photo FROM pairs WHERE video=media.id)
          WHERE cid IS NOT NULL AND (motion IS NOT (SELECT video FROM pairs WHERE photo=media.id)
            OR parent IS NOT (SELECT photo FROM pairs WHERE video=media.id));
          DELETE FROM pairs`)
      incoming.reconcile()
      filing.reconcile()
      rules.reconcile()
      const automatic = registry.priority.policy().automatic && (stats.added > 0 || stats.updated > 0)
      if (automatic) ocr.onScan()
      vision.onScan(automatic)
      duplicates.onScan(automatic)
      scenes.onScan(automatic)
      faces.onScan(automatic)
      db.exec('DELETE FROM staging; COMMIT')
      lastScan = stats
      uploaded.clear()
      clearTimeout(uploadTimer)
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
    const desktop = options.desktop
    if (desktop?.legacy && !desktop.offline?.length && !stats.unavailable) {
      try {
        importPreviewLists(db, mounts, collections, desktop.legacy)
        desktop.legacy = null
        desktop.imported?.()
      } catch {
        /* Leave the 0.1 data intact so a later launch can retry. */
      }
    }
    // Background scans must not invalidate an in-progress page on a quiet library.
    if (
      !scheduled ||
      stats.added ||
      stats.updated ||
      stats.removed ||
      stats.addedFolders ||
      stats.readOnlyFolders
    ) {
      revision++
      backgroundRevision = revision
    }
    if (!scheduled) schedule.prepared()
    previews?.reconcile()
    ocr.reconcile()
    vision.reconcile(true)
    duplicates.reconcile(true)
    scenes.reconcile(true)
    faces.reconcile(true)
    ready = true
  }

  function present({ id, name, type, date, bytes, path, mount, version, details, motion, parent, lat, lon }, scope) {
    const root = mounts.roots.find((r) => r.id === mount)
    const url = '/api/file/' + id
    const video = type.startsWith('video/')
    const clip = motion && get.get(motion)
    const placement = filing.notify({ id, mount, path, version, parent }, scope)
    const tags = collections.memberships(id, motion, mount, scope)
    const display = isHeif(type) && previews ? '/api/v1/display/' + id + '/' + version + '.jpg' : undefined
    return {
      id,
      title: name,
      origin: 'disk',
      date,
      bytes,
      video,
      url,
      poster: previews?.installed
        ? '/api/v1/previews/' + id + '/' + version + '.jpg'
        : video
          ? undefined
          : (display ?? url),
      ...(tags.length > 0 && { collections: tags }),
      ...(details && { camera: JSON.parse(details) }),
      ...(lat != null && lon != null && { gps: { lat, lon } }),
      ...(display && { display }),
      ...(clip && {
        live: {
          id: clip.id,
          title: clip.name,
          bytes: clip.bytes,
          url: '/api/file/' + clip.id,
          fallback: previews ? '/api/v1/motion/' + clip.id + '/' + clip.version + '.mp4' : undefined,
        },
      }),
      ...(scope ? {} : { folder: root.name, relativeName: relative(root.path, path) }),
      version,
      ...placement,
      writable: placement.canFile && root.mode === 'rw' && !motion && !parent,
    }
  }
  // Use a stable cursor and release each SQLite statement before yielding to a
  // slow reader. Never silently combine two revisions in a single response.
  function* batches() {
    const snapshot = revision
    let cursor
    for (;;) {
      if (snapshot !== revision) throw Error('Catalog changed during transfer')
      const page = cursor ? next.all(...cursor) : first.all()
      if (!page.length) return
      const last = page.at(-1)
      cursor = [-last.sortTime, -last.sortTime, last.name, last.id]
      yield page.map((row) => present(row))
    }
  }
  function* json() {
    let prefix = '['
    for (const page of batches()) {
      yield prefix + page.map((row) => JSON.stringify(row)).join(',')
      prefix = ','
    }
    yield prefix === '[' ? '[]' : ']'
  }
  const list = () => Array.from(batches()).flat()
  async function openMedia(id, expectedVersion) {
    const row = get.get(id)
    if (!row || (expectedVersion && row.version !== expectedVersion)) return null
    const root = mounts.get(row.mount)
    if (!matchesScope(root, row.path)) return null
    const { handle, stat, stamp } = await access(root, row.path)
    if (
      filing.logical(id, stamp) !== row.version ||
      row.bytes !== stat.size ||
      row.modified !== stat.mtimeMs
    ) {
      await handle.close()
      return null
    }
    return {
      handle,
      size: stat.size,
      type: row.type,
      paired: !!row.parent,
      reopen: () => openMedia(id, row.version),
    }
  }
  const registry = taskRegistry(db)
  const ocr = createTextIndex(db, openMedia, recognizer, registry, mounts, workload, ai, Boolean(previews))
  const vision = createVision(db, openMedia, registry, mounts, workload, ai, previewOptions?.render)
  const faces = createFaces(db, openMedia, registry, mounts, workload, ai, previewOptions?.render)
  // Track logical index bytes incrementally, including existing 0.10 results.
  // Do not fetch every OCR preview or traverse the database on a monitor refresh.
  db.exec(`CREATE TABLE IF NOT EXISTS plugin_usage(plugin TEXT PRIMARY KEY,bytes INTEGER NOT NULL);
    INSERT OR IGNORE INTO plugin_usage VALUES('vision',0);
    INSERT OR IGNORE INTO plugin_usage VALUES('video',0);
    INSERT OR IGNORE INTO plugin_usage VALUES('faces',0);
    CREATE TRIGGER IF NOT EXISTS faces_bytes_add AFTER INSERT ON faces BEGIN
      UPDATE plugin_usage SET bytes=bytes+length(NEW.embedding)+48 WHERE plugin='faces';
    END;
    CREATE TRIGGER IF NOT EXISTS faces_bytes_del AFTER DELETE ON faces BEGIN
      UPDATE plugin_usage SET bytes=max(0,bytes-length(OLD.embedding)-48) WHERE plugin='faces';
    END;
    CREATE TRIGGER IF NOT EXISTS video_bytes_add AFTER INSERT ON video_vectors BEGIN
      UPDATE plugin_usage SET bytes=bytes+length(NEW.embedding) WHERE plugin='video';
    END;
    CREATE TRIGGER IF NOT EXISTS video_bytes_del AFTER DELETE ON video_vectors BEGIN
      UPDATE plugin_usage SET bytes=bytes-length(OLD.embedding) WHERE plugin='video';
    END;
    CREATE TRIGGER IF NOT EXISTS ocr_bytes_add AFTER INSERT ON ocr_hits BEGIN
      UPDATE plugin_usage SET bytes=bytes+octet_length(NEW.text)+length(NEW.preview) WHERE plugin='ocr';
    END;
    CREATE TRIGGER IF NOT EXISTS ocr_bytes_upd AFTER UPDATE OF preview ON ocr_hits BEGIN
      UPDATE plugin_usage SET bytes=bytes+length(NEW.preview)-length(OLD.preview) WHERE plugin='ocr';
    END;
    CREATE TRIGGER IF NOT EXISTS ocr_bytes_del AFTER DELETE ON ocr_hits BEGIN
      UPDATE plugin_usage SET bytes=bytes-octet_length(OLD.text)-length(OLD.preview) WHERE plugin='ocr';
    END;
    CREATE TRIGGER IF NOT EXISTS vector_bytes AFTER UPDATE OF embedding ON vision_jobs BEGIN
      UPDATE plugin_usage SET bytes=bytes+length(NEW.embedding)-coalesce(length(OLD.embedding),0) WHERE plugin='vision';
    END;
    CREATE TRIGGER IF NOT EXISTS vector_del AFTER DELETE ON vision_jobs WHEN OLD.embedding IS NOT NULL BEGIN
      UPDATE plugin_usage SET bytes=bytes-length(OLD.embedding) WHERE plugin='vision';
    END;`)
  if (!db.prepare("SELECT 1 FROM plugin_usage WHERE plugin='ocr'").get())
    db.exec(
      "INSERT INTO plugin_usage SELECT 'ocr',coalesce(sum(octet_length(text)+length(preview)),0) FROM ocr_hits",
    )
  const duplicates = createDuplicates(db, openMedia, registry, mounts, workload)
  const scenes = createScenes(db, openMedia, registry, mounts, workload)
  const insights = createInsights(db, ocr, faces)
  const usage = db.prepare('SELECT * FROM plugin_usage')
  // Serialize scans and filesystem mutations to prevent stale scan commits.
  let tail = Promise.resolve()
  let uploadTimer
  const uploaded = new Set()
  function afterUpload(actor) {
    // A client normally requests one scan at batch completion. Also flush
    // completed items if the phone disconnects before sending that request.
    uploaded.add(actor)
    clearTimeout(uploadTimer)
    uploadTimer = setTimeout(() => {
      if (!closed && uploaded.size && !space.diskLow()) void prepare(false).catch(() => {})
    }, 30000)
    uploadTimer.unref()
  }
  let closed = false
  let batchImport = null
  const overlapsQueued = (mountId, rel = '') => {
    if (!batchImport?.running) return false
    const pending = batchImport.pending.slice(batchImport.done)
    return pending.some(
      (p) =>
        p.mount === mountId &&
        (!p.relative ||
          !rel ||
          p.relative === rel ||
          rel.startsWith(p.relative + '/') ||
          p.relative.startsWith(rel + '/')),
    )
  }
  const batchSnapshot = () => {
    if (!batchImport) return null
    const pending = batchImport.running ? batchImport.pending.slice(batchImport.done) : []
    return {
      id: batchImport.id,
      running: batchImport.running,
      cancelled: batchImport.cancelled,
      total: batchImport.total,
      done: batchImport.done,
      addedTargets: batchImport.addedTargets,
      addedFolders: batchImport.addedFolders,
      addedMedia: batchImport.addedMedia,
      skipped: batchImport.skipped,
      failed: batchImport.failed,
      current: batchImport.current,
      startedAt: batchImport.startedAt,
      finishedAt: batchImport.finishedAt,
      errors: batchImport.errors.slice(0, 20),
      pendingTargets: pending,
      pendingMounts: [...new Set(pending.filter((p) => !p.relative).map((p) => p.mount))],
    }
  }

  async function runBatchImport(job, items, kind) {
    try {
      for (const item of items) {
        if (closed || job.cancelled) break
        job.current = item.label
        try {
          await exclusive(async () => {
            if (closed || job.cancelled) return
            const inv = await rules.preview({ mount: item.mount, base: item.base })
            if (inv.resume) {
              await rules.configure(
                {
                  mount: inv.root.id,
                  revision: inv.root.version,
                  base: inv.base,
                  resume: true,
                  changes: [],
                },
                () => !closed,
                scan,
              )
              job.addedTargets++
              job.addedMedia += lastScan?.added ?? 0
              return
            }
            if (!inv.rows.length || (kind === 'inbox' && inv.rows.every((r) => !r.canWrite))) {
              job.skipped++
              return
            }
            const changes = inv.rows.map((r) => {
              const role = r.canWrite ? kind : 'album'
              const qualified = r.path
                ? [inv.root.name, ...r.path.split('/').filter(Boolean)].join(' - ')
                : inv.root.name
              return {
                path: r.path,
                token: r.token,
                role,
                name: qualified.slice(0, 100),
                access: !r.canWrite ? 'ro' : role === 'inbox' ? 'rw' : 'ro',
              }
            })
            await rules.configure(
              {
                mount: inv.root.id,
                base: inv.base,
                revision: inv.root.version,
                confirmRemove: false,
                confirmWrite: changes.some((c) => c.access === 'rw'),
                changes,
              },
              () => !closed,
              scan,
            )
            job.addedTargets++
            job.addedFolders += inv.rows.length
            job.addedMedia += lastScan?.added ?? 0
          })
        } catch (err) {
          job.failed++
          if (job.errors.length < 20)
            job.errors.push({ label: item.label, error: err?.message || '导入失败' })
        } finally {
          job.done++
        }
        // Yield briefly so interactive requests (page browsing, status checks) stay responsive.
        await sleep(10)
      }
    } finally {
      job.running = false
      job.current = null
      job.finishedAt = Date.now()
    }
  }

  function exclusive(fn) {
    const result = tail.then(() => {
      if (closed) throw Error('Library closed')
      return fn()
    })
    tail = result.catch(() => {})
    return result
  }
  let scanning = false
  const schedule = maintenance(
    db,
    space,
    (allowed) =>
      exclusive(async () => {
        if (!allowed()) return
        scanning = true
        try {
          await scan(undefined, true)
        } finally {
          scanning = false
        }
      }),
    options,
    !!previews?.status().auto.enabled,
  )
  let preparing
  function prepare(cached = false) {
    if (cached && ready) {
      // Never block interactive gallery/folder reads behind exclusive write scans.
      try {
        for (const root of mounts.roots) if (root.mode) mounts.verify(root)
        return Promise.resolve()
      } catch (err) {
        return Promise.reject(err)
      }
    }
    if (!preparing) {
      preparing = exclusive(scan).finally(() => {
        preparing = undefined
      })
    }
    return preparing
  }
  let mapBackfillState = { running: false, done: 0, total: 0, found: 0 }
  function mapPoints(scope) {
    const whereScope = scope ? ' AND ' + scope.visible : ''
    const sqlPrefix = scope ? scope.withRoots : ''
    const args = scope ? [scope.json] : []
    const rows = db
      .prepare(
        sqlPrefix +
          `SELECT id,name,type,date,version,lat,lon FROM media
           WHERE parent IS NULL AND lat IS NOT NULL AND lon IS NOT NULL ${whereScope}
           ORDER BY -sortTime, id`,
      )
      .all(...args)
    const pending = db
      .prepare(
        sqlPrefix +
          `SELECT count(*) n FROM media WHERE parent IS NULL AND gps_checked=0 ${whereScope}`,
      )
      .get(...args).n
    const usePreview = Boolean(previews?.installed)
    const points = rows.map((r) => {
      const video = r.type.startsWith('video/')
      const display = isHeif(r.type) && previews ? '/api/v1/display/' + r.id + '/' + r.version + '.jpg' : undefined
      return {
        id: r.id,
        lat: r.lat,
        lon: r.lon,
        date: r.date,
        title: r.name,
        video,
        poster: usePreview
          ? '/api/v1/previews/' + r.id + '/' + r.version + '.jpg'
          : video
            ? undefined
            : (display ?? '/api/file/' + r.id),
      }
    })
    return {
      points,
      total: points.length,
      pending,
      backfill: { ...mapBackfillState },
    }
  }
  function startMapBackfill() {
    if (mapBackfillState.running) return { ...mapBackfillState }
    const total = db.prepare('SELECT count(*) n FROM media WHERE parent IS NULL AND gps_checked=0').get().n
    if (!total) return { running: false, done: 0, total: 0, found: 0 }
    mapBackfillState = { running: true, done: 0, total, found: 0 }
    options.logger?.info('map', 'starting incremental gps backfill', { total })
    const batchStmt = db.prepare(
      'SELECT id,version,type FROM media WHERE parent IS NULL AND gps_checked=0 LIMIT 32',
    )
    const markStmt = db.prepare('UPDATE media SET lat=?, lon=?, gps_checked=1 WHERE id=? AND version=?')
    const markOnlyStmt = db.prepare('UPDATE media SET gps_checked=1 WHERE id=?')
    void (async () => {
      try {
        while (!closed) {
          const rows = batchStmt.all()
          if (!rows.length) break
          const updates = []
          for (const row of rows) {
            if (closed) break
            let lat = null,
              lon = null
            const openedFile = await openMedia(row.id, row.version).catch(() => null)
            if (openedFile) {
              try {
                const meta = await readMetadata(openedFile.handle, openedFile.size, openedFile.type)
                if (meta.lat !== undefined && meta.lon !== undefined) {
                  lat = meta.lat
                  lon = meta.lon
                  mapBackfillState.found++
                }
              } catch {
              } finally {
                await openedFile.handle.close()
              }
              updates.push({ id: row.id, version: row.version, lat, lon, ok: true })
            } else {
              updates.push({ id: row.id, version: row.version, ok: false })
            }
            mapBackfillState.done++
          }
          if (!closed && updates.length) {
            db.exec('BEGIN')
            try {
              for (const u of updates) {
                if (u.ok) markStmt.run(u.lat, u.lon, u.id, u.version)
                else markOnlyStmt.run(u.id)
              }
              db.exec('COMMIT')
            } catch (err) {
              db.exec('ROLLBACK')
              throw err
            }
          }
          await sleep(15)
        }
        options.logger?.info('map', 'gps backfill finished', {
          done: mapBackfillState.done,
          found: mapBackfillState.found,
        })
      } catch (err) {
        options.logger?.error('map', 'gps backfill failed', { error: err })
      } finally {
        mapBackfillState.running = false
      }
    })()
    return { ...mapBackfillState }
  }

  return {
    mapPoints,
    startMapBackfill,
    ocr,
    vision,
    faces,
    duplicates,
    scenes,
    faceBatch: (data) => exclusive(() => faces.batch(data)),
    facePeople: (owner, scope, data) =>
      faces.people(owner, scope, data, previews?.installed && previews.mode !== 'paused'),
    facePersonMedia(owner, scope, data) {
      return faces.personMedia(owner, scope, data, this.describe)
    },
    faceManage: (owner, scope, data) => exclusive(() => faces.manage(owner, scope, data)),
    sceneBatch: (data) => exclusive(() => scenes.batch(data)),
    async insights(data, scope, owner = '') {
      const { id, version } = data
      if (scope && !scope.allows(id)) return null
      const file = await openMedia(id, version).catch(() => null)
      if (!file) return null
      await file.handle.close()
      if (file.paired || get.get(id)?.parent || (scope && !scope.unchanged())) return null
      const item = this.describe(id, scope)
      if (!item || item.version !== version) return null
      return insights(item, data, scope, this.describe, previews?.installed && previews.mode !== 'paused', owner)
    },
    duplicateBatch: (data) => exclusive(() => duplicates.batch(data)),
    duplicateGroups(data) {
      return duplicates.groups(data, this.describe)
    },
    accounts: (options) =>
      accounts(db, mounts, db.prepare('SELECT mount,path,motion,parent FROM media WHERE id=?'), {
        database,
        ...options,
      }),
    pluginBytes: () => Object.fromEntries(usage.all().map((row) => [row.plugin, row.bytes])),
    schedule,
    locations: () =>
      mounts.roots.map((root) => ({
        id: root.id,
        name: root.name,
        mode: root.mode,
        selected: root.selection.map((f) => f.relative),
        containerPath: options.containerPaths ? root.path : undefined,
      })),
    failures(data) {
      return exclusive(() => registry.failures(data, this.describe))
    },
    queuePolicy: registry.priority.policy,
    priorities: registry.priority.list,
    reorder: (data) => exclusive(() => registry.priority.change(data)),
    visionBatch: (data) => exclusive(() => (data.target === 'video' ? vision.video : vision).batch(data)),
    sync: () => ({
      previews: previews?.mode,
      at: syncedAt,
      serverTime: Date.now(),
      failed: scanFailed,
      scanning: walking,
      stats: lastScan,
      retryAt,
      next: schedule.status().next,
      minutes: schedule.status().minutes,
    }),
    async manual() {
      if (!preparing && (walking || Date.now() < retryAt)) return false
      try {
        await prepare(false)
        return true
      } finally {
        retryAt = Date.now() + 15000
      }
    },
    workload,
    batch: (data) => exclusive(() => ocr.batch(data)),
    previews,
    open: openMedia,
    prepare,
    collections,
    filing,
    async upload(data, scope, actor, valid = () => true) {
      if (data.action === 'sync') {
        check(valid(), 401)
        if (uploaded.has(actor)) await prepare(false)
        return { ok: true }
      }
      return exclusive(async () => {
        const result = await incoming.apply(data, scope, actor, valid)
        if (result.saved) afterUpload(actor)
        return result
      })
    },
    async organize(data, scope, actor, valid = () => true) {
      if (
        ['batchImportStatus', 'batchImportCancel', 'batchImportDismiss', 'batchImportStart'].includes(
          data.action,
        )
      ) {
        check(valid(), 401)
        check(!scope, 403)
        if (data.action === 'batchImportStatus') return { job: batchSnapshot() }
        if (data.action === 'batchImportCancel') {
          if (batchImport?.running) batchImport.cancelled = true
          return { job: batchSnapshot() }
        }
        if (data.action === 'batchImportDismiss') {
          if (batchImport && !batchImport.running) batchImport = null
          return { job: batchSnapshot() }
        }
        if (batchImport?.running) throw Object.assign(Error('已有批量导入任务正在进行'), { status: 409 })
        const kind = data.kind === 'inbox' ? 'inbox' : 'album'
        check(Array.isArray(data.items) && data.items.length > 0 && data.items.length <= 500, 400)
        const items = data.items.map((item) => {
          check(item && typeof item.mount === 'string' && item.mount.length > 0, 400)
          const label =
            typeof item.label === 'string' && item.label.trim() ? item.label.trim().slice(0, 80) : item.mount
          return {
            mount: item.mount,
            base:
              item.base && typeof item.base.relative === 'string' && typeof item.base.token === 'string'
                ? { relative: item.base.relative, token: item.base.token }
                : undefined,
            label,
          }
        })
        const job = {
          id: Date.now(),
          running: true,
          cancelled: false,
          total: items.length,
          done: 0,
          addedTargets: 0,
          addedFolders: 0,
          addedMedia: 0,
          skipped: 0,
          failed: 0,
          current: items[0].label,
          startedAt: Date.now(),
          finishedAt: null,
          errors: [],
          pending: items.map((it) => ({
            mount: it.mount,
            relative: it.base?.relative ?? '',
            label: it.label,
          })),
        }
        batchImport = job
        void runBatchImport(job, items, kind)
        return { job: batchSnapshot() }
      }
      if (data.action === 'directories' || data.action === 'previewFolders') {
        check(valid(), 401)
        check(!scope, 403)
        if (!ready) await prepare(true)
        if (data.action === 'directories') return { ...rules.list(), scannedAt: syncedAt }
        if (overlapsQueued(data.mount, data.base?.relative ?? ''))
          throw Object.assign(Error('该目录正在后台导入队列中，请等待完成'), { status: 409 })
        const result = await rules.preview(data)
        check(valid(), 401)
        return result
      }
      await prepare(true)
      return exclusive(async () => {
        check(valid(), 401)
        filing.recover()
        if (
          ['saveFolders', 'dismissFolder', 'removeEmpty', 'detachLegacy'].includes(data.action)
        ) {
          check(!scope, 403)
          if (data.action === 'saveFolders') {
            if (overlapsQueued(data.mount, data.base?.relative ?? ''))
              throw Object.assign(Error('该目录正在后台导入队列中，请等待完成'), { status: 409 })
            return rules.configure(data, valid, scan)
          }
          if (data.action === 'dismissFolder') return rules.dismiss(data)
          const result =
            data.action === 'detachLegacy' ? rules.detachLegacy(data) : await rules.removeEmpty(data, valid)
          backgroundRevision = ++revision
          return result
        }
        if (data.action === 'state') return filing.list(scope, data.source)
        if (data.action === 'pending')
          return { items: filing.pending(scope, data.limit, data.source).map((r) => present(r, scope)) }
        return filing.apply(data, scope, actor) ?? { ok: true }
      })
    },
    page: (data, scope) =>
      pages.page(data, [revision, data?.collection ? collections.current() : 0, scope?.key], scope),
    totalVideos: pages.totalVideos,
    counts: pages.counts,
    scanStats: () => lastScan,
    backgroundRevision: () => backgroundRevision,
    describe(id, scope) {
      if (scope && !scope.allows(id)) return null
      const row = get.get(id)
      if (!ready || !row) return null
      const root = mounts.get(row.mount)
      return matchesScope(root, row.path) ? present(row, scope) : null
    },
    json,
    scan: () =>
      exclusive(async () => {
        await scan()
        return list()
      }),
    folders: () => ({
      ...mounts.status(options.containerPaths),
      ...(rules.notices() ? { notices: rules.notices() } : {}),
    }),
    attach: (config, valid, selectOnly = false) =>
      exclusive(async () => {
        if (!options.desktop || !valid()) throw Object.assign(Error(), { status: 403 })
        prepareState([config], database)
        const existing = mounts.roots.find((r) => r.path === config.path)
        if (existing) {
          mounts.verify(existing)
          const previous = { ...existing }
          existing.capable = config.allowWrite === true
          existing.nativeId = config.nativeId
          mounts.verify(existing)
          try {
            if (selectOnly && existing.allowWrite) return existing.id
            if (!config.preferWrite && existing.mode) existing.mode = 'ro'
            // Renew the grant without widening a selection or escalating the saved mode.
            ready = false
            await scan(existing)
            return existing.id
          } catch (err) {
            Object.assign(existing, previous)
            if (!config.preferWrite || !config.allowWrite) {
              existing.mode = 'ro'
              mounts.persist(existing)
            }
            throw err
          }
        }
        const root = mounts.register(config, true)
        try {
          if (selectOnly) {
            root.preferWrite = !!config.preferWrite
            root.selection = []
            root.mode = null
            mounts.persist(root)
            return root.id
          }
          ready = false
          await scan(root)
          return root.id
        } catch (err) {
          mounts.roots.splice(mounts.roots.indexOf(root), 1)
          throw err
        }
      }),
    browse: mounts.browse,
    mount: (id, data, includeList = true) =>
      exclusive(async () => {
        const undo = mounts.setMode(id, data)
        ready = false
        const pending = ++revision
        try {
          const root = mounts.get(id)
          await scan(root)
          if (options.desktop && root.mode === null) {
            mounts.roots.splice(mounts.roots.indexOf(root), 1)
            options.desktop.forget(root.nativeId)
          }
          if (includeList) return list()
        } catch (err) {
          if (revision === pending) undo()
          throw err
        }
      }),
    modify: (id, action, data, scope, valid = () => true) =>
      exclusive(() => {
        if (!['trash', 'restore', 'purge'].includes(action)) throw Error('Unknown action')
        const trashing = action === 'trash'
        const row = trashing ? get.get(id) : db.prepare('SELECT * FROM trash WHERE id=?').get(id)
        if (trashing && (row?.motion || row?.parent))
          throw Object.assign(Error('Live Photo pairs are protected'), { status: 409 })
        check(row, 404)
        check(valid(), 401)
        if (scope) check(action !== 'purge' && (!trashing || scope.allows(row.id)), 403)
        filing.checkSource(row, scope)
        if (trashing) {
          check(data?.version === row.version && (!scope || data.location === filing.details(row).location))
          if (data.location) check(data.location === filing.details(row).location)
          const v = filing.details(row).physical
          mounts.modify({ ...row, version: v }, action, { ...data, version: v })
        } else mounts.modify(row, action, data)
        revision++
        if (action === 'restore') ready = false
        if (trashing) {
          db.prepare('DELETE FROM media WHERE id=?').run(id)
          previews?.remove(id)
          ocr.reconcile()
          vision.reconcile()
          faces.reconcile()
          duplicates.reconcile()
          scenes.reconcile()
          if (!scope) return rules.completion(row)
        }
      }),
    close() {
      closed = true
      clearTimeout(uploadTimer)
      schedule.close()
      previews?.close()
      ocr.close()
      vision.close()
      faces.close()
      duplicates.close()
      scenes.close()
      registry.close()
      workload.close()
      if (scanning) void tail.then(() => db.close())
      else db.close()
    },
  }
}

// Single byte ranges including suffix and open-ended ranges, for browser seeking.
export function byteRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header)
  if (!m || (!m[1] && !m[2])) return null
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]))
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1
  return start <= end && start < size ? { start, end } : null
}
