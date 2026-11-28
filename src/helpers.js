// Helper to get the decrypted media URL served via the custom protocol.
// The id goes in the path because a bare numeric host gets normalized into an
// IPv4 address by the URL parser (media://1 -> media://0.0.0.1).
export function mediaUrl(id) {
  return `media://local/${id}`;
}

// Small, downscaled version used by grids. Rendering full-resolution bitmaps in
// a 150-item grid exhausts memory, so the main process scales them for us.
export function thumbUrl(id) {
  return `media://local/${id}?thumb=1`;
}

// URL for previewing a local file that has not been imported yet.
export function localFileUrl(filePath) {
  return `localfile://local/${encodeURIComponent(filePath)}`;
}

// Downscaled version of a local, not-yet-imported file (used in thumbnail strips).
export function localFileThumbUrl(filePath) {
  return `localfile://local/${encodeURIComponent(filePath)}?thumb=1`;
}

const IMAGE_EXT = ['.jpg', '.jpeg', '.png', '.gif', '.bmp', '.webp', '.avif', '.tiff', '.tif'];

// ---- 键盘焦点修复 ----
// Windows 上原生 confirm 关闭、或退出全屏后，窗口有时会丢失键盘焦点：
// 输入框看起来能点、光标也在，但敲键盘没有任何反应。把焦点显式还给窗口可修复。
let refocusTimer = null;

export function refocus(delay = 0) {
  const run = () => {
    try { window.api && window.api.refocus && window.api.refocus(); } catch {}
  };
  if (delay > 0) {
    clearTimeout(refocusTimer);
    refocusTimer = setTimeout(run, delay);
  } else {
    requestAnimationFrame(run);
  }
}

// window.confirm 的替代：关闭原生对话框后自动把键盘焦点还给窗口。
export function appConfirm(message) {
  const ok = window.confirm(message);
  refocus(0);
  return ok;
}


// Whether a not-yet-imported file path points to an image (vs a video).
export function isImagePath(filePath) {
  const lower = (filePath || '').toLowerCase();
  return IMAGE_EXT.some((ext) => lower.endsWith(ext));
}
