import React, { useRef, useState } from 'react';

const api = window.api;

const UNLOCK_TIMEOUT_MS = 30000;

export default function UnlockScreen({ onUnlock }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const inputRef = useRef(null);

  const submit = async (e) => {
    e?.preventDefault();
    setError('');
    if (!api || typeof api.unlock !== 'function') {
      setError('主进程接口未就绪（preload 未加载），请重启应用');
      return;
    }
    setBusy(true);
    let timer;
    try {
      const res = await Promise.race([
        api.unlock(password),
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('解锁超时（30 秒无响应），请重试或重启应用。')),
            UNLOCK_TIMEOUT_MS
          );
        }),
      ]);
      if (res && res.ok) {
        onUnlock();
        return;
      }
      setError((res && res.error) || '解锁失败');
      // 密码错误：清空输入框并重新聚焦，方便直接重输
      setPassword('');
      if (inputRef.current) inputRef.current.focus();
    } catch (err) {
      setError(err?.message || String(err));
      setPassword('');
      if (inputRef.current) inputRef.current.focus();
    } finally {
      clearTimeout(timer);
      setBusy(false);
    }
  };

  return (
    <div className="auth-screen">
      <form className="auth-card" onSubmit={submit}>
        <h1>CheckCheck</h1>
        <div className="subtitle">输入主密码以解锁媒体库</div>

        <div className="field">
          <label>主密码</label>
          <input
            ref={inputRef}
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoFocus
            disabled={busy}
            placeholder="输入主密码"
          />
        </div>

        <div className="error">{error}</div>
        <div className="actions">
          <button type="submit" disabled={busy}>
            {busy ? '解锁中…' : '解锁'}
          </button>
        </div>
      </form>
    </div>
  );
}
