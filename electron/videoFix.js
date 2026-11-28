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
 * Write the first frame to a JPEG. Reading from a real file (not a pipe) lets
 * ffmpeg seek, which is required when the moov atom is at the end.
 */
function extractFirstFrame(srcPath, destPath, maxSide) {
  const ffmpegPath = getFfmpegPath();
  if (!ffmpegPath) return Promise.resolve(false);

  return new Promise((resolve) => {
    const proc = spawn(ffmpegPath, [
      '-v', 'error', '-y',
      '-i', srcPath,
      '-frames:v', '1',
      '-vf', `scale='min(${maxSide || 400},iw)':-2`,
      '-q:v', '3',
      destPath,
    ]);
    proc.on('error', () => resolve(false));
    proc.on('close', (code) => {
      resolve(code === 0 && fs.existsSync(destPath) && fs.statSync(destPath).size > 0);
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
};
