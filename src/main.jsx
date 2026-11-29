import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { refocus } from './helpers';

// 退出全屏、原生对话框之后，Windows 上窗口可能"看着有焦点"但 webContents
// 丢了键盘焦点。窗口重新激活时把焦点还给 webContents。
// 注意：不要在每次 pointerdown 时调用，窗口 focus 会把元素焦点重置到 body，
// 反而导致点击输入框后打不出字。
window.addEventListener('focus', () => refocus(0));

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
