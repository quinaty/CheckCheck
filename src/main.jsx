import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { refocus } from './helpers';

// 退出查看器、原生对话框、退出全屏之后，Windows 上窗口可能"看着有焦点"但
// webContents 丢了键盘焦点：输入框点得进去、光标也在，敲键盘却没反应。
// 每次鼠标按下前把焦点显式还给 webContents，点击输入框后就一定能打字。
let lastRefocusAt = 0;
window.addEventListener('pointerdown', () => {
  const now = Date.now();
  if (now - lastRefocusAt < 300) return;
  lastRefocusAt = now;
  refocus(0);
}, true);
window.addEventListener('focus', () => refocus(0));

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
