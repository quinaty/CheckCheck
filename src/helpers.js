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
// Windows 上原生对话框关闭、或退出全屏后，窗口有时会丢失键盘焦点：
// 输入框看起来能点、光标也在，但敲键盘没有任何反应。把焦点显式还给窗口可修复。
let refocusTimer = null;

export function refocus(delay = 0) {
  const run = () => {
    const active = document.activeElement;
    // 窗口重新激活时 Chromium 可能把元素焦点重置到 body，把原来的焦点还回去
    const restore = () => {
      if (!active || !active.isConnected || active === document.body) return;
      if (document.activeElement === active) return;
      if (typeof active.focus !== 'function') return;
      try { active.focus({ preventScroll: true }); } catch {}
    };
    let pending = null;
    try { pending = window.api && window.api.refocus ? window.api.refocus() : null; } catch {}
    restore();
    // IPC 在主进程执行完可能再次清掉元素焦点，完成后再恢复一次
    if (pending && typeof pending.then === 'function') pending.then(restore, restore);
  };
  if (delay > 0) {
    clearTimeout(refocusTimer);
    refocusTimer = setTimeout(run, delay);
  } else {
    requestAnimationFrame(run);
  }
}

// ---- 应用内确认框 ----
// 不使用 window.confirm：Windows 上原生确认对话框关闭后 webContents 会丢键盘
// 焦点（输入框点得进、打不出字）。应用内确认框不会夺走窗口焦点，从根上避免该问题。
let confirmHandler = null;

// ConfirmDialog 挂载时注册，返回卸载函数
export function registerConfirmHandler(handler) {
  confirmHandler = handler;
  return () => {
    if (confirmHandler === handler) confirmHandler = null;
  };
}

export function confirmAction(message) {
  if (confirmHandler) return confirmHandler(message);
  // 兜底：确认框组件尚未挂载时退回原生对话框
  const ok = window.confirm(message);
  refocus(0);
  return Promise.resolve(ok);
}


// Whether a not-yet-imported file path points to an image (vs a video).
export function isImagePath(filePath) {
  const lower = (filePath || '').toLowerCase();
  return IMAGE_EXT.some((ext) => lower.endsWith(ext));
}
