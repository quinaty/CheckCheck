import React, { useState } from 'react';
import { useStore } from '../store';
import { confirmAction, refocus } from '../helpers';

const api = window.api;

export default function SettingsDialog({ onClose }) {
  const libraryPath = useStore((s) => s.libraryPath);
  const settings = useStore((s) => s.settings);
  const updateSettings = useStore((s) => s.updateSettings);
  const loadConfig = useStore((s) => s.loadConfig);
  const loadMedia = useStore((s) => s.loadMedia);

  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirmPwd, setConfirmPwd] = useState('');
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState(null); // { type: 'ok' | 'err', text }
  const [progress, setProgress] = useState(null);

  const changePassword = async () => {
    setMsg(null);
    if (!current) return setMsg({ type: 'err', text: '请输入当前密码' });
    if (next.length < 4) return setMsg({ type: 'err', text: '新密码至少 4 位' });
    if (next !== confirmPwd) return setMsg({ type: 'err', text: '两次输入的新密码不一致' });

    setBusy('正在用新密钥重新加密所有文件，请勿关闭应用…');
    const res = await api.changePassword({ currentPassword: current, newPassword: next });
    setBusy('');
    if (res.ok) {
      setCurrent('');
      setNext('');
      setConfirmPwd('');
      setMsg({ type: 'ok', text: `密码已修改，已重新加密 ${res.count} 个文件` });
    } else {
      setMsg({ type: 'err', text: res.error });
    }
  };

  const changeLibrary = async () => {
    setMsg(null);
    const target = await api.chooseLibraryPath();
    if (!target) return;
    // 原生选择目录对话框关闭后把键盘焦点还给窗口
    refocus(0);
    if (!(await confirmAction(`将媒体库迁移到：\n${target}\n\n所有加密文件与数据库会被移动到新目录，期间请勿关闭应用。继续？`))) return;

    setBusy('正在迁移媒体库…');
    const res = await api.migrateLibrary(target);
    setBusy('');
    if (res.ok) {
      await loadConfig();
      setMsg({ type: 'ok', text: `迁移完成，已移动 ${res.moved} 个文件` });
    } else {
      setMsg({ type: 'err', text: res.error });
    }
  };

  const fixVideos = async () => {
    setMsg(null);
    setBusy('正在检测并转换不兼容的视频，请不要关闭应用…');
    const off = api.onRepairProgress((p) => setProgress(p));
    try {
      const res = await api.repairVideos();
      if (res.ok) {
        const fixed = res.results.filter((r) => r.status === 'fixed').length;
        const failed = res.results.filter((r) => r.status === 'failed').length;
        const okCount = res.results.length - fixed - failed;
        let text = `完成：转换 ${fixed} 个，本就兼容 ${okCount} 个`;
        if (failed) text += `，失败 ${failed} 个`;
        setMsg({ type: failed ? 'err' : 'ok', text });
        await loadMedia();
      } else {
        setMsg({ type: 'err', text: res.error });
      }
    } finally {
      off();
      setProgress(null);
      setBusy('');
    }
  };

  return (
    <div
      className="dialog-overlay"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div className="dialog settings-dialog">
        <h2>设置</h2>

        <section className="settings-section">
          <h3>媒体库目录</h3>
          <div className="path-row">
            <code className="path-value">{libraryPath || '-'}</code>
          </div>
          <button className="ghost" disabled={!!busy} onClick={changeLibrary}>
            更改库目录…
          </button>
          <p className="setting-hint">更改后会自动迁移全部加密文件与数据库。</p>
        </section>

        <section className="settings-section">
          <h3>修改主密码</h3>
          <div className="pwd-fields">
            <input
              type="password"
              placeholder="当前密码"
              value={current}
              onChange={(e) => setCurrent(e.target.value)}
              disabled={!!busy}
            />
            <input
              type="password"
              placeholder="新密码（至少 4 位）"
              value={next}
              onChange={(e) => setNext(e.target.value)}
              disabled={!!busy}
            />
            <input
              type="password"
              placeholder="确认新密码"
              value={confirmPwd}
              onChange={(e) => setConfirmPwd(e.target.value)}
              disabled={!!busy}
            />
          </div>
          <button disabled={!!busy} onClick={changePassword}>
            修改密码
          </button>
          <p className="setting-hint">修改密码会用新密钥重新加密全部文件，请务必记住新密码。</p>
        </section>

        <section className="settings-section">
          <h3>画面显示</h3>
          <div className="segmented">
            <button
              className={settings?.displayMode === 'contain' || !settings?.displayMode ? 'active' : ''}
              disabled={!!busy}
              onClick={() => updateSettings({ displayMode: 'contain' })}
            >
              保持原分辨率
            </button>
            <button
              className={settings?.displayMode === 'fit' ? 'active' : ''}
              disabled={!!busy}
              onClick={() => updateSettings({ displayMode: 'fit' })}
            >
              适应屏幕
            </button>
            <button
              className={settings?.displayMode === 'fill' ? 'active' : ''}
              disabled={!!busy}
              onClick={() => updateSettings({ displayMode: 'fill' })}
            >
              填充适应屏幕
            </button>
          </div>
          <p className="setting-hint">
            保持原分辨率：小图按原始像素显示，超出窗口的大图等比缩小；
            适应屏幕：在保持长宽比的前提下等比放大或缩小，尽可能填满窗口且不超出；
            填充适应屏幕：纵向填满窗口，宽画面会裁掉左右部分。
            设置同时作用于查看器和幻灯片。
          </p>
        </section>

        <section className="settings-section">
          <h3>视频兼容性</h3>
          <button className="ghost" disabled={!!busy} onClick={fixVideos}>
            检测并修复无法播放的视频
          </button>
          <p className="setting-hint">
            部分视频（如 H.265/HEVC、10bit 或 AC-3 音轨）浏览器无法解码，会出现有声音无画面或无法播放。此操作会把它们转换为 H.264 + AAC，画质接近原文件，转换后原文件会被替换。
          </p>
          {progress && (
            <p className="setting-hint">
              {progress.index + 1}/{progress.total} · {progress.name} ·{' '}
              {progress.stage === 'transcode' ? '正在转换' : '正在读取'}
            </p>
          )}
        </section>

        {busy && <div className="settings-busy">{busy}</div>}
        {msg && (
          <div className={'settings-msg ' + (msg.type === 'ok' ? 'ok' : 'err')}>
            {msg.text}
          </div>
        )}

        <div className="dialog-actions">
          <button className="ghost" disabled={!!busy} onClick={onClose}>关闭</button>
        </div>
      </div>
    </div>
  );
}
