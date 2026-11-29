const { app, BrowserWindow, protocol, ipcMain, dialog, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');

const config = require('./config');
const { registerIpcHandlers } = require('./ipc');
const { decryptBuffer } = require('./crypto');
const { getDecryptedBuffer, getThumb, setThumb } = require('./mediaCache');
const { getDb, getMediaById, getGroupItems } = require('./db');
const { getFfmpegPath } = require('./ffmpeg');
const videoFix = require('./videoFix');

// Pick a writable data directory. Some locked-down environments deny writes to
// %APPDATA%\Roaming, which would otherwise make config saving fail with EPERM.
function pickWritableDataDir() {
  const candidates = [
    app.getPath('userData'),
    path.join(__dirname, '..', '.appdata'),
    path.join(os.tmpdir(), 'media-tag-manager'),
  ];
  for (const dir of candidates) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      const probe = path.join(dir, `.write-probe-${process.pid}`);
      fs.writeFileSync(probe, 'ok');
      fs.unlinkSync(probe);
      return dir;
    } catch {
      // try next candidate
    }
  }
  return app.getPath('userData');
}

// Must run before app ready so it applies to Chromium's profile directory too.
const dataDir = pickWritableDataDir();
try {
  app.setPath('userData', dataDir);
} catch {}

// 应用改名为 CheckCheck 后 userData 目录随之变化。首次启动时把旧
// media-tag-manager 配置（库路径、密码盐、校验值）复制过来，避免已建库失效。
function migrateLegacyConfig(targetDir) {
  const target = path.join(targetDir, 'config.json');
  if (fs.existsSync(target)) return;
  const legacy = [
    path.join(app.getPath('appData'), 'media-tag-manager', 'config.json'),
    path.join(__dirname, '..', '.appdata', 'config.json'),
    path.join(os.tmpdir(), 'media-tag-manager', 'config.json'),
  ];
  for (const file of legacy) {
    try {
      if (file !== target && fs.existsSync(file)) {
        fs.mkdirSync(targetDir, { recursive: true });
        fs.copyFileSync(file, target);
        return;
      }
    } catch {}
  }
}

// Custom protocol must be declared privileged before app is ready, otherwise
// Chromium refuses to load it from <img>/<video> elements.
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'media',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      bypassCSP: true,
    },
  },
  {
    scheme: 'localfile',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      bypassCSP: true,
    },
  },
]);

let mainWindow = null;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 600,
    title: 'CheckCheck',
    backgroundColor: '#1e1e2e',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.setMenuBarVisibility(false);

  // 窗口重新获得系统焦点时确保 webContents 也拿到键盘焦点
  mainWindow.on('focus', () => {
    try {
      mainWindow.webContents.focus();
    } catch {}
  });

  const devUrl = process.env.NODE_ENV === 'development'
    ? 'http://localhost:5173'
    : `file://${path.join(__dirname, '..', 'dist', 'index.html')}`;

  mainWindow.loadURL(devUrl);

  if (process.env.NODE_ENV === 'development') {
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  }
}

// Windows 上原生对话框关闭 / 退出全屏后，webContents 可能丢失键盘焦点，
// 表现为输入框点得进、却打不出字。渲染进程调用本接口把焦点还给窗口。
function restoreKeyboardFocus() {
  if (!mainWindow) return;
  try {
    if (!mainWindow.isFocused()) {
      // Windows 上后台窗口的 focus() 可能被前台锁忽略，steal 强制激活
      if (process.platform === 'win32') app.focus({ steal: true });
      mainWindow.focus();
    }
    mainWindow.webContents.focus();
  } catch {}
}

ipcMain.handle('app:refocus', () => {
  restoreKeyboardFocus();
  // 对话框关闭 / 全屏切换时，紧随其后的一次 focus 可能被窗口激活流程吞掉
  setTimeout(restoreKeyboardFocus, 60);
  setTimeout(restoreKeyboardFocus, 250);
  return true;
});

// Downscale a decrypted image so the grid never decodes full-resolution
// bitmaps (a 4000x3000 photo costs ~46MB of texture, 150 of them kills the OS).
const THUMB_MAX_SIDE = 400;

