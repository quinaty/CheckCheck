// Cache decrypted media buffers so repeated range requests (video seeking,
// thumbnail loads) do not re-read and re-decrypt the whole file every time.
// Decryption is CPU heavy and the plaintext can be large, so caching is capped
// by total bytes and decryptions are limited in concurrency.

const MAX_TOTAL_BYTES = 192 * 1024 * 1024; // 192MB of plaintext at most
const MAX_CONCURRENT = 2;
const MAX_THUMBS = 400;

const cache = new Map(); // key -> Buffer (insertion order = LRU order)
const pending = new Map(); // key -> Promise<Buffer>
const thumbs = new Map(); // media id -> { buf, mime }
let totalBytes = 0;

let activeJobs = 0;
const waiting = [];

function acquireSlot() {
  if (activeJobs < MAX_CONCURRENT) {
    activeJobs += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => waiting.push(resolve));
}

function releaseSlot() {
  activeJobs -= 1;
  const next = waiting.shift();
  if (next) {
    activeJobs += 1;
    next();
  }
}

function evictOverflow() {
  while (totalBytes > MAX_TOTAL_BYTES && cache.size > 0) {
    const [key, buf] = cache.entries().next().value;
    cache.delete(key);
    totalBytes -= buf.length;
  }
}

/**
 * Get a decrypted buffer for a cache key, decrypting on miss.
 * Concurrent requests for the same key share a single decryption.
 */
async function getDecryptedBuffer(key, loadAndDecrypt, options = {}) {
  const cached = cache.get(key);
  if (cached) {
    // Refresh LRU position
    cache.delete(key);
    cache.set(key, cached);
    return cached;
  }

  const inFlight = pending.get(key);
  if (inFlight) return inFlight;

  const task = (async () => {
    await acquireSlot();
    try {
      const buf = await loadAndDecrypt();
      if (options.cache !== false && buf.length <= MAX_TOTAL_BYTES) {
        totalBytes += buf.length;
        cache.set(key, buf);
        evictOverflow();
      }
      return buf;
    } finally {
      releaseSlot();
    }
  })();

  pending.set(key, task);
  try {
    return await task;
  } finally {
    pending.delete(key);
  }
}

function getThumb(id) {
  const hit = thumbs.get(id);
  if (!hit) return null;
  // Refresh LRU position
  thumbs.delete(id);
  thumbs.set(id, hit);
  return hit;
}

function setThumb(id, thumb) {
  thumbs.set(id, thumb);
  while (thumbs.size > MAX_THUMBS) {
    thumbs.delete(thumbs.keys().next().value);
  }
}

function clearMediaCache() {
  cache.clear();
  pending.clear();
  thumbs.clear();
  totalBytes = 0;
}

module.exports = { getDecryptedBuffer, getThumb, setThumb, clearMediaCache };
