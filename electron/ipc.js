const { ipcMain, dialog, app } = require('electron');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');

const config = require('./config');
const cryptoLib = require('./crypto');
const db = require('./db');
const { hashMedia, hammingDistance } = require('./phash');
const { getMime, getMediaType, isSupported } = require('./mime');

const { getFfmpegPath } = require('./ffmpeg');
const ffmpegPath = getFfmpegPath();
const { getGifDuration } = require('./gif');
const videoFix = require('./videoFix');
const { clearMediaCache } = require('./mediaCache');

// 最近一次导入使用的最大 imported_at。下一次导入必须从它之上开始，
// 否则新一批媒体会被排到旧媒体下面。
let lastImportStamp = 0;

// ---- Helpers ----

// Append a line to the diagnostic log in userData so stuck flows can be traced
function logStep(...args) {
  try {
    const logPath = path.join(app.getPath('userData'), 'ipc.log');
    const line = `[${new Date().toISOString()}] ${args
      .map((a) => (typeof a === 'string' ? a : JSON.stringify(a)))
      .join(' ')}\n`;
    fs.appendFileSync(logPath, line);
  } catch {}
}

function safeName(name) {
  // strip path separators / unsafe chars for stored filename
  return name.replace(/[\\/:*?"<>|]/g, '_');
}

function uniqueEncryptedPath(libraryPath) {
  const name = `${Date.now()}_${crypto.randomBytes(6).toString('hex')}.enc`;
  return path.join(libraryPath, name);
}

// Return a path that does not collide with an existing file
function availablePath(target) {
  if (!fs.existsSync(target)) return target;
  const dir = path.dirname(target);
  const ext = path.extname(target);
  const base = path.basename(target, ext);
  let i = 1;
  let candidate;
  do {
    candidate = path.join(dir, `${base} (${i})${ext}`);
    i += 1;
  } while (fs.existsSync(candidate));
  return candidate;
}

// 极简 store 模式 ZIP（不压缩，直接打包），用于「导出为压缩包」。
// 避免引入第三方依赖；媒体文件本身已是压缩格式（jpg/mp4/gif），再压缩收益有限。
// entries: [{ name: string, buffer: Buffer }]；返回写入 zip 后完整的 Buffer。
function buildZipBuffer(entries) {
  const localHeader = [];
  const central = [];
  let offset = 0;
  const FILE_SIG = 0x04034b50;
  const CENTRAL_SIG = 0x02014b50;
  const END_SIG = 0x06054b50;

  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, 'utf8');
    const data = e.buffer;
    const crc = crc32(data);

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(FILE_SIG, 0);
    lh.writeUInt16LE(20, 4);   // version needed
    lh.writeUInt16LE(0x0800, 6); // UTF-8 flag
    lh.writeUInt16LE(0, 8);   // compression = store
    lh.writeUInt16LE(0, 10);   // mod time
    lh.writeUInt16LE(0, 12);   // mod date
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(data.length, 18); // compressed size
    lh.writeUInt32LE(data.length, 22); // uncompressed size
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);   // extra len
    localHeader.push(lh, nameBuf, data);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(CENTRAL_SIG, 0);
    ch.writeUInt16LE(20, 4);   // version made by
    ch.writeUInt16LE(20, 6);   // version needed
    ch.writeUInt16LE(0x0800, 8); // UTF-8 flag
    ch.writeUInt16LE(0, 10);   // compression
    ch.writeUInt16LE(0, 12);   // mod time
    ch.writeUInt16LE(0, 14);   // mod date
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(data.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt16LE(0, 30);   // extra
    ch.writeUInt16LE(0, 32);   // comment
    ch.writeUInt16LE(0, 34);   // disk
    ch.writeUInt16LE(0, 36);   // internal attrs
    ch.writeUInt32LE(0, 38);   // external attrs
    ch.writeUInt32LE(offset, 42); // local header offset
    central.push(ch, nameBuf);

    offset += lh.length + nameBuf.length + data.length;
  }

  const centralBuf = Buffer.concat(central);
  const localBuf = Buffer.concat(localHeader);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(END_SIG, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(localBuf.length, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([localBuf, centralBuf, end]);
}

// 把 tag id 转成路径数组（自下而上：[child, parent, grandparent, ...]）
function tagIdToPath(tagId) {
  const path = [];
  let cur = tagId;
  const seen = new Set();
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const stmt = db.getDb().prepare('SELECT name, parent_id FROM tags WHERE id = ?');
    stmt.bind([cur]);
    let row = null;
    if (stmt.step()) row = stmt.getAsObject();
    stmt.free();
    if (!row) break;
    path.unshift(row.name);
    cur = row.parent_id;
  }
  return path;
}

// 与 tagIdToPath 同一路径，但返回 [{ name, id }, ...] 供过滤使用
function tagIdToPathWithIds(tagId) {
  const path = [];
  let cur = tagId;
  const seen = new Set();
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const stmt = db.getDb().prepare('SELECT id, name, parent_id FROM tags WHERE id = ?');
    stmt.bind([cur]);
    let row = null;
    if (stmt.step()) row = stmt.getAsObject();
    stmt.free();
    if (!row) break;
    path.unshift({ id: row.id, name: row.name });
    cur = row.parent_id;
  }
  return path;
}

// 为导出的文件集合构建 manifest：{ files: [{ name, tags: [[...path], ...], attrs: { dim: name } }] }
// excludeTagIds：导出时从 manifest 里剔除路径中任意一段属于该集合的 tag。
function buildManifest(decoded, excludeTagIds = null) {
  const attrDims = db.ATTR_DIMENSIONS;
  const attrNameCache = {}; // { id: name }
  const attrNameOf = (id) => {
    if (id == null) return null;
    if (attrNameCache[id] !== undefined) return attrNameCache[id];
    let name = null;
    const stmt = db.getDb().prepare('SELECT name FROM attr_values WHERE id = ?');
    stmt.bind([id]);
    if (stmt.step()) name = stmt.getAsObject().name;
    stmt.free();
    attrNameCache[id] = name;
    return name;
  };
  const excludeSet = excludeTagIds && excludeTagIds.size > 0 ? excludeTagIds : null;

  const files = [];
  for (const d of decoded) {
    const row = d.row;
    // 直接用 db 调用：取 tag 路径，过滤掉用户排除的 tag。
    const rawTags = db.getTagsForMedia(row.id).map((t) => tagIdToPathWithIds(t.id));
    const keptTags = [];
    for (const pathArr of rawTags) {
      // 路径中任意一段命中排除集合 → 整段路径都不导出
      if (excludeSet && pathArr.some((seg) => excludeSet.has(seg.id))) continue;
      keptTags.push(pathArr.map((seg) => seg.name));
    }
    const attrs = {};
    for (const dim of attrDims) {
      const col = `attr_${dim}_id`;
      const id = row[col];
      const name = attrNameOf(id);
      if (name) attrs[dim] = name;
    }
    files.push({ name: d.name, tags: keptTags, attrs });
  }
  return { version: 1, files };
}

