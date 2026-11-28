import React, { useEffect, useMemo, useState } from 'react';
import { useStore } from '../store';
import TagInput from './TagInput';

export default function TagPanel() {
  const {
    selectedIds,
    media,
    tags,
    tagsByMedia,
    loadTagsForMedia,
    addTagsToSelected,
    removeTagFromSelected,
  } = useStore();

  const [collapsed, setCollapsed] = useState(false);
  const selectionKey = selectedIds.join(',');

  // Always reload tags when the selection changes. A cached entry can be stale,
  // e.g. media that was inside a group and just got split (its tags changed
  // without the id changing).
  useEffect(() => {
    selectedIds.forEach((id) => loadTagsForMedia(id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectionKey]);

  const selectedCount = selectedIds.length;

  // Union of tags among selected items, with count of how many have it
  const tagCounts = useMemo(() => {
    const map = new Map();
    selectedIds.forEach((id) => {
      const t = tagsByMedia[id] || [];
      t.forEach((tag) => {
        map.set(tag.id, (map.get(tag.id) || 0) + 1);
      });
    });
    // Build full tag objects
    const result = [];
    map.forEach((count, id) => {
      const full = tags.find((t) => t.id === id);
      if (full) result.push({ ...full, count });
    });
    return result.sort((a, b) => a.name.localeCompare(b.name));
  }, [selectedIds, tagsByMedia, tags]);

  if (selectedCount === 0) return null;

  return (
    <div className={'tag-panel' + (collapsed ? ' collapsed' : '')}>
      <div className="panel-heading">
        <h3>Tag 管理（已选 {selectedCount} 项）</h3>
        <button
          type="button"
          className="panel-toggle"
          title={collapsed ? '展开 Tag 编辑面板' : '收起 Tag 编辑面板'}
          aria-label={collapsed ? '展开 Tag 编辑面板' : '收起 Tag 编辑面板'}
          aria-expanded={!collapsed}
          onClick={() => setCollapsed((value) => !value)}
        >
          {collapsed ? '◀' : '▶'}
        </button>
      </div>
      <div className="body">
        <div className="selected-count">
          {selectedCount === 1
            ? `当前：${media.find((m) => m.id === selectedIds[0])?.original_name || ''}`
            : `已选择 ${selectedCount} 个项目`}
        </div>

        <TagInput allTags={tags} onAdd={(ref) => addTagsToSelected([ref])} />

        <div style={{ fontSize: 12, color: 'var(--text-dim)', marginBottom: 8 }}>
          已有 tag
        </div>
        <div className="applied-tags">
          {tagCounts.length === 0 && (
            <span style={{ color: 'var(--text-dim)', fontSize: 12 }}>暂无 tag</span>
          )}
          {tagCounts.map((t) => (
            <div key={t.id} className="applied-tag" title={t.count < selectedCount ? `${t.count}/${selectedCount} 个项目拥有` : ''}>
              {t.name}
              {selectedCount > 1 && <span style={{ opacity: 0.6 }}> ({t.count}/{selectedCount})</span>}
              <span className="remove" onClick={() => removeTagFromSelected(t.id)}>×</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
