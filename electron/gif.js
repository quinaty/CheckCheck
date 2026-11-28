const fs = require('fs');

/**
 * Walk the sub-block chain used by GIF data sections.
 * Each sub-block is: [size byte][size bytes of data], terminated by a 0x00 byte.
 */
function skipSubBlocks(buf, offset) {
  while (offset < buf.length) {
    const size = buf[offset];
    offset += 1;
    if (size === 0) break;
    offset += size;
  }
  return offset;
}

/**
 * Parse a GIF and return its total animation duration in seconds.
 * Sums the per-frame delay from each Graphic Control Extension.
 * Returns null when the file is not a GIF or has no frames.
 */
function getGifDuration(filePath) {
  let buf;
  try {
    buf = fs.readFileSync(filePath);
  } catch {
    return null;
  }
  if (buf.length < 14) return null;
  const sig = buf.toString('ascii', 0, 6);
  if (sig !== 'GIF89a' && sig !== 'GIF87a') return null;

  let offset = 6;
  // Logical Screen Descriptor is 7 bytes; the packed field flags a global color table
  const packed = buf[offset + 4];
  const gctFlag = (packed & 0x80) !== 0;
  const gctSize = gctFlag ? 3 * Math.pow(2, (packed & 0x07) + 1) : 0;
  offset += 7 + gctSize;

  let totalDelayCs = 0; // delays are stored in centiseconds (1/100 s)
  let frames = 0;
  let pendingDelay = 0;

  while (offset < buf.length) {
    const blockType = buf[offset];

    if (blockType === 0x3b) break; // trailer

    if (blockType === 0x21) {
      // Extension block
      const label = buf[offset + 1];
      offset += 2;
      if (label === 0xf9) {
        // Graphic Control Extension: [size=4][packed][delay u16le][transparent idx][terminator]
        const blockSize = buf[offset];
        const delay = buf.readUInt16LE(offset + 2);
        pendingDelay = delay;
        offset += 1 + blockSize;
        if (buf[offset] === 0x00) offset += 1;
      } else {
        offset = skipSubBlocks(buf, offset);
      }
    } else if (blockType === 0x2c) {
      // Image Descriptor: 10 bytes, optional local color table, then LZW data
      const idPacked = buf[offset + 9];
      const lctFlag = (idPacked & 0x80) !== 0;
      const lctSize = lctFlag ? 3 * Math.pow(2, (idPacked & 0x07) + 1) : 0;
      offset += 10 + lctSize;
      offset += 1; // LZW minimum code size
      offset = skipSubBlocks(buf, offset);
      frames++;
      // Browsers treat a 0 delay as ~10cs, so mirror that for a realistic duration
      totalDelayCs += pendingDelay > 0 ? pendingDelay : 10;
      pendingDelay = 0;
    } else {
      // Unknown block type; stop parsing defensively
      break;
    }
  }

  if (frames === 0) return null;
  return totalDelayCs / 100;
}

module.exports = { getGifDuration };
