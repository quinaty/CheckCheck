// Video compatibility helpers.
// Chromium (Electron) cannot decode HEVC/H.265, 10-bit H.264, many AC-3/E-AC-3
// audio tracks or several exotic containers. Those files import fine but then
// show a blank picture while the audio/progress bar keeps moving, or refuse to
// play at all. We detect that up front with ffmpeg and transcode to H.264/AAC
// MP4, which Chromium always plays.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { getFfmpegPath } = require('./ffmpeg');

// Chromium-safe video codecs / pixel formats / audio codecs
const OK_VIDEO = new Set(['h264', 'vp8', 'vp9', 'av1']);
const OK_AUDIO = new Set(['aac', 'mp3', 'opus', 'vorbis']);
const OK_PIX = new Set(['yuv420p', 'yuvj420p', 'nv12']);

// Temporary files keep plaintext out of the library while ffmpeg works.
const TEMP_PREFIX = 'mtm-media-';

function tempPath(ext) {
  return path.join(
    os.tmpdir(),
    `${TEMP_PREFIX}${crypto.randomBytes(8).toString('hex')}${ext || '.bin'}`
  );
}

// Remove leftovers from a previous crash; harmless when nothing matches.
function cleanupStaleTemp() {
  try {
    for (const name of fs.readdirSync(os.tmpdir())) {
      if (name.startsWith(TEMP_PREFIX)) {
        try { fs.unlinkSync(path.join(os.tmpdir(), name)); } catch {}
      }
    }
  } catch {}
}

function removeTemp(filePath) {
  if (!filePath) return;
  try { fs.unlinkSync(filePath); } catch {}
}

/**
 * Inspect a video file. Resolves with codec info parsed from ffmpeg's stderr.
 */
