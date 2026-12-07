import React, { useState } from 'react';

// 导出对话框：明确选择导出范围（选中 / 当前筛选）与导出方式（文件夹 / 压缩包 / 加密数据）。
// onChoose(scope, mode, password, includeMeta)：scope = 'selected' | 'filter'，mode = 'folder' | 'zip' | 'encrypted'
export default function ExportDialog({ selectedCount, filteredCount, onChoose, onClose }) {
  const usingSelected = selectedCount > 0;
  const [password, setPassword] = useState('');
  const [includeMeta, setIncludeMeta] = useState(true);
  // 只有用户点了「加密数据」才显示密码输入框；点其他导出方式不显示。
  const [showPassword, setShowPassword] = useState(false);
  const scopeText = usingSelected
    ? `将导出选中的 ${selectedCount} 个项目；若改为「按筛选」则导出符合当前 tag/属性条件的全部 ${filteredCount} 个。`
    : `当前没有选中媒体，将导出符合当前 tag/属性筛选条件的全部 ${filteredCount} 个媒体。`;

  const scope = usingSelected ? 'selected' : 'filter';

  const run = (mode) => {
    if (mode === 'encrypted') {
      // 展开密码框；若已有密码则直接导出。
      if (!showPassword) {
        setShowPassword(true);
        return;
      }
    }
    onChoose(scope, mode, password.trim(), includeMeta);
  };

  return (
    <div
      className="dialog-overlay"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="dialog export-dialog">
        <h2>导出媒体</h2>
        <p className="setting-hint">{scopeText}</p>
        <p className="setting-hint">导出后库中的媒体数据仍保留，不会被删除。</p>

        <div className="export-options">
          <button className="ghost export-option" onClick={() => run('folder')}>
            📁 导出为文件夹
            <span className="export-sub">每个媒体写成单独文件</span>
          </button>
          <button className="ghost export-option" onClick={() => run('zip')}>
            🗜 导出为压缩包
            <span className="export-sub">打包成一个 zip 文件</span>
          </button>
          <button
            className="ghost export-option"
            onClick={() => run('encrypted')}
          >
            🔒 导出为加密数据
            <span className="export-sub">打包加密为 .medbag 文件</span>
          </button>
        </div>

        <div className="export-meta" style={{ marginTop: 8 }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={includeMeta}
              onChange={(e) => setIncludeMeta(e.target.checked)}
            />
            附带每个媒体的 tag 与属性信息（导入时可选择同步）
          </label>
        </div>

        {showPassword && (
          <div className="export-password">
            <label>加密密码（留空 = 使用主密码）</label>
            <input
              type="password"
              autoFocus
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') onChoose(scope, 'encrypted', password.trim(), includeMeta);
              }}
              placeholder="留空则使用主密码"
            />
            <div className="dialog-actions" style={{ marginTop: 8 }}>
              <button className="ghost" onClick={onClose}>取消</button>
              <button onClick={() => onChoose(scope, 'encrypted', password.trim(), includeMeta)}>开始加密导出</button>
            </div>
          </div>
        )}

        {usingSelected && !showPassword && (
          <p className="setting-hint" style={{ marginTop: 8 }}>
            想导出「当前筛选条件下的全部媒体」？先取消选择（顶栏「取消」），再点导出。
          </p>
        )}

        {!showPassword && (
          <div className="dialog-actions">
            <button className="ghost" onClick={onClose}>关闭</button>
          </div>
        )}
      </div>
    </div>
  );
}
