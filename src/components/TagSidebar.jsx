import React, { useState, useRef, useEffect } from 'react';
import { useStore } from '../store';
import { confirmAction, refocus } from '../helpers';

export default function TagSidebar() {
  const {
    tags, activeTagIds, toggleTagFilter, setTagFilter, clearTagFilter, media, selectedIds,
    createTag, renameTag, deleteTag, addTagsToSelected,
    excludeTagIds, setExcludeTagFilter,
  } = useStore();

  const [newTag, setNewTag] = useState('');
  const [newParent, setNewParent] = useState(''); // '' = top-level
  const [collapsed, setCollapsed] = useState(false);
  const [collapsedTagIds, setCollapsedTagIds] = useState(new Set());
  const [parentPickerOpen, setParentPickerOpen] = useState(false);
  const [pickerCollapsedTagIds, setPickerCollapsedTagIds] = useState(new Set());
  const [editingId, setEditingId] = useState(null);
  const [editValue, setEditValue] = useState('');
  const editInputRef = useRef(null);
  const parentPickerRef = useRef(null);

  // Build a depth-annotated tree, omitting descendants of collapsed parents
  const byParent = {};
  tags.forEach((t) => {
    const key = t.parent_id || 0;
    (byParent[key] = byParent[key] || []).push(t);
  });
  const buildFlat = (collapsedIds) => {
    const result = [];
    const walk = (list, depth) => {
      list.forEach((t) => {
        const children = byParent[t.id] || [];
        result.push({ ...t, depth, hasChildren: children.length > 0 });
        if (!collapsedIds.has(t.id)) walk(children, depth + 1);
      });
    };
    walk(byParent[0] || [], 0);
    return result;
  };
  const flat = buildFlat(collapsedTagIds);
  const pickerFlat = buildFlat(pickerCollapsedTagIds);
  const selectedParent = tags.find((t) => t.id === Number(newParent));

  useEffect(() => {
    if (editingId !== null && editInputRef.current) {
      editInputRef.current.focus();
      editInputRef.current.select();
    }
  }, [editingId]);

  useEffect(() => {
    const closePicker = (event) => {
      if (parentPickerRef.current && !parentPickerRef.current.contains(event.target)) {
        setParentPickerOpen(false);
      }
    };
    document.addEventListener('mousedown', closePicker);
    return () => document.removeEventListener('mousedown', closePicker);
  }, []);

  const toggleId = (setter, id) => {
    setter((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectParent = (id) => {
    setNewParent(id ? String(id) : '');
    setParentPickerOpen(false);
  };

  const submitNew = async () => {
    const name = newTag.trim();
    if (!name) return;
    await createTag(name, newParent ? Number(newParent) : null);
    setNewTag('');
  };

  const startEdit = (tag) => {
    setEditingId(tag.id);
    setEditValue(tag.name);
  };

  const commitEdit = async () => {
    if (editingId === null) return;
    const name = editValue.trim();
    if (name) await renameTag(editingId, name);
    setEditingId(null);
    setEditValue('');
    refocus(0);
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditValue('');
  };

  const confirmDelete = async (tag) => {
    const hasChildren = tags.some((t) => t.parent_id === tag.id);
    const hint = hasChildren
      ? '\n其子 tag 会自动上移一层，不会被删除。'
      : '';
    if (!(await confirmAction(`删除 tag「${tag.name}」？\n该 tag 会从所有媒体上移除，媒体本身不受影响。${hint}`))) return;
    await deleteTag(tag.id);
    refocus(0);
  };

  return (
    <div className={'sidebar' + (collapsed ? ' collapsed' : '')}>
      <div className="panel-heading">
        <h3>Tag 管理</h3>
        <button
          type="button"
          className="panel-toggle"
          title={collapsed ? '展开 Tag 列表' : '收起 Tag 列表'}
          aria-label={collapsed ? '展开 Tag 列表' : '收起 Tag 列表'}
          aria-expanded={!collapsed}
          onClick={() => setCollapsed((value) => !value)}
        >
          {collapsed ? '▶' : '◀'}
        </button>
      </div>
      <div className="tag-list">
        <div
          className={'tag-item' + (activeTagIds.length === 0 && excludeTagIds.length === 0 ? ' active' : '')}
          onClick={clearTagFilter}
        >
          全部
          <span className="count">{media.length}</span>
        </div>

        {flat.map((t) => {
          const inActive = activeTagIds.includes(t.id);
          const inExclude = excludeTagIds.includes(t.id);
          const cls = inActive
            ? ' active'
            : inExclude ? ' excluded' : '';
          return (
          <div
            key={t.id}
            className={'tag-item' + cls}
            style={{ paddingLeft: 10 + t.depth * 16 }}
            title={selectedIds.length > 0
              ? `为选中的 ${selectedIds.length} 项添加 tag「${t.name}」`
              : `只显示带 tag「${t.name}」的媒体（Alt 多选；点右侧眼睛=不显示）`}
            onClick={(e) => {
              if (editingId === t.id) return;
              if (selectedIds.length > 0) {
                addTagsToSelected([t.id]);
                return;
              }
              // Alt 快捷多选过滤（点击 tag 项本身）
              if (e.altKey || e.ctrlKey || e.metaKey) {
                toggleTagFilter(t.id, false);
              } else {
                setTagFilter(t.id, false);
              }
            }}
          >
            {t.hasChildren ? (
              <button
                type="button"
                className="tag-tree-toggle"
                title={collapsedTagIds.has(t.id) ? '展开子 tag' : '收起子 tag'}
                aria-label={collapsedTagIds.has(t.id) ? '展开子 tag' : '收起子 tag'}
                aria-expanded={!collapsedTagIds.has(t.id)}
                onClick={(e) => {
                  e.stopPropagation();
                  toggleId(setCollapsedTagIds, t.id);
                }}
              >
                {collapsedTagIds.has(t.id) ? '▸' : '▾'}
              </button>
            ) : (
              <span className="tag-tree-spacer" />
            )}
            {editingId === t.id ? (
              <input
                ref={editInputRef}
                className="tag-edit-input"
                value={editValue}
                onChange={(e) => setEditValue(e.target.value)}
                onClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') commitEdit();
                  else if (e.key === 'Escape') cancelEdit();
                }}
                onBlur={commitEdit}
              />
            ) : (
              <span className="tag-name" title={t.name}>
                {t.depth > 0 && <span className="tag-branch">└ </span>}
                {t.name}
              </span>
            )}

            {editingId !== t.id && (
              <>
                <span className="count">{t.count}</span>
                <span className="tag-actions">
                  <button
                    className={inExclude ? 'eye active' : 'eye'}
                    title={inExclude ? '取消排除：恢复显示带该 tag 的媒体' : '不显示带该 tag 的媒体（Alt 多选）'}
                    onClick={(e) => { e.stopPropagation(); setExcludeTagFilter(t.id, e.altKey); }}
                  >👁</button>
                  <button
                    title="重命名"
                    onClick={(e) => { e.stopPropagation(); startEdit(t); }}
                  >✎</button>
                  <button
                    title="删除 tag"
                    onClick={(e) => { e.stopPropagation(); confirmDelete(t); }}
                  >×</button>
                </span>
              </>
            )}
          </div>
          );
        })}

        {tags.length === 0 && (
          <div className="tag-empty">暂无 tag</div>
        )}
      </div>

      <div className="tag-add">
        <div className="tag-parent-picker" ref={parentPickerRef}>
          <button
            type="button"
            className="tag-parent-trigger"
            title="选择父 tag（不选则为顶层）"
            aria-expanded={parentPickerOpen}
            onClick={() => setParentPickerOpen((open) => !open)}
          >
            <span>{selectedParent ? selectedParent.name : '顶层 tag'}</span>
            <span>{parentPickerOpen ? '▴' : '▾'}</span>
          </button>
          {parentPickerOpen && (
            <div className="tag-parent-menu" role="listbox" aria-label="选择父 tag">
              <div
                className={'tag-parent-option' + (newParent === '' ? ' active' : '')}
                role="option"
                aria-selected={newParent === ''}
                onClick={() => selectParent(null)}
              >
                顶层 tag
              </div>
              {pickerFlat.map((t) => (
                <div
                  key={t.id}
                  className={'tag-parent-option' + (Number(newParent) === t.id ? ' active' : '')}
                  style={{ paddingLeft: 8 + t.depth * 16 }}
                  role="option"
                  aria-selected={Number(newParent) === t.id}
                  onClick={() => selectParent(t.id)}
                >
                  {t.hasChildren ? (
                    <button
                      type="button"
                      className="tag-tree-toggle"
                      title={pickerCollapsedTagIds.has(t.id) ? '展开子 tag' : '收起子 tag'}
                      aria-label={pickerCollapsedTagIds.has(t.id) ? '展开子 tag' : '收起子 tag'}
                      aria-expanded={!pickerCollapsedTagIds.has(t.id)}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleId(setPickerCollapsedTagIds, t.id);
                      }}
                    >
                      {pickerCollapsedTagIds.has(t.id) ? '▸' : '▾'}
                    </button>
                  ) : (
                    <span className="tag-tree-spacer" />
                  )}
                  <span className="tag-parent-option-name">
                    {t.depth > 0 && <span className="tag-branch">└ </span>}
                    {t.name}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
        <input
          value={newTag}
          onChange={(e) => setNewTag(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') submitNew(); }}
          placeholder={newParent ? '新建子 tag 后回车' : '新建 tag 后回车'}
        />
      </div>
    </div>
  );
}