function probeVideo(filePath) {
  const ffmpegPath = getFfmpegPath();
  if (!ffmpegPath) return Promise.resolve({ video: null, audio: null, pixFmt: null, error: 'ffmpeg 不可用' });

  return new Promise((resolve) => {
    const proc = spawn(ffmpegPath, ['-hide_banner', '-i', filePath], { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    proc.stderr.on('data', (d) => { stderr += d.toString(); });
    proc.on('error', (e) => resolve({ video: null, audio: null, pixFmt: null, error: e.message }));
    proc.on('close', () => {
      const v = /Stream #\d+:\d+[^:]*: Video: ([a-zA-Z0-9_]+)/.exec(stderr);
      const a = /Stream #\d+:\d+[^:]*: Audio: ([a-zA-Z0-9_]+)/.exec(stderr);
      const p = /Video:[^\n]*?,\s*([a-z0-9_]+)(?:\(|,|\s)/.exec(stderr);
      resolve({
        video: v ? v[1].toLowerCase() : null,
        audio: a ? a[1].toLowerCase() : null,
        pixFmt: p ? p[1].toLowerCase() : null,
        error: null,
      });
    });
  });
}

// Whether the file must be rewritten for Chromium to show a picture.
function needsTranscode(info) {
  if (!info || !info.video) return true; // unknown/unparseable: safest to rewrite
  if (!OK_VIDEO.has(info.video)) return true;
  // H.264 10-bit / 4:2:2 is still unsupported by most Chromium builds
  if (info.video === 'h264' && info.pixFmt && !OK_PIX.has(info.pixFmt)) return true;
  if (info.audio && !OK_AUDIO.has(info.audio)) return true;
  return false;
}

/**
 * Transcode to H.264 + AAC MP4. `-movflags +faststart` also fixes files whose
 * moov atom sits at the end, which breaks streaming playback.
 */
function transcodeToMp4(srcPath, destPath) {
  const ffmpegPath = getFfmpegPath();
  if (!ffmpegPath) return Promise.resolve({ ok: false, error: 'ffmpeg 不可用' });

  return new Promise((resolve) => {
    const proc = spawn(ffmpegPath, [
      '-v', 'error', '-y',
      '-i', srcPath,
      '-map', '0:v:0',
      '-map', '0:a:0?',
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-crf', '20',
      '-pix_fmt', 'yuv420p',
      '-c:a', 'aac',
      '-b:a', '160k',
      '-movflags', '+faststart',
      destPath,
    ]);
    let stderr = '';
    proc.stderr.on('data', (d) => { stderr += d.toString(); });
    proc.on('error', (e) => resolve({ ok: false, error: e.message }));
    proc.on('close', (code) => {
      const ok = code === 0 && fs.existsSync(destPath) && fs.statSync(destPath).size > 0;
      resolve(ok ? { ok: true } : { ok: false, error: stderr.slice(-400) || `ffmpeg 退出码 ${code}` });
    });
  });
}

/**
 * 获取视频时长（秒）。解析 ffmpeg -i 输出的 Duration 行。
 */
function probeDuration(srcPath) {
  const ffmpegPath = getFfmpegPath();
  if (!ffmpegPath) return Promise.resolve(0);
  return new Promise((resolve) => {
    const proc = spawn(ffmpegPath, ['-hide_banner', '-i', srcPath], { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    proc.stderr.on('data', (d) => { stderr += d.toString(); });
    proc.on('error', () => resolve(0));
    proc.on('close', () => {
      // Duration: 00:03:42.17
      const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(stderr);
      if (!m) return resolve(0);
      const h = parseInt(m[1], 10);
      const mi = parseInt(m[2], 10);
      const s = parseFloat(m[3]);
      resolve(h * 3600 + mi * 60 + s);
    });
  });
}

/**
 * 抽取视频多个时间点的帧，返回每帧的文件路径 + 平均亮度（0-255）。
 * 采样点覆盖视频前 50% 的部分（封面通常不应该取最后一段）。
 */
function extractSampleFrames(srcPath, tmpDir, maxSide) {
  const ffmpegPath = getFfmpegPath();
  if (!ffmpegPath) return Promise.resolve([]);

  return probeDuration(srcPath).then((dur) => {
    // 采 5 个点：0.5s, 2s, 5s, 10s, 20s（如果视频够长）
    const candidates = [0.5, 2, 5, 10, 20];
    // 只保留时长内的点，且不超过 dur * 0.5
    const points = candidates.filter((t) => t < Math.max(1, dur * 0.6));
    if (points.length === 0) points.push(0); // 极短视频

    const jobs = points.map((t, idx) => {
      const framePath = path.join(tmpDir, `frame_${idx}.jpg`);
      return new Promise((resolveJob) => {
        const proc = spawn(ffmpegPath, [
          '-v', 'error', '-y',
          '-ss', String(t),
          '-i', srcPath,
          '-frames:v', '1',
          '-vf', `scale='min(${maxSide || 400},iw)':-2`,
          '-q:v', '3',
          framePath,
        ]);
        proc.on('error', () => resolveJob(null));
        proc.on('close', (code) => {
          if (code === 0 && fs.existsSync(framePath) && fs.statSync(framePath).size > 0) {
            resolveJob({ path: framePath, time: t });
          } else {
            resolveJob(null);
          }
        });
      });
    });
    return Promise.all(jobs);
  });
}

/**
 * 用 ffmpeg 的 signalstats 计算一帧的平均亮度（YAVG）。
 * 返回 0-255 的亮度值，失败返回 0。
 */
function computeBrightness(framePath) {
  const ffmpegPath = getFfmpegPath();
  if (!ffmpegPath) return Promise.resolve(0);
  return new Promise((resolve) => {
    const proc = spawn(ffmpegPath, [
      '-v', 'info', '-i', framePath,
      '-vf', "signalstats,metadata=print:key=lavfi.signalstats.YAVG",
      '-f', 'null', '-',
    ], { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    proc.stderr.on('data', (d) => { stderr += d.toString(); });
    proc.on('error', () => resolve(0));
    proc.on('close', () => {
      const m = /YAVG=([\d.]+)/.exec(stderr);
      resolve(m ? parseFloat(m[1]) : 0);
    });
  });
}

/**
 * Write the first non-black frame to a JPEG.
 * 抽取前 5 个时间点的帧，挑亮度最高的那一帧作为封面——
 * 比「blackdetect + 单次 seek」鲁棒得多，能应对很暗但不是纯黑的开头。
 */
async function extractFirstFrame(srcPath, destPath, maxSide) {
  const ffmpegPath = getFfmpegPath();
  if (!ffmpegPath) return false;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtm-thumb-'));
  try {
    const frames = (await extractSampleFrames(srcPath, tmpDir, maxSide)).filter(Boolean);
    if (frames.length === 0) return false;

    // 计算每帧亮度，挑最高的
    const scored = [];
    for (const f of frames) {
      const bright = await computeBrightness(f.path);
      scored.push({ ...f, bright });
    }
    scored.sort((a, b) => b.bright - a.bright);
    const best = scored[0];

    // 把亮度最高的帧复制到 destPath
    fs.copyFileSync(best.path, destPath);
    return fs.existsSync(destPath) && fs.statSync(destPath).size > 0;
  } catch {
    return false;
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

module.exports = {
  tempPath,
  removeTemp,
  cleanupStaleTemp,
  probeVideo,
  needsTranscode,
  transcodeToMp4,
  extractFirstFrame,
  probeDuration,
};
