import React, { useState, useRef, useEffect } from 'react';
import { useStore } from '../store';
import { confirmAction } from '../helpers';
import { ATTR_META } from './ImportAttrsDialog';

export default function AttrManageDialog({ onClose }) {
  const { attrs, attrDefaults, createAttrValue, renameAttrValue, deleteAttrValue, excludeAttrFilter, setExcludeAttrFilter } = useStore();
  const [dim, setDim] = useState('type');
  const [newName, setNewName] = useState('');
  const [editingId, setEditingId] = useState(null);
  const [editValue, setEditValue] = useState('');
  const editRef = useRef(null);

  const values = attrs[dim] || [];
  const defId = attrDefaults[dim];
  const dimLabel = (ATTR_META.find((m) => m.key === dim) || {}).label || dim;

  useEffect(() => {
    if (editingId !== null && editRef.current) {
      editRef.current.focus();
      editRef.current.select();
    }
  }, [editingId]);

  const submitNew = async () => {
    const name = newName.trim();
    if (!name) return;
    await createAttrValue(dim, name);
    setNewName('');
  };

  const commitEdit = async () => {
    const name = editValue.trim();
    if (name && editingId !== null) await renameAttrValue(editingId, name);
    setEditingId(null);
  };

  const confirmDelete = async (v) => {
    if (!(await confirmAction(`删除属性值「${v.name}」？\n使用该值的媒体会自动归入默认值「未分类」。`))) return;
    await deleteAttrValue(v.id);
  };

  return (
    <div
      className="dialog-overlay"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="dialog attr-manage-dialog">
        <h2>属性管理</h2>

        <div className="attr-tabs">
          {ATTR_META.map(({ key, label }) => (
            <button
              key={key}
              className={'attr-tab' + (dim === key ? ' active' : '')}
              onClick={() => { setDim(key); setEditingId(null); }}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="attr-value-list">
          {values.map((v) => (
            <div key={v.id} className="attr-value-row">
              {editingId === v.id ? (
                <input
                  ref={editRef}
                  className="attr-value-edit"
                  value={editValue}
                  onChange={(e) => setEditValue(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') commitEdit();
                    else if (e.key === 'Escape') setEditingId(null);
                  }}
                  onBlur={commitEdit}
                />
              ) : (
                <span className="attr-value-name">
                  {v.name}
                  {v.id === defId && <span className="attr-default-tag">默认</span>}
                </span>
              )}

              {editingId !== v.id && (
                <>
                  <span className="attr-value-count">{v.count}</span>
                  <span className="attr-value-actions">
                    <button
                      className={excludeAttrFilter[dim] === v.id ? 'eye active' : 'eye'}
                      title={excludeAttrFilter[dim] === v.id
                        ? '取消排除：恢复显示该属性值的媒体'
                        : '不显示该属性值的媒体'}
                      onClick={() => setExcludeAttrFilter(dim, excludeAttrFilter[dim] === v.id ? null : v.id)}
                    >👁</button>
                    <button
                      title="重命名"
                      onClick={() => { setEditingId(v.id); setEditValue(v.name); }}
                    >✎</button>
                    <button
                      title={v.id === defId ? '默认值不可删除' : '删除（媒体归入默认值）'}
                      disabled={v.id === defId}
                      onClick={() => confirmDelete(v)}
                    >×</button>
                  </span>
                </>
              )}
            </div>
          ))}
          {values.length === 0 && <div className="tag-empty">暂无属性值</div>}
        </div>

        <div className="attr-value-add">
          <input
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') submitNew(); }}
            placeholder={`新建${dimLabel}值后回车`}
          />
        </div>

        <div className="dialog-actions">
          <button className="ghost" onClick={onClose}>关闭</button>
        </div>
      </div>
    </div>
  );
}