async function makeThumbnail(buffer, mime) {
  try {
    const img = nativeImage.createFromBuffer(buffer);
    if (!img.isEmpty()) {
      const size = img.getSize();
      const scale = Math.min(1, THUMB_MAX_SIDE / Math.max(size.width, size.height));
      const resized = scale < 1
        ? img.resize({
            width: Math.max(1, Math.round(size.width * scale)),
            height: Math.max(1, Math.round(size.height * scale)),
            quality: 'good',
          })
        : img;
      // Keep alpha for formats that may have transparency
      const transparent = /png|webp|gif|tiff|avif/i.test(mime || '');
      const buf = transparent ? resized.toPNG() : resized.toJPEG(82);
      return { buf, mime: transparent ? 'image/png' : 'image/jpeg' };
    }
  } catch {}

  // nativeImage cannot decode AVIF (nor HEIF): let sharp downscale those
  try {
    const sharp = require('sharp');
    const transparent = /png|webp|gif|tiff|avif/i.test(mime || '');
    const pipeline = sharp(buffer)
      .rotate()
      .resize({ width: THUMB_MAX_SIDE, height: THUMB_MAX_SIDE, fit: 'inside', withoutEnlargement: true });
    const buf = transparent ? await pipeline.png().toBuffer() : await pipeline.jpeg({ quality: 82 }).toBuffer();
    return { buf, mime: transparent ? 'image/png' : 'image/jpeg' };
  } catch {
    return null;
  }
}

// Videos have no poster frame in <img>, and <video preload="none"> renders a
// blank card. Ask ffmpeg for the first frame instead; it reads from stdin and
// writes a JPEG to stdout so no plaintext ever touches the disk.
// Extraction is heavy, so at most two run at a time — a grid can easily show
// dozens of videos at once and spawning one process per card freezes the app.
const MAX_VIDEO_THUMB_JOBS = 2;
let videoThumbActive = 0;
const videoThumbWaiters = [];

function acquireVideoSlot() {
  if (videoThumbActive < MAX_VIDEO_THUMB_JOBS) {
    videoThumbActive += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => videoThumbWaiters.push(resolve));
}

function releaseVideoSlot() {
  videoThumbActive -= 1;
  const next = videoThumbWaiters.shift();
  if (next) {
    videoThumbActive += 1;
    next();
  }
}

async function makeVideoThumbnail(buffer) {
  const ffmpegPath = getFfmpegPath();
  if (!ffmpegPath) return null;

  await acquireVideoSlot();
  // ffmpeg must read a real file: many MP4s keep their index (moov atom) at the
  // end, and a non-seekable pipe makes those fail with "moov atom not found".
  const tmpIn = videoFix.tempPath('.bin');
  const tmpOut = videoFix.tempPath('.jpg');
  try {
    fs.writeFileSync(tmpIn, buffer);
    const ok = await videoFix.extractFirstFrame(tmpIn, tmpOut, THUMB_MAX_SIDE);
    if (!ok) return null;
    return { buf: fs.readFileSync(tmpOut), mime: 'image/jpeg' };
  } catch {
    return null;
  } finally {
    videoFix.removeTemp(tmpIn);
    videoFix.removeTemp(tmpOut);
    releaseVideoSlot();
  }
}

