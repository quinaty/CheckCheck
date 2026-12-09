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
 * 探测视频开头黑屏段的结束时间（秒）。
 * 用 ffmpeg 的 blackdetect 滤镜，扫描前 maxScanSeconds 秒；若开头不是黑屏，返回 0。
 * 返回值：黑屏结束时间（秒，可能为小数）；探测失败时返回 0（fallback 取第一帧）。
 */
function detectLeadingBlackEnd(srcPath, maxScanSeconds) {
  const ffmpegPath = getFfmpegPath();
  if (!ffmpegPath) return Promise.resolve(0);
  const limit = maxScanSeconds || 30;

  return new Promise((resolve) => {
    const proc = spawn(ffmpegPath, [
      '-v', 'info',
      '-i', srcPath,
      '-vf', `blackdetect=d=0.1:pix_th=0.10`,
      '-t', String(limit),
      '-an',
      '-f', 'null',
      '-',
    ], { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    proc.stderr.on('data', (d) => { stderr += d.toString(); });
    proc.on('error', () => resolve(0));
    proc.on('close', () => {
      // 解析形如：[blackdetect] black_start:0 black_end:3.42 duration:3.42
      const m = /black_start:([\d.]+)\s+black_end:([\d.]+)/.exec(stderr);
      if (!m) return resolve(0);
      const start = parseFloat(m[1]);
      const end = parseFloat(m[2]);
      // 只关心「从 0 开始的黑屏段」：如果第一段黑屏不是从 0 开始，说明开头就是正常帧
      if (start > 0.5) return resolve(0);
      resolve(end);
    });
  });
}

/**
 * Write the first non-black frame to a JPEG.
 * 先 seek 到黑屏段结束位置再取帧，避免前几秒黑屏的视频抽出黑屏缩略图。
 * Reading from a real file (not a pipe) lets ffmpeg seek, which is required
 * when the moov atom is at the end.
 */
async function extractFirstFrame(srcPath, destPath, maxSide) {
  // 第一步：探测开头黑屏段结束时间
  const blackEnd = await detectLeadingBlackEnd(srcPath, 30);
  // seek 位置：黑屏结束后再多挪 0.3s，避免刚好跨在黑帧边界
  const seekPoint = blackEnd > 0.5 ? blackEnd + 0.3 : 0.5;

  const ffmpegPath = getFfmpegPath();
  if (!ffmpegPath) return false;

  return new Promise((resolve) => {
    const proc = spawn(ffmpegPath, [
      '-v', 'error', '-y',
      '-ss', String(seekPoint),
      '-i', srcPath,
      '-frames:v', '1',
      '-vf', `scale='min(${maxSide || 400},iw)':-2`,
      '-q:v', '3',
      destPath,
    ]);
    proc.on('error', () => resolve(false));
    proc.on('close', (code) => {
      if (code === 0 && fs.existsSync(destPath) && fs.statSync(destPath).size > 0) {
        return resolve(true);
      }
      // 取帧失败（可能 seek 点超出时长），fallback 取第一帧
      const retry = spawn(ffmpegPath, [
        '-v', 'error', '-y',
        '-i', srcPath,
        '-frames:v', '1',
        '-vf', `scale='min(${maxSide || 400},iw)':-2`,
        '-q:v', '3',
        destPath,
      ]);
      retry.on('error', () => resolve(false));
      retry.on('close', (c2) => {
        resolve(c2 === 0 && fs.existsSync(destPath) && fs.statSync(destPath).size > 0);
      });
    });
  });
}

module.exports = {
  tempPath,
  removeTemp,
  cleanupStaleTemp,
  probeVideo,
  needsTranscode,
  transcodeToMp4,
  extractFirstFrame,
  detectLeadingBlackEnd,
};