// CRC32 查表
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function getVideoInfo(filePath) {
  return new Promise((resolve) => {
    if (!ffmpegPath) return resolve({ width: null, height: null, duration: null });
    const proc = spawn(ffmpegPath, ['-i', filePath], { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    proc.stderr.on('data', (d) => (stderr += d.toString()));
    proc.on('close', () => {
      const info = { width: null, height: null, duration: null };
      const durMatch = /Duration:\s*(\d+):(\d+):(\d+\.?\d*)/.exec(stderr);
      if (durMatch) {
        info.duration =
          parseInt(durMatch[1], 10) * 3600 +
          parseInt(durMatch[2], 10) * 60 +
          parseFloat(durMatch[3]);
      }
      const streamMatch = /Stream #0:0.*Video:.*?(\d{2,5})x(\d{2,5})/.exec(stderr);
      if (streamMatch) {
        info.width = parseInt(streamMatch[1], 10);
        info.height = parseInt(streamMatch[2], 10);
      }
      resolve(info);
    });
    proc.on('error', () => resolve({ width: null, height: null, duration: null }));
  });
}

async function getImageDimensions(filePath) {
  try {
    const Jimp = require('jimp');
    const img = await Jimp.read(filePath);
    return { width: img.bitmap.width, height: img.bitmap.height };
  } catch {
    // Fall back to Electron's decoder (handles webp and other formats Jimp lacks)
    try {
      const { nativeImage } = require('electron');
      const img = nativeImage.createFromPath(filePath);
      if (!img.isEmpty()) {
        const s = img.getSize();
        return { width: s.width, height: s.height };
      }
    } catch {}
    // Last resort: sharp decodes formats neither Jimp nor nativeImage handle
    // (AVIF/HEIF in particular). Pass a Buffer: a file path keeps a libvips
    // handle open and later blocks deleting the import source.
    try {
      const sharp = require('sharp');
      const input = await fs.promises.readFile(filePath);
      const meta = await sharp(input).metadata();
      if (meta.width && meta.height) {
        return { width: meta.width, height: meta.height };
      }
    } catch {}
    return { width: null, height: null };
  }
}

/**
 * Perform the actual encryption + DB insert for a file.
 * `importedAt` 由调用方指定：批量导入时同一批要使用递减的连续时间戳，
 * 才能让「按导入时间倒序」的列表保持用户选择顺序。
 */
// 删除被占用时转入后台重试：预览视频/图片的渲染进程可能还会短暂持有文件句柄
const deferredDeletes = new Map(); // filePath -> timer

function scheduleDeferredDelete(filePath) {
  if (deferredDeletes.has(filePath)) return;
  let tries = 0;
  const tick = () => {
    tries += 1;
    try {
      fs.unlinkSync(filePath);
      deferredDeletes.delete(filePath);
      logStep('import: deferred delete ok', filePath, tries);
      return;
    } catch (e) {
      if (e.code === 'ENOENT') {
        deferredDeletes.delete(filePath);
        return;
      }
      if (tries >= 30) {
        deferredDeletes.delete(filePath);
        logStep('import: deferred delete gave up', filePath, e.code || (e && e.message));
        return;
      }
      deferredDeletes.set(filePath, setTimeout(tick, 2000));
    }
  };
  deferredDeletes.set(filePath, setTimeout(tick, 2000));
}

/**
 * 删除导入源文件。Windows 上预览图的渲染进程、缩略图缓存或杀毒软件可能短暂占用文件，
 * 直接 unlink 会抛 EBUSY/EPERM。先同步重试约 3 秒，仍失败则转入后台继续重试，
 * 避免像以前那样被 catch 静默吞掉（表现为「选了跳过，源文件却还在」）。
 */
async function removeSourceFile(filePath) {
  if (!filePath) return { ok: true };
  for (let i = 0; i < 6; i += 1) {
    try {
      fs.unlinkSync(filePath);
      return { ok: true };
    } catch (e) {
      if (e.code === 'ENOENT') return { ok: true };
      if (i === 5) {
        // 诊断：把占用该文件的进程写进日志，方便定位是谁没释放句柄
        let holders = 'unknown';
        try {
          const { whoHoldsFile } = require('./lockInfo');
          holders = (await whoHoldsFile(filePath)) || 'unknown';
        } catch {}
        logStep('import: source locked by', filePath, e.code || (e && e.message), holders);
        scheduleDeferredDelete(filePath);
        return { ok: false, deferred: true, error: e.code || (e && e.message) };
      }
      await new Promise((r) => setTimeout(r, Math.min(250 * (i + 1), 1000)));
    }
  }
  return { ok: true };
}

async function commitImport(filePath, originalName, mime, type, phash, attrs, importedAt) {
  const libraryPath = config.get().libraryPath;
  if (!fs.existsSync(libraryPath)) fs.mkdirSync(libraryPath, { recursive: true });

  // The file that actually gets encrypted. Videos Chromium cannot decode are
  // transcoded first, so the library only ever holds playable media.
  let sourcePath = filePath;
  let sourceMime = mime;
  let tempTranscoded = null;

  let dims = { width: null, height: null, duration: null };
  if (type === 'image' || type === 'gif') {
    dims = await getImageDimensions(filePath);
    // Animated GIF: record its real animation length so playback can match it
    if (mime === 'image/gif') {
      dims.duration = getGifDuration(filePath);
    }
  } else {
    // ffmpeg is the slow part of a video import: ask for the dimensions and the
    // codec info at the same time instead of spawning two runtimes in sequence.
    const [info, probe] = await Promise.all([
      getVideoInfo(filePath),
      videoFix.probeVideo(filePath).catch(() => null),
    ]);
    dims = info;
    try {
      logStep('import: video codec', originalName, probe);
      if (!probe) throw new Error('probe failed');
      if (videoFix.needsTranscode(probe)) {
        const tmp = videoFix.tempPath('.mp4');
        const res = await videoFix.transcodeToMp4(filePath, tmp);
        if (res.ok) {
          sourcePath = tmp;
          sourceMime = 'video/mp4';
          tempTranscoded = tmp;
          logStep('import: transcoded', originalName);
        } else {
          logStep('import: transcode failed', originalName, res.error);
          videoFix.removeTemp(tmp);
        }
      }
    } catch (e) {
      logStep('import: probe failed', originalName, e && (e.message || String(e)));
    }
  }

  try {
    const destPath = uniqueEncryptedPath(libraryPath);
    const encSize = await cryptoLib.encryptFileTo(sourcePath, destPath);

    const id = db.insertMedia({
      original_name: safeName(originalName),
      original_path: filePath,
      encrypted_path: destPath,
      mime_type: sourceMime,
      type,
      phash,
      width: dims.width,
      height: dims.height,
      duration: dims.duration,
      file_size: encSize,
      imported_at: importedAt != null ? importedAt : Date.now(),
      attrs: attrs || {},
    });

    // If configured to move, delete the source after successful encryption
    let sourceRemoved = true;
    let sourceDeferred = false;
    if (config.get().settings.moveOnImport) {
      const del = await removeSourceFile(filePath);
      sourceRemoved = del.ok;
      sourceDeferred = !!del.deferred;
    }

    return { id, original_name: originalName, mime_type: sourceMime, type, phash, sourceRemoved, sourceDeferred };
  } finally {
    // Plaintext transcode output never lingers on disk
    if (tempTranscoded) videoFix.removeTemp(tempTranscoded);
  }
}

/**
 * Find all media whose phash is within threshold of the given hash.
 * `list` is a pre-loaded snapshot of the library so a batch import does not
 * re-read (and re-convert) every row for every file.
 */
function findSimilarIn(list, phash, threshold) {
  const similar = [];
  for (const m of list) {
    const dist = hammingDistance(phash, m.phash);
    if (dist <= threshold) {
      similar.push({ id: m.id, original_name: m.original_name, type: m.type, phash: m.phash, distance: dist });
    }
  }
  return similar.sort((a, b) => a.distance - b.distance);
}

// ---- IPC registration ----

function registerIpcHandlers() {
  // --- App setup / unlock ---

  ipcMain.handle('app:first-run', () => {
    return config.isFirstRun();
  });

  ipcMain.handle('app:setup', async (event, { password, libraryPath }) => {
    logStep('setup: start', { libraryPath, passwordLen: password ? password.length : 0 });
    try {
      if (!password || !libraryPath) {
        logStep('setup: missing input');
        return { ok: false, error: '密码和库目录都必须提供' };
      }
      if (!fs.existsSync(libraryPath)) {
        try { fs.mkdirSync(libraryPath, { recursive: true }); }
        catch (e) {
          logStep('setup: mkdir failed', e.message);
          return { ok: false, error: '无法创建库目录: ' + e.message };
        }
      }
      logStep('setup: derive key');
      const salt = cryptoLib.generateSalt();
      const key = cryptoLib.deriveKey(password, salt);
      const verifier = cryptoLib.createVerifier(key);

      // Initialize DB first: if this fails (e.g. directory not writable), the
      // config must stay untouched so the app remains in first-run state.
      const dbPath = path.join(libraryPath, 'library.db');
      logStep('setup: init db', dbPath);
      await db.initDatabase(dbPath);
      logStep('setup: db ready');

      logStep('setup: save config');
      config.setSetup({
        libraryPath,
        salt: salt.toString('hex'),
        verifier,
      });

      cryptoLib.setKey(key);
      clearMediaCache();
      logStep('setup: done');
      return { ok: true };
    } catch (e) {
      logStep('setup: ERROR', e && (e.stack || e.message || String(e)));
      return { ok: false, error: '初始化失败: ' + (e && (e.message || String(e))) };
    }
  });

  ipcMain.handle('app:unlock', async (event, password) => {
    logStep('unlock: start');
    try {
      const cfg = config.get();
      if (!cfg.salt || !cfg.verifier) return { ok: false, error: '尚未初始化' };
      logStep('unlock: verify password');
      const key = cryptoLib.verifyPassword(password, cfg.salt, cfg.verifier);
      if (!key) return { ok: false, error: '密码错误' };
      const dbPath = path.join(cfg.libraryPath, 'library.db');
      if (!fs.existsSync(dbPath)) {
        return { ok: false, error: '找不到数据库文件' };
      }
      logStep('unlock: init db');
      await db.initDatabase(dbPath);
      cryptoLib.setKey(key);
      clearMediaCache();
      logStep('unlock: done');
      return { ok: true };
    } catch (e) {
      logStep('unlock: ERROR', e && (e.stack || e.message || String(e)));
      return { ok: false, error: '解锁失败: ' + (e && (e.message || String(e))) };
    }
  });

  ipcMain.handle('app:lock', () => {
    cryptoLib.clearKey();
    clearMediaCache();
    return { ok: true };
  });

  ipcMain.handle('app:get-config', () => {
    return {
      libraryPath: config.get().libraryPath,
      settings: config.get().settings,
      unlocked: cryptoLib.hasKey(),
    };
  });

  ipcMain.handle('app:update-settings', (event, settings) => {
    config.updateSettings(settings);
    return { ok: true };
  });

  // --- Password / library path management ---

  ipcMain.handle('app:change-password', async (event, { currentPassword, newPassword }) => {
    logStep('change-password: start');
    try {
      if (!newPassword || newPassword.length < 4) {
        return { ok: false, error: '新密码至少 4 位' };
      }
      const cfg = config.get();
      const oldKey = cryptoLib.verifyPassword(currentPassword || '', cfg.salt, cfg.verifier);
      if (!oldKey) return { ok: false, error: '当前密码错误' };

      const newSalt = cryptoLib.generateSalt();
      const newKey = cryptoLib.deriveKey(newPassword, newSalt);
      const newVerifier = cryptoLib.createVerifier(newKey);

      // Re-encrypt every file. Write to .tmp first so a failure leaves originals intact.
      const all = db.getAllMedia();
      const pending = [];
      for (const m of all) {
        if (!m.encrypted_path || !fs.existsSync(m.encrypted_path)) continue;
        const plain = cryptoLib.decryptBufferWith(oldKey, fs.readFileSync(m.encrypted_path));
        const enc = cryptoLib.encryptBufferWith(newKey, plain);
        const tmp = `${m.encrypted_path}.tmp`;
        fs.writeFileSync(tmp, enc);
        pending.push([tmp, m.encrypted_path]);
      }
      logStep('change-password: re-encrypted', pending.length);
      for (const [tmp, dest] of pending) fs.renameSync(tmp, dest);

      cfg.salt = newSalt.toString('hex');
      cfg.verifier = newVerifier;
      config.save();
      cryptoLib.setKey(newKey);
      clearMediaCache();
      logStep('change-password: done');
      return { ok: true, count: pending.length };
    } catch (e) {
      logStep('change-password: ERROR', e && (e.stack || e.message || String(e)));
      return { ok: false, error: '修改密码失败: ' + (e && e.message ? e.message : String(e)) };
    }
  });

  ipcMain.handle('lib:migrate', async (event, newPath) => {
    logStep('migrate: start', { newPath });
    try {
      const cfg = config.get();
      const oldPath = cfg.libraryPath;
      if (!newPath || !oldPath) return { ok: false, error: '无效的目录' };
      if (path.resolve(newPath) === path.resolve(oldPath)) {
        return { ok: false, error: '新目录与当前目录相同' };
      }
      fs.mkdirSync(newPath, { recursive: true });

      const all = db.getAllMedia();
      let moved = 0;
      for (const m of all) {
        const src = m.encrypted_path;
        if (!src || !fs.existsSync(src)) continue;
        const dest = availablePath(path.join(newPath, path.basename(src)));
        fs.copyFileSync(src, dest);
        fs.unlinkSync(src);
        db.updateEncryptedPath(m.id, dest);
        moved += 1;
      }
      logStep('migrate: files moved', moved);

      // Move the database file, then reopen it at the new location
      const newDbPath = path.join(newPath, 'library.db');
      const oldDbPath = path.join(oldPath, 'library.db');
      db.saveDb();
      if (fs.existsSync(oldDbPath)) {
        fs.copyFileSync(oldDbPath, newDbPath);
        fs.unlinkSync(oldDbPath);
      }

      cfg.libraryPath = newPath;
      config.save();
      await db.initDatabase(newDbPath);

      logStep('migrate: done');
      return { ok: true, moved, libraryPath: newPath };
    } catch (e) {
      logStep('migrate: ERROR', e && (e.stack || e.message || String(e)));
      return { ok: false, error: '迁移失败: ' + (e && e.message ? e.message : String(e)) };
    }
  });

  // --- Library ---

  ipcMain.handle('lib:get-path', () => {
    return config.get().libraryPath;
  });

  ipcMain.handle('lib:choose-path', async () => {
    const result = await dialog.showOpenDialog({
      properties: ['openDirectory', 'createDirectory'],
      title: '选择媒体库目录',
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0];
  });

  // --- Media ---

  ipcMain.handle('media:list', (event, { tagIds, attrs, type, excludeTagIds, excludeAttrs } = {}) => {
    if (!cryptoLib.hasKey()) return { ok: false, error: '未解锁' };
    const rows = db.listMedia({
      tagIds: tagIds || [],
      attrs: attrs || {},
      type: type || null,
      excludeTagIds: excludeTagIds || [],
      excludeAttrs: excludeAttrs || {},
    });
    // Return the counts in the same round trip: three separate IPC calls on
    // every filter/refresh was a noticeable part of the loading latency.
    return {
      ok: true,
      media: rows,
      counts: db.listTypeCounts(),
      attrs: db.listAttrValues(),
    };
  });

  ipcMain.handle('media:type-counts', () => {
    if (!cryptoLib.hasKey()) return { ok: false };
    return { ok: true, counts: db.listTypeCounts() };
  });

  // Re-encode library videos that Chromium cannot decode (HEVC, 10-bit, AC-3...).
  // Progress is pushed over 'videos:repair-progress'.
  ipcMain.handle('videos:repair', async (event) => {
    if (!cryptoLib.hasKey()) return { ok: false, error: '未解锁' };
    const libraryPath = config.get().libraryPath;
    const videos = db.getAllMedia().filter((m) => m.type === 'video');
    const results = [];

    for (let i = 0; i < videos.length; i += 1) {
      const m = videos[i];
      const send = (stage) => {
        try {
          event.sender.send('videos:repair-progress', {
            index: i,
            total: videos.length,
            name: m.original_name,
            stage,
          });
        } catch {}
      };

      const srcTmp = videoFix.tempPath(path.extname(m.original_name || '') || '.mp4');
      const outTmp = videoFix.tempPath('.mp4');
      try {
        send('decrypt');
        const plain = cryptoLib.decryptBuffer(fs.readFileSync(m.encrypted_path));
        fs.writeFileSync(srcTmp, plain);

        const probe = await videoFix.probeVideo(srcTmp);
        if (!videoFix.needsTranscode(probe)) {
          results.push({ id: m.id, name: m.original_name, status: 'ok', probe });
          continue;
        }

        send('transcode');
        const tr = await videoFix.transcodeToMp4(srcTmp, outTmp);
        if (!tr.ok) {
          results.push({ id: m.id, name: m.original_name, status: 'failed', error: tr.error });
          continue;
        }

        const newEnc = uniqueEncryptedPath(libraryPath);
        const size = await cryptoLib.encryptFileTo(outTmp, newEnc);
        db.updateMediaFile(m.id, {
          encrypted_path: newEnc,
          file_size: size,
          mime_type: 'video/mp4',
        });
        // Drop the old encrypted copy only after the new one is committed
        try { fs.unlinkSync(m.encrypted_path); } catch {}

        results.push({ id: m.id, name: m.original_name, status: 'fixed', probe });
      } catch (e) {
        results.push({
          id: m.id,
          name: m.original_name,
          status: 'failed',
          error: e && (e.message || String(e)),
        });
      } finally {
        videoFix.removeTemp(srcTmp);
        videoFix.removeTemp(outTmp);
      }
    }

    // Thumbnails for the re-encoded videos must be produced again
    clearMediaCache();
    return { ok: true, results };
  });

  ipcMain.handle('media:get', (event, id) => {
    if (!cryptoLib.hasKey()) return { ok: false, error: '未解锁' };
    const m = db.getMediaById(id);
    if (!m) return { ok: false, error: '未找到' };
    const tags = db.getTagsForMedia(id);
    return { ok: true, media: m, tags };
  });

  // --- Ordered groups ---

  ipcMain.handle('media:create-group', (event, ids) => {
    if (!cryptoLib.hasKey()) return { ok: false, error: '未解锁' };
    if (!Array.isArray(ids) || ids.length < 2) {
      return { ok: false, error: '至少选择两个媒体' };
    }
    const group = db.createGroup(ids);
    if (!group) return { ok: false, error: '所选项无法建组（已分组的媒体不能再建组）' };
    return { ok: true, group };
  });

  ipcMain.handle('media:split-groups', (event, ids) => {
    if (!cryptoLib.hasKey()) return { ok: false, error: '未解锁' };
    if (!Array.isArray(ids)) ids = [ids];
    const released = [];
    for (const id of ids) {
      const r = db.splitGroup(id);
      if (r) released.push(...r);
    }
    return { ok: true, released };
  });

  ipcMain.handle('media:merge-groups', (event, ids) => {
    if (!cryptoLib.hasKey()) return { ok: false, error: '未解锁' };
    if (!Array.isArray(ids)) return { ok: false, error: '参数错误' };
    const group = db.mergeGroups(ids);
    if (!group) return { ok: false, error: '请选择一个有序组并选择要加入的媒体，或选择两个以上有序组' };
    return { ok: true, group };
  });

  ipcMain.handle('media:group-items', (event, groupId) => {
    if (!cryptoLib.hasKey()) return { ok: false, error: '未解锁' };
    return { ok: true, items: db.getGroupItems(groupId) };
  });

  ipcMain.handle('media:set-group-order', (event, { groupId, ids } = {}) => {
    if (!cryptoLib.hasKey()) return { ok: false, error: '未解锁' };
    return { ok: db.setGroupOrder(groupId, ids) };
  });

  ipcMain.handle('media:remove', (event, ids) => {
    if (!cryptoLib.hasKey()) return { ok: false, error: '未解锁' };
    if (!Array.isArray(ids)) ids = [ids];

    const restored = [];
    const failed = [];

    for (const id of ids) {
      const m = db.getMediaById(id);
      if (!m) continue;
      // A group has no encrypted file of its own; deleting it releases children
      if (m.type === 'group') {
        db.deleteMedia([id]);
        restored.push({ id, path: null });
        continue;
      }
      try {
        // Decrypt back to the original location (or library dir as fallback)
        const target = m.original_path
          ? m.original_path
          : path.join(config.get().libraryPath, m.original_name);
        const finalPath = availablePath(target);
        fs.mkdirSync(path.dirname(finalPath), { recursive: true });

        const buffer = cryptoLib.getMediaBuffer(m.encrypted_path);
        fs.writeFileSync(finalPath, buffer);

        // Drop the encrypted copy and the record
        try { fs.unlinkSync(m.encrypted_path); } catch {}
        db.deleteMedia([id]);
        restored.push({ id, path: finalPath });
        logStep('media: restored', finalPath);
      } catch (e) {
        failed.push({ id, name: m.original_name, reason: e && (e.message || String(e)) });
        logStep('media: restore failed', id, e && (e.message || String(e)));
      }
    }

    return { ok: true, restored, failed };
  });

  // 导出：把选中的媒体（或符合当前筛选条件的全部媒体）解密后写到指定目录
  // （文件夹）或打包成一个 zip（压缩包）。
  // 与「还原并移出」不同：导出只读不删，库中的记录与加密文件都保留。
  ipcMain.handle('media:export', async (event, { ids, filter, targetDir, asZip, asEncrypted, password, includeMeta, excludeTagIds } = {}) => {
    if (!cryptoLib.hasKey()) return { ok: false, error: '未解锁' };
    if (!targetDir) return { ok: false, error: '未选择导出目录' };

    // 导出范围：优先「选中的媒体」；没有选中时导出「符合当前 tag/属性筛选条件的全部媒体」
    let rows = [];
    if (Array.isArray(ids) && ids.length > 0) {
      rows = ids.map((id) => db.getMediaById(id)).filter(Boolean);
    } else if (filter) {
      rows = db.listMedia({
        tagIds: filter.tagIds || [],
        attrs: filter.attrs || {},
        type: filter.type || null,
        excludeTagIds: filter.excludeTagIds || [],
        excludeAttrs: filter.excludeAttrs || {},
      });
    }
    if (rows.length === 0) return { ok: false, error: '没有可导出的媒体' };

    // 展开组：组本身没有文件，导出其全部子项
    const files = []; // { row, name }
    for (const m of rows) {
      if (m.type === 'group') {
        for (const child of db.getGroupItems(m.id)) {
          if (child && child.encrypted_path) files.push({ row: child, name: child.original_name });
        }
      } else if (m.encrypted_path) {
        files.push({ row: m, name: m.original_name });
      }
    }
    if (files.length === 0) return { ok: false, error: '没有可导出的媒体' };

    try {
      fs.mkdirSync(targetDir, { recursive: true });
    } catch (e) {
      return { ok: false, error: '无法创建导出目录：' + (e && e.message) };
    }

    const exported = [];
    const failed = [];
    const usedNames = new Set();

    // 先解码所有文件，再统一写盘或打包
    const decoded = [];
    for (const f of files) {
      try {
        const buffer = cryptoLib.getMediaBuffer(f.row.encrypted_path);
        decoded.push({ name: f.name, buffer, row: f.row });
      } catch (e) {
        failed.push({ id: f.row.id, name: f.name, reason: e && (e.message || String(e)) });
        logStep('export: decode failed', f.row.id, e && (e.message || String(e)));
      }
    }

    const uniqueName = (name) => {
      const ext = path.extname(name);
      const base = path.basename(name, ext);
      let candidate = name;
      let i = 1;
      while (usedNames.has(candidate.toLowerCase())) {
        candidate = `${base} (${i})${ext}`;
        i += 1;
      }
      usedNames.add(candidate.toLowerCase());
      return candidate;
    };

    // 通用：构建 entries。includeMeta 时在 zip 里附加 manifest.json。
    const buildEntries = () => {
      const entries = decoded.map((d) => ({ name: uniqueName(d.name), buffer: d.buffer }));
      if (includeMeta) {
        try {
          const excludeSet = Array.isArray(excludeTagIds) && excludeTagIds.length > 0
            ? new Set(excludeTagIds.map(Number))
            : null;
          const manifest = buildManifest(decoded, excludeSet);
          entries.push({
            name: 'manifest.json',
            buffer: Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'),
          });
        } catch (e) {
          logStep('export: manifest build failed', e && (e.message || String(e)));
        }
      }
      return entries;
    };

    if (asEncrypted) {
      // 导出为加密数据：zip 打包后整体 AES-256-GCM 加密。
      // 密码留空时默认使用主密码（直接复用内存中的主密钥）。
      // 文件格式：[MAGIC 8B][salt 16B][IV 12B][authTag 16B][ciphertext]
      try {
        const entries = buildEntries();
        const zipBuf = buildZipBuffer(entries);
        const salt = cryptoLib.generateSalt();
        const iv = crypto.randomBytes(12);
        const pwd = (password && String(password).trim()) || '';
        const key = pwd
          ? crypto.pbkdf2Sync(pwd, salt, 100000, 32, 'sha256')
          : cryptoLib.getKey();
        if (!key) return { ok: false, error: '无法使用主密码加密，请重新解锁' };
        const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
        const ciphertext = Buffer.concat([cipher.update(zipBuf), cipher.final()]);
        const tag = cipher.getAuthTag();
        const MAGIC = Buffer.from('MEDBAG01', 'utf8');
        const out = Buffer.concat([MAGIC, salt, iv, tag, ciphertext]);
        const bagPath = availablePath(path.join(targetDir, 'export.medbag'));
        fs.writeFileSync(bagPath, out);
        logStep('export: encrypted bag written', bagPath, decoded.length);
        return { ok: true, path: bagPath, count: decoded.length, failed };
      } catch (e) {
        return { ok: false, error: '加密导出失败：' + (e && (e.message || String(e))), failed };
      }
    }

    if (asZip) {
      try {
        const zipPath = availablePath(path.join(targetDir, 'export.zip'));
        const entries = buildEntries();
        const zipBuf = buildZipBuffer(entries);
        fs.writeFileSync(zipPath, zipBuf);
        logStep('export: zip written', zipPath, decoded.length);
        return { ok: true, path: zipPath, count: decoded.length, failed };
      } catch (e) {
        return { ok: false, error: '打包失败：' + (e && (e.message || String(e))), failed };
      }
    }

    // 完整导出：逐个写文件
    for (const d of decoded) {
      try {
        const finalPath = availablePath(path.join(targetDir, uniqueName(d.name)));
        fs.writeFileSync(finalPath, d.buffer);
        exported.push({ id: d.row.id, path: finalPath });
        logStep('export: written', finalPath);
      } catch (e) {
        failed.push({ id: d.row.id, name: d.name, reason: e && (e.message || String(e)) });
      }
    }

    return { ok: true, path: targetDir, exported, failed };
  });

  ipcMain.handle('media:choose-dir', async () => {
    const result = await dialog.showOpenDialog({
      properties: ['openDirectory', 'createDirectory'],
      title: '选择导出目录',
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0];
  });

  // 选择要导入的 .medbag 文件
  ipcMain.handle('media:choose-bag', async () => {
    const result = await dialog.showOpenDialog({
      properties: ['openFile'],
      title: '选择加密导出文件（.medbag）',
      filters: [{ name: '加密媒体包', extensions: ['medbag'] }],
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0];
  });

  // 导入加密数据：解密 .medbag → 解 zip → 逐个写入库（重新加密），库中原有数据不受影响。
  // 密码留空时默认使用主密码（直接复用内存中的主密钥）。
  ipcMain.handle('media:import-bag', async (event, { bagPath, password, attrs } = {}) => {
    if (!cryptoLib.hasKey()) return { ok: false, error: '未解锁' };
    if (!bagPath) return { ok: false, error: '未选择文件' };
    const pwd = (password && String(password).trim()) || '';

    let raw;
    try {
      raw = fs.readFileSync(bagPath);
    } catch (e) {
      return { ok: false, error: '无法读取文件：' + (e && e.message) };
    }
    const MAGIC = Buffer.from('MEDBAG01', 'utf8');
    if (raw.length < 8 + 16 + 12 + 16 || !raw.subarray(0, 8).equals(MAGIC)) {
      return { ok: false, error: '不是有效的加密媒体包文件' };
    }
    const salt = raw.subarray(8, 24);
    const iv = raw.subarray(24, 36);
    const tag = raw.subarray(36, 52);
    const ciphertext = raw.subarray(52);
    let zipBuf;
    try {
      const key = pwd
        ? crypto.pbkdf2Sync(pwd, salt, 100000, 32, 'sha256')
        : cryptoLib.getKey();
      if (!key) return { ok: false, error: '无法使用主密码解密，请重新解锁' };
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      zipBuf = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    } catch (e) {
      return { ok: false, error: '密码错误或文件已损坏' };
    }

    // 解 zip（store 模式）：解析 local headers 取出每个文件
    const files = []; // { name, buffer }
    try {
      let off = 0;
      while (off + 30 <= zipBuf.length) {
        const sig = zipBuf.readUInt32LE(off);
        if (sig !== 0x04034b50) break;
        const nameLen = zipBuf.readUInt16LE(off + 26);
        const extraLen = zipBuf.readUInt16LE(off + 28);
        const compSize = zipBuf.readUInt32LE(off + 18);
        const name = zipBuf.subarray(off + 30, off + 30 + nameLen).toString('utf8');
        const dataStart = off + 30 + nameLen + extraLen;
        const data = zipBuf.subarray(dataStart, dataStart + compSize);
        files.push({ name, buffer: Buffer.from(data) });
        off = dataStart + compSize;
      }
    } catch (e) {
      return { ok: false, error: '解压失败：' + (e && e.message) };
    }
    if (files.length === 0) return { ok: false, error: '包内没有文件' };

    // 抽出 manifest.json（导出时附带的 tag / 属性元数据），其余当媒体文件处理。
    let manifest = null;
    const mediaFiles = [];
    for (const f of files) {
      if (f.name === 'manifest.json') {
        try {
          manifest = JSON.parse(f.buffer.toString('utf8'));
        } catch (e) {
          logStep('import-bag: manifest parse failed', e && (e.message || String(e)));
        }
      } else {
        mediaFiles.push(f);
      }
    }

    // 与普通导入保持一致：只把解密出的文件写到临时目录并返回路径列表，
    // 由前端走「预览 + 填写属性 + 相似去重」的完整入库流程，不在此处直接入库。
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'medbag-'));
    const tmpPaths = [];
    const skipped = [];
    for (const f of mediaFiles) {
      const name = path.basename(f.name);
      if (!isSupported(name)) {
        skipped.push({ name, reason: '不支持的文件类型' });
        continue;
      }
      const tmpFile = path.join(tmpDir, name);
      try {
        fs.writeFileSync(tmpFile, f.buffer);
        tmpPaths.push(tmpFile);
      } catch (e) {
        skipped.push({ name, reason: '写入临时目录失败: ' + (e && (e.message || e)) });
      }
    }

    logStep('import-bag: unpacked', { tmpDir, count: tmpPaths.length, skipped: skipped.length, hasManifest: !!manifest });
    // 注意：tmpDir 由主进程在下次启动/或前端用完后清理；这里不主动删，
    // 因为前端还要拿这些路径走 importFiles 入库。
    return { ok: true, tmpDir, paths: tmpPaths, skipped, manifest };
  });

  // 同步 .medbag 内的 manifest 元数据：按名称匹配 tag 路径 / 属性值，找不到则新建。
  // 参数：{ manifest, nameToMediaId, excludeTagPaths }
  //   - manifest.files[i].name 对应 nameToMediaId[name] = 新入库 mediaId
  //   - excludeTagPaths：用户在导入预览里想剔除的 tag 路径（形如 "风景 / 山"），
  //     匹配后跳过对应 tag 的应用。
  ipcMain.handle('media:apply-manifest', async (event, { manifest, nameToMediaId, excludeTagPaths } = {}) => {
    if (!cryptoLib.hasKey()) return { ok: false, error: '未解锁' };
    if (!manifest || !Array.isArray(manifest.files) || !nameToMediaId) {
      return { ok: false, error: 'manifest 格式无效' };
    }
    const dbObj = db.getDb();

    // 归一化：前端传的路径用 ' / ' 分隔，统一替换为 '/' 与 manifest 内部格式对齐
    const excludeSet = new Set(
      (Array.isArray(excludeTagPaths) ? excludeTagPaths : [])
        .map((p) => String(p).split('/').map((s) => s.trim()).join('/'))
        .filter((p) => p.length > 0),
    );

    // tag 路径缓存：tagPathKey('父/子') -> tagId；按名称逐级匹配或新建。
    const tagPathCache = new Map();
    const resolveTagPath = (pathArr) => {
      if (!Array.isArray(pathArr) || pathArr.length === 0) return null;
      const key = pathArr.join('/');
      if (tagPathCache.has(key)) return tagPathCache.get(key);
      let parentId = null;
      let currentId = null;
      for (const name of pathArr) {
        const stmt = parentId === null
          ? dbObj.prepare('SELECT id FROM tags WHERE name = ? AND parent_id IS NULL')
          : dbObj.prepare('SELECT id FROM tags WHERE name = ? AND parent_id = ?');
        if (parentId === null) stmt.bind([name]);
        else stmt.bind([name, parentId]);
        let foundId = null;
        if (stmt.step()) foundId = stmt.getAsObject().id;
        stmt.free();
        if (foundId == null) {
          foundId = db.createTag(name, parentId);
        }
        currentId = foundId;
        parentId = foundId;
      }
      tagPathCache.set(key, currentId);
      return currentId;
    };

    // 属性值缓存：`${dim}/${name}` -> valueId
    const attrCache = new Map();
    const resolveAttrValue = (dim, name) => {
      const key = `${dim}/${name}`;
      if (attrCache.has(key)) return attrCache.get(key);
      let id = null;
      const stmt = dbObj.prepare('SELECT id FROM attr_values WHERE dimension = ? AND name = ?');
      stmt.bind([dim, name]);
      if (stmt.step()) id = stmt.getAsObject().id;
      stmt.free();
      if (id == null) {
        id = db.createAttrValue(dim, name);
      }
      attrCache.set(key, id);
      return id;
    };

    let appliedTags = 0;
    let appliedAttrs = 0;
    for (const f of manifest.files) {
      const mediaId = nameToMediaId[f.name];
      if (!mediaId) continue;
      // 应用 tags
      if (Array.isArray(f.tags)) {
        const tagIds = [];
        for (const pathArr of f.tags) {
          const key = Array.isArray(pathArr) ? pathArr.join('/') : '';
          if (key && excludeSet.has(key)) continue; // 用户在导入预览里剔除的 tag
          const tid = resolveTagPath(pathArr);
          if (tid != null) tagIds.push(tid);
        }
        if (tagIds.length > 0) {
          // 用数字 ID 直接挂接（不走 addTagsToMedia 的名称路径）
          for (const tid of tagIds) {
            dbObj.run('INSERT OR IGNORE INTO media_tags (media_id, tag_id) VALUES (?, ?)', [mediaId, tid]);
            appliedTags++;
          }
        }
      }
      // 应用 attrs
      if (f.attrs && typeof f.attrs === 'object') {
        const attrUpdate = {};
        for (const [dim, name] of Object.entries(f.attrs)) {
          const vid = resolveAttrValue(dim, name);
          if (vid != null) attrUpdate[dim] = vid;
        }
        if (Object.keys(attrUpdate).length > 0) {
          db.updateMediaAttrs([mediaId], attrUpdate);
          appliedAttrs++;
        }
      }
    }
    db.saveDb();
    logStep('apply-manifest: done', { appliedTags, appliedAttrs });
    return { ok: true, appliedTags, appliedAttrs };
  });

  ipcMain.handle('media:delete', (event, ids) => {
    if (!cryptoLib.hasKey()) return { ok: false, error: '未解锁' };
    if (!Array.isArray(ids)) ids = [ids];
    // delete encrypted files
    for (const id of ids) {
      const m = db.getMediaById(id);
      if (m && fs.existsSync(m.encrypted_path)) {
        try { fs.unlinkSync(m.encrypted_path); } catch {}
      }
    }
    db.deleteMedia(ids);
    return { ok: true };
  });

  ipcMain.handle('media:import', async (event, payload) => {
    // Accept either a bare path array (legacy) or { filePaths, attrs }
    let filePaths = [];
    let attrs = {};
    if (Array.isArray(payload)) {
      filePaths = payload;
    } else if (payload) {
      filePaths = payload.filePaths || [];
      attrs = payload.attrs || {};
    }
    logStep('import: start', { count: filePaths.length, attrs });
    if (!cryptoLib.hasKey()) return { ok: false, error: '未解锁' };
    if (!Array.isArray(filePaths) || filePaths.length === 0) {
      return { ok: false, error: '没有收到有效的文件路径' };
    }
    const threshold = config.get().settings.similarThreshold;
    // One snapshot for the whole batch instead of a full table scan per file
    const libraryIndex = db.getAllMedia().map((m) => ({
      id: m.id,
      original_name: m.original_name,
      type: m.type,
      phash: m.phash,
    }));

    const imported = [];
    const pending = [];
    const skipped = [];

    // 列表按 imported_at DESC 排序。整批导入共用一个时间戳基准、逐项递减，
    // 这样「先选中的文件」时间戳最大，会排在本批最上方，顺序与选择顺序一致。
    let stamp = Math.max(Date.now(), lastImportStamp + 1);
    lastImportStamp = stamp;

    for (const filePath of filePaths) {
      const name = path.basename(filePath);
      if (!isSupported(filePath)) {
        skipped.push({ name, reason: '不支持的文件类型' });
        logStep('import: skip unsupported', filePath);
        continue;
      }
      const mime = getMime(filePath);
      const type = getMediaType(mime);
      const originalName = name;

      let phash;
      try {
        phash = await hashMedia(filePath, mime);
      } catch (e) {
        skipped.push({ name, reason: '解析失败: ' + (e && (e.message || e)) });
        logStep('import: hash failed', filePath, e && (e.message || String(e)));
        continue;
      }

      try {
        const similar = findSimilarIn(libraryIndex, phash, threshold);
        if (similar.length > 0) {
          pending.push({ filePath, originalName, mime, type, phash, similar, attrs });
        } else {
          const result = await commitImport(filePath, originalName, mime, type, phash, attrs, stamp--);
          imported.push(result);
          // Later files in this batch must see it as a possible duplicate
          libraryIndex.push({ id: result.id, original_name: originalName, type, phash });
          logStep('import: added', originalName);
        }
      } catch (e) {
        skipped.push({ name, reason: '导入失败: ' + (e && (e.message || e)) });
        logStep('import: commit failed', filePath, e && (e.message || String(e)));
      }
    }

    logStep('import: done', { imported: imported.length, pending: pending.length, skipped: skipped.length });
    return { ok: true, imported, pending, skipped };
  });

  ipcMain.handle('media:resolve-similar', async (event, decisions) => {
    if (!cryptoLib.hasKey()) return { ok: false, error: '未解锁' };
    const results = [];
    // 与批量导入相同的规则：同一次确认里的新增项按顺序递减时间戳
    let stamp = Math.max(Date.now(), lastImportStamp + 1);
    lastImportStamp = stamp;
    for (const d of decisions) {
      if (d.action === 'skip') {
        // The user chose to keep the library copy: remove the incoming duplicate
        const del = await removeSourceFile(d.filePath);
        results.push({
          filePath: d.filePath,
          status: 'skipped',
          sourceRemoved: del.ok,
          sourceDeferred: !!del.deferred,
          deleteError: del.error,
        });
        continue;
      }
      if (d.action === 'add') {
        try {
          const r = await commitImport(d.filePath, d.originalName, d.mime, d.type, d.phash, d.attrs, stamp--);
          results.push({ filePath: d.filePath, status: 'added', id: r.id });
        } catch (e) {
          results.push({ filePath: d.filePath, status: 'error', error: e.message });
        }
        continue;
      }
      if (d.action === 'replace' && d.replaceId) {
        const existing = db.getMediaById(d.replaceId);
        if (existing) {
          // delete old encrypted file
          if (fs.existsSync(existing.encrypted_path)) {
            try { fs.unlinkSync(existing.encrypted_path); } catch {}
          }
          db.deleteMedia([d.replaceId]);
        }
        try {
          const r = await commitImport(d.filePath, d.originalName, d.mime, d.type, d.phash, d.attrs, stamp--);
          results.push({ filePath: d.filePath, status: 'replaced', id: r.id });
        } catch (e) {
          results.push({ filePath: d.filePath, status: 'error', error: e.message });
        }
      }
    }
    return { ok: true, results };
  });

  // --- Attributes ---

  ipcMain.handle('media:update-attrs', (event, { mediaIds, attrs } = {}) => {
    if (!cryptoLib.hasKey()) return { ok: false, error: '未解锁' };
    const ok = db.updateMediaAttrs(mediaIds, attrs);
    return { ok, error: ok ? null : '没有可更新的属性' };
  });

  ipcMain.handle('attrs:list', () => {
    if (!cryptoLib.hasKey()) return { ok: false, error: '未解锁' };
    return {
      ok: true,
      values: db.listAttrValues(),
      defaults: db.getAttrDefaults(),
      dimensions: db.ATTR_DIMENSIONS,
    };
  });

  ipcMain.handle('attrs:create', (event, { dimension, name }) => {
    if (!cryptoLib.hasKey()) return { ok: false, error: '未解锁' };
    const id = db.createAttrValue(dimension, name);
    return { ok: id !== null, id };
  });

  ipcMain.handle('attrs:rename', (event, { id, name }) => {
    if (!cryptoLib.hasKey()) return { ok: false, error: '未解锁' };
    return { ok: db.renameAttrValue(id, name) };
  });

  ipcMain.handle('attrs:delete', (event, id) => {
    if (!cryptoLib.hasKey()) return { ok: false, error: '未解锁' };
    const ok = db.deleteAttrValue(id);
    return { ok, error: ok ? null : '无法删除默认值或不存在的值' };
  });

  // --- Tags ---

  ipcMain.handle('tags:list', () => {
    if (!cryptoLib.hasKey()) return { ok: false, error: '未解锁' };
    return { ok: true, tags: db.listTags() };
  });

  ipcMain.handle('tags:create', (event, name, parentId) => {
    if (!cryptoLib.hasKey()) return { ok: false, error: '未解锁' };
    const id = db.createTag(name, parentId || null);
    return { ok: id !== null, id };
  });

  ipcMain.handle('tags:rename', (event, id, name) => {
    if (!cryptoLib.hasKey()) return { ok: false, error: '未解锁' };
    const ok = db.renameTag(id, name);
    return { ok, error: ok ? undefined : '同级下已存在同名 tag' };
  });

  ipcMain.handle('tags:delete', (event, id) => {
    if (!cryptoLib.hasKey()) return { ok: false, error: '未解锁' };
    db.deleteTag(id);
    return { ok: true };
  });

  ipcMain.handle('tags:for-media', (event, mediaId) => {
    if (!cryptoLib.hasKey()) return { ok: false, error: '未解锁' };
    return { ok: true, tags: db.getTagsForMedia(mediaId) };
  });

  // 批量：返回给定 mediaId 集合实际挂接的去重 tag 列表（含父路径信息由前端拼接）
  ipcMain.handle('tags:for-media-set', (event, mediaIds) => {
    if (!cryptoLib.hasKey()) return { ok: false, error: '未解锁' };
    if (!Array.isArray(mediaIds) || mediaIds.length === 0) return { ok: true, tags: [] };
    const stmt = db.getDb().prepare(`
      SELECT DISTINCT t.id, t.name, t.parent_id
      FROM tags t
      JOIN media_tags mt ON t.id = mt.tag_id
      WHERE mt.media_id IN (${mediaIds.map(() => '?').join(',')})
    `);
    stmt.bind(mediaIds);
    const tags = [];
    while (stmt.step()) tags.push(stmt.getAsObject());
    stmt.free();
    return { ok: true, tags };
  });

  ipcMain.handle('tags:add-to-media', (event, mediaIds, tagNames) => {
    if (!cryptoLib.hasKey()) return { ok: false, error: '未解锁' };
    db.addTagsToMedia(mediaIds, tagNames);
    return { ok: true };
  });

  ipcMain.handle('tags:remove-from-media', (event, mediaIds, tagId) => {
    if (!cryptoLib.hasKey()) return { ok: false, error: '未解锁' };
    db.removeTagFromMedia(mediaIds, tagId);
    return { ok: true };
  });

  // --- Slideshow ---

  ipcMain.handle('slideshow:media', (event, { tagIds, attrs, excludeTagIds, excludeAttrs } = {}) => {
    if (!cryptoLib.hasKey()) return { ok: false, error: '未解锁' };
    const rows = db.listMedia({
      tagIds: tagIds || [],
      attrs: attrs || {},
      excludeTagIds: excludeTagIds || [],
      excludeAttrs: excludeAttrs || {},
    });
    return { ok: true, media: rows };
  });
}

module.exports = { registerIpcHandlers };
