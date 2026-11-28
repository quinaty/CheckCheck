import React, { useState } from 'react';

const api = window.api;

const SETUP_TIMEOUT_MS = 30000;

export default function SetupScreen({ onDone }) {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [libraryPath, setLibraryPath] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const choosePath = async () => {
    try {
      const p = await api.chooseLibraryPath();
      if (p) setLibraryPath(p);
    } catch (e) {
      setError('选择目录失败: ' + (e?.message || e));
    }
  };

  const submit = async () => {
    setError('');
    if (!password || password.length < 4) {
      setError('密码至少 4 位');
      return;
    }
    if (password !== confirm) {
      setError('两次输入的密码不一致');
      return;
    }
    if (!libraryPath) {
      setError('请选择媒体库目录');
      return;
    }
    if (!api || typeof api.setup !== 'function') {
      setError('主进程接口未就绪（preload 未加载），请重启应用');
      return;
    }

    setBusy(true);
    let timer;
    try {
      const res = await Promise.race([
        api.setup({ password, libraryPath }),
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('初始化超时（30 秒无响应）。请检查该目录是否可写，或换一个目录重试。')),
            SETUP_TIMEOUT_MS
          );
        }),
      ]);
      if (res && res.ok) {
        onDone();
        return;
      }
      setError((res && res.error) || '设置失败');
    } catch (e) {
      setError(e?.message || String(e));
    } finally {
      clearTimeout(timer);
      setBusy(false);
    }
  };

  return (
    <div className="auth-screen">
      <div className="auth-card">
        <h1>MediaTag Manager</h1>
        <div className="subtitle">首次使用，请设置主密码与媒体库目录</div>

        <div className="field">
          <label>主密码（用于加密所有媒体，忘记无法恢复）</label>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            disabled={busy}
            placeholder="输入主密码"
          />
        </div>
        <div className="field">
          <label>确认密码</label>
          <input
            type="password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            disabled={busy}
            placeholder="再次输入主密码"
          />
        </div>
        <div className="field">
          <label>媒体库目录（加密后的媒体将存放在此）</label>
          <div className="row">
            <input
              value={libraryPath}
              onChange={(e) => setLibraryPath(e.target.value)}
              disabled={busy}
              placeholder="选择或输入目录路径"
            />
            <button className="ghost" onClick={choosePath} disabled={busy}>浏览</button>
          </div>
        </div>

        <div className="error">{error}</div>
        <div className="actions">
          <button onClick={submit} disabled={busy}>
            {busy ? '初始化中…' : '完成设置'}
          </button>
        </div>
      </div>
    </div>
  );
}
