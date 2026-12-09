const Jimp = require('jimp');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');

// ffmpeg-static resolves the bundled ffmpeg binary path
const { getFfmpegPath } = require('./ffmpeg');
const { detectLeadingBlackEnd } = require('./videoFix');
const ffmpegPath = getFfmpegPath();

const HASH_SIZE = 8; // 8x8 = 64 bits
const DCT_SIZE = 32; // resize to 32x32 before DCT

/**
 * 1D DCT-II (type-II) applied to a row of length N.
 */
function dct1d(input) {
  const N = input.length;
  const result = new Array(N);
  for (let k = 0; k < N; k++) {
    let sum = 0;
    for (let n = 0; n < N; n++) {
      sum += input[n] * Math.cos((Math.PI / N) * (n + 0.5) * k);
    }
    result[k] = sum;
  }
  return result;
}

/**
 * 2D DCT-II: apply 1D DCT to each row, then each column.
 */
function dct2d(matrix) {
  const N = matrix.length;
  // rows
  const rowTransformed = matrix.map((row) => dct1d(row));
  // columns
  const result = Array.from({ length: N }, () => new Array(N));
  for (let col = 0; col < N; col++) {
    const column = new Array(N);
    for (let row = 0; row < N; row++) {
      column[row] = rowTransformed[row][col];
    }
    const transformed = dct1d(column);
    for (let row = 0; row < N; row++) {
      result[row][col] = transformed[row];
    }
  }
  return result;
}

/**
 * Compute a 64-bit hash from a DCT_SIZE x DCT_SIZE grayscale matrix.
 * Returns a 16-char hex string.
 */
function hashFromMatrix(matrix) {
  const dct = dct2d(matrix);

  // Take top-left HASH_SIZE x HASH_SIZE, skip DC term (0,0)
  const lowFreq = [];
  for (let y = 0; y < HASH_SIZE; y++) {
    for (let x = 0; x < HASH_SIZE; x++) {
      if (x === 0 && y === 0) continue;
      lowFreq.push(dct[y][x]);
    }
  }

  // Median
  const sorted = [...lowFreq].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];

  // Build 64-bit hash: bit = 1 if value > median
  // Re-add DC position as bit 0 to keep 64 bits (always 0)
  const bits = [];
  for (let y = 0; y < HASH_SIZE; y++) {
    for (let x = 0; x < HASH_SIZE; x++) {
      if (x === 0 && y === 0) {
        bits.push(0);
      } else {
        bits.push(dct[y][x] > median ? 1 : 0);
      }
    }
  }

  // Convert bits to hex (16 hex chars for 64 bits)
  let hex = '';
  for (let i = 0; i < bits.length; i += 4) {
    const nibble =
      (bits[i] << 3) | (bits[i + 1] << 2) | (bits[i + 2] << 1) | bits[i + 3];
    hex += nibble.toString(16);
  }
  return hex;
}

/**
 * Compute pHash from a Jimp instance.
 */
async function hashImageFromJimp(jimpImage) {
  const img = jimpImage
    .grayscale()
    .resize(DCT_SIZE, DCT_SIZE, Jimp.RESIZE_BILINEAR);

  const matrix = [];
  for (let y = 0; y < DCT_SIZE; y++) {
    const row = [];
    for (let x = 0; x < DCT_SIZE; x++) {
      row.push(Jimp.intToRGBA(img.getPixelColor(x, y)).r);
    }
    matrix.push(row);
  }
  return hashFromMatrix(matrix);
}

/**
 * Decode via Electron nativeImage (supports webp and anything Chromium decodes).
 */
function hashImageViaNativeImage(filePath) {
  const { nativeImage } = require('electron');
  const img = nativeImage.createFromPath(filePath);
  if (img.isEmpty()) {
    throw new Error('nativeImage 无法解码该图片');
  }
  const small = img.resize({ width: DCT_SIZE, height: DCT_SIZE, quality: 'good' });
  const bmp = small.toBitmap(); // BGRA
  const matrix = [];
  for (let y = 0; y < DCT_SIZE; y++) {
    const row = [];
    for (let x = 0; x < DCT_SIZE; x++) {
      const i = (y * DCT_SIZE + x) * 4;
      const b = bmp[i];
      const g = bmp[i + 1];
      const r = bmp[i + 2];
      row.push(Math.round(0.299 * r + 0.587 * g + 0.114 * b));
    }
    matrix.push(row);
  }
  return hashFromMatrix(matrix);
}

/**
 * Decode via ffmpeg as a last resort (covers formats neither Jimp nor
 * nativeImage can read).
 */
