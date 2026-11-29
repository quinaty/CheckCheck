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

  ipcMain.handle('media:list', (event, { tagIds, attrs, type } = {}) => {
    if (!cryptoLib.hasKey()) return { ok: false, error: '未解锁' };
    const rows = db.listMedia({ tagIds: tagIds || [], attrs: attrs || {}, type: type || null });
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

  ipcMain.handle('slideshow:media', (event, { tagIds, attrs } = {}) => {
    if (!cryptoLib.hasKey()) return { ok: false, error: '未解锁' };
    const rows = db.listMedia({ tagIds: tagIds || [], attrs: attrs || {} });
    return { ok: true, media: rows };
  });
}

module.exports = { registerIpcHandlers };
