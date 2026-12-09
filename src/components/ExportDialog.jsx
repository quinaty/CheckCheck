import React, { useMemo, useState } from 'react';

// 导出对话框：明确选择导出范围（选中 / 当前筛选）与导出方式（文件夹 / 压缩包 / 加密数据）。
// 勾选「附带 tag 与属性信息」后可展开 tag 列表，取消勾选某些 tag 即可从 manifest 中剔除。
// onChoose(scope, mode, password, includeMeta, excludeTagIds)
export default function ExportDialog({ selectedCount, filteredCount, allTags = [], onChoose, onClose }) {
  const usingSelected = selectedCount > 0;
  const [password, setPassword] = useState('');
  const [includeMeta, setIncludeMeta] = useState(true);
  // 只有用户点了「加密数据」才显示密码输入框；点其他导出方式不显示。
  const [showPassword, setShowPassword] = useState(false);
  // 用户排除的 tag id 集合（从 manifest 中剔除）
  const [excludedTagIds, setExcludedTagIds] = useState(() => new Set());

  const scopeText = usingSelected
    ? `将导出选中的 ${selectedCount} 个项目；若改为「按筛选」则导出符合当前 tag/属性条件的全部 ${filteredCount} 个。`
    : `当前没有选中媒体，将导出符合当前 tag/属性筛选条件的全部 ${filteredCount} 个媒体。`;

  const scope = usingSelected ? 'selected' : 'filter';

  // 把 tags 拍平成「父路径/名称」用于展示，并按层级排序：根 tag 在前，子 tag 紧跟父 tag 之后。
  const tagFlattened = useMemo(() => {
    const byId = new Map();
    for (const t of allTags) byId.set(t.id, t);
    const pathOf = (id) => {
      const parts = [];
      let cur = id;
      const seen = new Set();
      while (cur != null && !seen.has(cur)) {
        seen.add(cur);
        const t = byId.get(cur);
        if (!t) break;
        parts.unshift(t.name);
        cur = t.parent_id;
      }
      return parts.join(' / ');
    };

    // 深度优先遍历：根（parent_id 为空）先列出，然后递归其子节点
    const byParent = new Map();
    for (const t of allTags) {
      const key = t.parent_id == null ? null : t.parent_id;
      if (!byParent.has(key)) byParent.set(key, []);
      byParent.get(key).push(t);
    }
    // 同一父节点下按名称排序，保证顺序稳定
    for (const list of byParent.values()) {
      list.sort((a, b) => String(a.name).localeCompare(String(b.name), 'zh'));
    }
    const ordered = [];
    const walk = (pid) => {
      const children = byParent.get(pid) || [];
      for (const child of children) {
        ordered.push(child);
        walk(child.id);
      }
    };
    walk(null);
    // 兜底：若 allTags 中存在 parent_id 指向的父不在列表内的孤儿 tag，追加到末尾
    const orderedIds = new Set(ordered.map((t) => t.id));
    for (const t of allTags) {
      if (!orderedIds.has(t.id)) ordered.push(t);
    }
    return ordered.map((t) => ({ id: t.id, label: pathOf(t.id) }));
  }, [allTags]);

  // 找出某个 tag 的所有后代 id（递归），用于父子联动剔除/恢复
  const collectDescendantIds = (rootId) => {
    const result = new Set();
    const walk = (pid) => {
      for (const t of allTags) {
        if (t.parent_id === pid && !result.has(t.id)) {
          result.add(t.id);
          walk(t.id);
        }
      }
    };
    walk(rootId);
    return result;
  };

  const toggleTag = (id) => {
    const descendants = collectDescendantIds(id);
    setExcludedTagIds((prev) => {
      const next = new Set(prev);
      const nowExcluded = !next.has(id); // 这次操作后该 tag 是否被剔除
      if (nowExcluded) {
        next.add(id);
        for (const d of descendants) next.add(d);
      } else {
        next.delete(id);
        for (const d of descendants) next.delete(d);
      }
      return next;
    });
  };

  const commit = (mode) => {
    onChoose(
      scope,
      mode,
      password.trim(),
      includeMeta,
      includeMeta && excludedTagIds.size > 0 ? Array.from(excludedTagIds) : null,
    );
  };

  const run = (mode) => {
    if (mode === 'encrypted') {
      // 展开密码框；若已有密码则直接导出。
      if (!showPassword) {
        setShowPassword(true);
        return;
      }
    }
    commit(mode);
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

        {includeMeta && tagFlattened.length > 0 && (
          <div className="export-tag-exclude" style={{ marginTop: 8 }}>
            <div className="setting-hint">
              以下 tag 默认会被导出；点击可将其从包内元数据中剔除（媒体本体仍导出）：
            </div>
            <div className="export-tag-list">
              {tagFlattened.map((t) => {
                const excluded = excludedTagIds.has(t.id);
                return (
                  <label
                    key={t.id}
                    className={'export-tag-chip' + (excluded ? ' excluded' : '')}
                    style={{
                      display: 'inline-flex', alignItems: 'center', gap: 4,
                      padding: '2px 8px', margin: '2px', borderRadius: 10,
                      border: '1px solid #444', cursor: 'pointer',
                      background: excluded ? '#3a2a2a' : 'transparent',
                      color: excluded ? '#c66' : 'inherit',
                    }}
                    title={excluded ? '点击恢复导出此 tag' : '点击从此导出包中剔除此 tag'}
                  >
                    <input
                      type="checkbox"
                      checked={!excluded}
                      onChange={() => toggleTag(t.id)}
                      style={{ display: 'none' }}
                    />
                    {excluded ? '⊘ ' : ''}{t.label}
                  </label>
                );
              })}
            </div>
          </div>
        )}

        {showPassword && (
          <div className="export-password">
            <label>加密密码（留空 = 使用主密码）</label>
            <input
              type="password"
              autoFocus
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commit('encrypted');
              }}
              placeholder="留空则使用主密码"
            />
            <div className="dialog-actions" style={{ marginTop: 8 }}>
              <button className="ghost" onClick={onClose}>取消</button>
              <button onClick={() => commit('encrypted')}>开始加密导出</button>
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
