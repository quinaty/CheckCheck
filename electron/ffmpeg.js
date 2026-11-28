const fs = require('fs');

let cachedPath = null;

/**
 * Resolve a usable ffmpeg binary.
 * 1. @ffmpeg-installer/ffmpeg (npm-distributed, most reliable)
 * 2. ffmpeg-static (only if the file looks complete)
 * 3. "ffmpeg" from the system PATH
 */
function getFfmpegPath() {
  if (cachedPath !== null) return cachedPath;

  try {
    const p = require('@ffmpeg-installer/ffmpeg').path;
    if (p && fs.existsSync(p)) {
      cachedPath = p;
      return cachedPath;
    }
  } catch {}

  try {
    const p = require('ffmpeg-static');
    if (p && fs.existsSync(p) && fs.statSync(p).size > 20 * 1024 * 1024) {
      cachedPath = p;
      return cachedPath;
    }
  } catch {}

  cachedPath = 'ffmpeg';
  return cachedPath;
}

module.exports = { getFfmpegPath };