async function hashImageViaFfmpeg(filePath) {
  if (!ffmpegPath) throw new Error('ffmpeg 不可用');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtm-img-'));
  const pngPath = path.join(tmpDir, 'img.png');
  try {
    await runFfmpeg([
      '-y',
      '-i', filePath,
      '-frames:v', '1',
      '-vf', `scale=${DCT_SIZE}:${DCT_SIZE}`,
      pngPath,
    ]);
    const img = await Jimp.read(pngPath);
    return hashImageFromJimp(img);
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

/**
 * Run ffmpeg with the given args, resolving on exit code 0.
 */
function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath, args, { stdio: 'ignore' });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exited with code ${code}`));
    });
  });
}

/**
 * Decode via sharp (covers AVIF/HEIF, which neither Jimp nor nativeImage read).
 */
async function hashImageViaSharp(filePath) {
  let sharp;
  try {
    sharp = require('sharp');
  } catch {
    throw new Error('sharp 不可用');
  }
  // 必须传 Buffer：sharp 以文件路径为输入时会由 libvips 持有文件句柄，
  // 导致导入后源文件删不掉（EBUSY）。
  const input = await fs.promises.readFile(filePath);
  const raw = await sharp(input)
    .grayscale()
    .resize(DCT_SIZE, DCT_SIZE, { fit: 'fill' })
    .raw()
    .toBuffer();
  if (raw.length < DCT_SIZE * DCT_SIZE) throw new Error('sharp 输出尺寸异常');
  const matrix = [];
  for (let y = 0; y < DCT_SIZE; y++) {
    const row = [];
    for (let x = 0; x < DCT_SIZE; x++) {
      row.push(raw[y * DCT_SIZE + x]);
    }
    matrix.push(row);
  }
  return hashFromMatrix(matrix);
}

/**
 * Compute pHash for an image file, with layered decoders:
 * Jimp (common formats) -> nativeImage (webp etc.) -> sharp (AVIF) -> ffmpeg.
 */
async function hashImage(filePath) {
  const errors = [];
  try {
    const img = await Jimp.read(filePath);
    return await hashImageFromJimp(img);
  } catch (e) {
    errors.push('Jimp: ' + (e && e.message));
  }
  try {
    return hashImageViaNativeImage(filePath);
  } catch (e) {
    errors.push('nativeImage: ' + (e && e.message));
  }
  try {
    return await hashImageViaSharp(filePath);
  } catch (e) {
    errors.push('sharp: ' + (e && e.message));
  }
  try {
    return await hashImageViaFfmpeg(filePath);
  } catch (e) {
    errors.push('ffmpeg: ' + (e && e.message));
  }
  throw new Error('图片解码失败 (' + errors.join(' | ') + ')');
}

/**
 * Extract a representative frame from a video using ffmpeg and hash it.
 * Picks a frame near the start (at 1 second, or first frame for short videos).
 */
async function hashVideo(filePath) {
  if (!ffmpegPath) {
    throw new Error('ffmpeg not available; cannot hash video');
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtm-'));
  const framePath = path.join(tmpDir, 'frame.png');

  try {
    // 先探测开头黑屏段，seek 到非黑屏位置再哈希——避免前几秒黑屏的视频
    // 抽取出一张全黑帧，与另一张同样前几秒黑屏的视频误判为相似
    const blackEnd = await detectLeadingBlackEnd(filePath, 30);
    const seekPoint = blackEnd > 0.5 ? blackEnd + 0.3 : 1;

    await new Promise((resolve, reject) => {
      const proc = spawn(
        ffmpegPath,
        [
          '-y',
          '-ss', String(seekPoint),
          '-i', filePath,
          '-frames:v', '1',
          '-vf', 'scale=320:-1',
          framePath,
        ],
        { stdio: 'ignore' }
      );
      proc.on('error', reject);
      proc.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(`ffmpeg exited with code ${code}`));
      });
      proc.on('exit', (code) => {
        if (code === 0) resolve();
      });
    });

    // If seeking past duration produced no frame, retry at 0
    if (!fs.existsSync(framePath) || fs.statSync(framePath).size === 0) {
      await new Promise((resolve, reject) => {
        const proc = spawn(
          ffmpegPath,
          [
            '-y',
            '-i', filePath,
            '-frames:v', '1',
            '-vf', 'scale=320:-1',
            framePath,
          ],
          { stdio: 'ignore' }
        );
        proc.on('error', reject);
        proc.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg code ${code}`))));
      });
    }

    const img = await Jimp.read(framePath);
    return hashImageFromJimp(img);
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }
}

/**
 * Compute pHash for a media file based on its mime type.
 */
async function hashMedia(filePath, mime) {
  if (mime.startsWith('image/')) {
    return hashImage(filePath);
  }
  if (mime.startsWith('video/')) {
    return hashVideo(filePath);
  }
  throw new Error('Unsupported mime type: ' + mime);
}

/**
 * Hamming distance between two 64-bit hashes represented as hex strings.
 */
function hammingDistance(hashA, hashB) {
  if (!hashA || !hashB || hashA.length !== hashB.length) return 64;
  let dist = 0;
  for (let i = 0; i < hashA.length; i++) {
    const a = parseInt(hashA[i], 16);
    const b = parseInt(hashB[i], 16);
    let xor = a ^ b;
    while (xor) {
      dist += xor & 1;
      xor >>= 1;
    }
  }
  return dist;
}

const SIMILAR_THRESHOLD = 5;

function isSimilar(hashA, hashB, threshold = SIMILAR_THRESHOLD) {
  return hammingDistance(hashA, hashB) <= threshold;
}

module.exports = {
  hashImage,
  hashVideo,
  hashMedia,
  hammingDistance,
  isSimilar,
  SIMILAR_THRESHOLD,
};
