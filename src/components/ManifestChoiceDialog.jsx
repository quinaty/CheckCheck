import React, { useEffect, useRef } from 'react';

// 三态选择框：检测到 medbag 内附带元数据（tag/属性）时询问用户。
// onChoice('sync') | onChoice('discard') | onChoice('cancel')
export default function ManifestChoiceDialog({ fileName, fileCount, onChoice }) {
  const syncRef = useRef(null);

  useEffect(() => {
    if (syncRef.current) syncRef.current.focus();
  }, []);

  return (
    <div className="dialog-overlay">
      <div
        className="dialog confirm-dialog"
        role="dialog"
        aria-modal="true"
        onKeyDown={(e) => {
          if (e.key === 'Escape') onChoice('cancel');
        }}
      >
        <div className="confirm-message">
          加密包 <strong>{fileName}</strong> 内含 {fileCount} 个媒体的 <strong>tag 与属性</strong> 信息。
          <br />
          入库后要同步这些信息吗？
        </div>
        <div className="dialog-actions">
          <button className="ghost" onClick={() => onChoice('cancel')}>取消导入</button>
          <button className="ghost" onClick={() => onChoice('discard')}>只导入媒体，丢弃元数据</button>
          <button ref={syncRef} onClick={() => onChoice('sync')}>同步 tag 与属性</button>
        </div>
      </div>
    </div>
  );
}
