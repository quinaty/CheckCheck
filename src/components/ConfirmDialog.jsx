import React, { useEffect, useRef, useState } from 'react';
import { registerConfirmHandler, refocus } from '../helpers';

// 应用内确认框：替代 window.confirm，避免原生对话框关闭后丢掉键盘焦点。
export default function ConfirmDialog() {
  const [state, setState] = useState(null); // { message, resolve }
  const okRef = useRef(null);

  useEffect(() => {
    return registerConfirmHandler(
      (message) => new Promise((resolve) => setState({ message, resolve }))
    );
  }, []);

  useEffect(() => {
    if (state && okRef.current) okRef.current.focus();
  }, [state]);

  if (!state) return null;

  const finish = (value) => {
    const resolve = state.resolve;
    setState(null);
    resolve(value);
    refocus(0);
  };

  return (
    <div
      className="dialog-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) finish(false);
      }}
    >
      <div
        className="dialog confirm-dialog"
        role="dialog"
        aria-modal="true"
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            finish(false);
          } else if (e.key === 'Enter') {
            e.stopPropagation();
            finish(true);
          }
        }}
      >
        <div className="confirm-message">{state.message}</div>
        <div className="dialog-actions">
          <button className="ghost" onClick={() => finish(false)}>取消</button>
          <button ref={okRef} onClick={() => finish(true)}>确定</button>
        </div>
      </div>
    </div>
  );
}