// Thumbnails for any supported media type: images are decoded in-process,
// videos get their first frame extracted by ffmpeg.
function makeThumbnailAny(buffer, mime) {
  if (/^video\//i.test(mime || '')) return makeVideoThumbnail(buffer);
  return Promise.resolve(makeThumbnail(buffer, mime));
}

// Register custom protocol media:// for serving decrypted media without writing plaintext to disk
function registerMediaProtocol() {
  protocol.handle('media', async (request) => {
    try {
      const url = new URL(request.url);
      // Expected form: media://local/<id>. Fall back to the host for legacy URLs.
      let idStr = url.pathname.replace(/^\/+/, '');
      if (!idStr) idStr = url.hostname;
      const id = parseInt(idStr, 10);
      if (!id) {
        return new Response('Bad media id: ' + request.url, { status: 400 });
      }

      let row = getMediaById(id);
      // A group has no file of its own: show its first child (grid thumbnail,
      // and any stray full-size request) so the card still has a cover.
      if (row && row.type === 'group') {
        const children = getGroupItems(row.id);
        if (!children.length) return new Response('Empty group', { status: 404 });
        row = children[0];
      }
      if (!row || !row.encrypted_path) {
        return new Response('Not found', { status: 404 });
      }
      const mediaId = row.id;

      // Grid thumbnails: small, cached, and never cached as full plaintext
      const wantThumb = url.searchParams.get('thumb') === '1';
      if (wantThumb) {
        const cachedThumb = getThumb(mediaId);
        if (cachedThumb) {
          return new Response(cachedThumb.buf, {
            status: 200,
            headers: {
              'Content-Type': cachedThumb.mime,
              'Content-Length': String(cachedThumb.buf.length),
              // Keep decrypted thumbnails out of Chromium's on-disk cache
              'Cache-Control': 'no-store',
            },
          });
        }
      }

      // Decrypt once and reuse for the many range requests a video player sends
      const buffer = await getDecryptedBuffer(
        `${mediaId}:${row.encrypted_path}`,
        async () => {
          const encrypted = await fs.promises.readFile(row.encrypted_path);
          return decryptBuffer(encrypted);
        },
        { cache: !wantThumb }
      );

      if (wantThumb) {
        const thumb = await makeThumbnailAny(buffer, row.mime_type);
        if (thumb) {
          setThumb(mediaId, thumb);
          return new Response(thumb.buf, {
            status: 200,
            headers: {
              'Content-Type': thumb.mime,
              'Content-Length': String(thumb.buf.length),
              'Cache-Control': 'no-store',
            },
          });
        }
      }
      const headers = {
        'Content-Type': row.mime_type || 'application/octet-stream',
        'Accept-Ranges': 'bytes',
        'Content-Length': String(buffer.length),
      };

      // Support Range requests for video seeking
      const range = request.headers.get('range');
      if (range) {
        const match = /bytes=(\d*)-(\d*)/.exec(range);
        if (match) {
          const start = match[1] ? parseInt(match[1], 10) : 0;
          const end = match[2] ? parseInt(match[2], 10) : buffer.length - 1;
          // A range past the end must be answered with 416, otherwise Chromium
          // receives a 200 with mismatched headers and may refuse to play.
          if (start >= buffer.length) {
            return new Response('Range Not Satisfiable', {
              status: 416,
              headers: { 'Content-Range': `bytes */${buffer.length}` },
            });
          }
          if (start <= end) {
            const safeEnd = Math.min(end, buffer.length - 1);
            const slice = buffer.subarray(start, safeEnd + 1);
            return new Response(slice, {
              status: 206,
              headers: {
                ...headers,
                'Content-Range': `bytes ${start}-${safeEnd}/${buffer.length}`,
                'Content-Length': String(slice.length),
              },
            });
          }
        }
      }

      return new Response(buffer, { status: 200, headers });
    } catch (err) {
      console.error('media protocol error:', err);
      return new Response('Internal error: ' + err.message, { status: 500 });
    }
  });
}

// Serve local, not-yet-imported files so the import dialog can preview them.
// Only image/video extensions are allowed; the library itself stays on media://.
function registerLocalFileProtocol() {
  const { getMime, isSupported } = require('./mime');
  protocol.handle('localfile', async (request) => {
    try {
      const url = new URL(request.url);
      const filePath = decodeURIComponent(url.pathname.replace(/^\/+/, ''));
      if (!filePath || !isSupported(filePath) || !fs.existsSync(filePath)) {
        return new Response('Not found', { status: 404 });
      }
      const buf = await fs.promises.readFile(filePath);

      // Thumbnail strip in the import dialog also needs downscaling
      if (url.searchParams.get('thumb') === '1') {
        const thumb = await makeThumbnailAny(buf, getMime(filePath));
        if (thumb) {
          return new Response(thumb.buf, {
            status: 200,
            headers: {
              'Content-Type': thumb.mime,
              'Content-Length': String(thumb.buf.length),
              'Cache-Control': 'no-store',
            },
          });
        }
      }

      return new Response(buf, {
        status: 200,
        headers: {
          'Content-Type': getMime(filePath) || 'application/octet-stream',
          'Content-Length': String(buf.length),
        },
      });
    } catch (err) {
      return new Response('Error: ' + err.message, { status: 500 });
    }
  });
}

app.whenReady().then(() => {
  videoFix.cleanupStaleTemp();
  migrateLegacyConfig(dataDir);
  config.init(app);
  registerMediaProtocol();
  registerLocalFileProtocol();
  registerIpcHandlers();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
