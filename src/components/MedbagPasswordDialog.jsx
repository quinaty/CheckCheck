import React, { useEffect, useRef, useState } from 'react';

// 应用内密码输入框：替代 window.prompt，避免原生框关闭后丢键盘焦点。
// onSubmit(password)：password 已 trim，留空字符串表示「使用主密码」。
export default function MedbagPasswordDialog({ fileName, onSubmit, onCancel }) {
  const [password, setPassword] = useState('');
  const inputRef = useRef(null);

  useEffect(() => {
    if (inputRef.current) inputRef.current.focus();
  }, []);

  const submit = () => onSubmit(password.trim());

  return (
    <div
      className="dialog-overlay"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onCancel(); }}
    >
      <div
        className="dialog confirm-dialog"
        role="dialog"
        aria-modal="true"
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            onCancel();
          } else if (e.key === 'Enter') {
            e.stopPropagation();
            submit();
          }
        }}
      >
        <div className="confirm-message">
          识别到加密媒体包：<strong>{fileName}</strong>
          <br />
          请输入密码（留空 = 使用主密码）：
        </div>
        <input
          ref={inputRef}
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="留空则使用主密码"
          style={{ width: '100%', boxSizing: 'border-box', margin: '8px 0' }}
        />
        <div className="dialog-actions">
          <button className="ghost" onClick={onCancel}>取消</button>
          <button onClick={submit}>导入</button>
        </div>
      </div>
    </div>
  );
}
