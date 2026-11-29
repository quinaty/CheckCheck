import React, { useRef, useState } from 'react';
import { localFileUrl, localFileThumbUrl, isImagePath } from '../helpers';

export const ATTR_META = [
  { key: 'subject', label: '题材' },
  { key: 'style', label: '风格' },
];

/**
 * Single-value attribute picker: choose an existing value or type a new one.
 */
export function AttrSelect({ label, dimension, values, valueId, onChange, onCreate }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const inputRef = useRef(null);

  const current = values.find((v) => String(v.id) === String(valueId));
  const q = query.trim().toLowerCase();
  const list = values.filter((v) => !q || v.name.toLowerCase().includes(q));

  const pick = (v) => {
    onChange(v.id);
    setQuery('');
    setOpen(false);
  };

  const create = async () => {
    const name = query.trim();
    if (!name) return;
    const res = await onCreate(dimension, name);
    if (res && res.ok) {
      onChange(res.id);
      setQuery('');
      setOpen(false);
    }
  };

  return (
    <div className="attr-field">
      <label className="attr-label">{label}</label>
      <div className="attr-control">
        <input
          ref={inputRef}
          className="attr-input"
          value={open ? query : (current ? current.name : '')}
          placeholder={open ? '搜索或输入新值，回车新建' : '请选择'}
          onFocus={() => {
            setOpen(true);
            setQuery('');
          }}
          // The input keeps focus after a value is picked, so a second click
          // never fires focus. Expand on click as well.
          onClick={() => setOpen(true)}
          onBlur={() => {
            // delay so clicks on the menu register first; skip if focus returned
            setTimeout(() => {
              if (document.activeElement === inputRef.current) return;
              setOpen(false);
              setQuery('');
            }, 160);
          }}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setOpen(false);
              setQuery('');
            } else if (e.key === 'Enter') {
              e.preventDefault();
              if (q) {
                const exact = values.find((v) => v.name.toLowerCase() === q);
                if (exact) pick(exact);
                else create();
              } else if (list.length > 0) {
                pick(list[0]);
              }
            }
          }}
        />

        {open && (list.length > 0 || q) && (
          <div className="attr-menu">
            {list.slice(0, 8).map((v) => (
              <div
                key={v.id}
                className="attr-menu-item"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(v)}
              >
                {v.name}
              </div>
            ))}
            {q && !values.some((v) => v.name.toLowerCase() === q) && (
              <div
                className="attr-menu-item attr-menu-create"
                onMouseDown={(e) => e.preventDefault()}
                onClick={create}
              >
                + 新建「{query.trim()}」
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export default function ImportAttrsDialog({
  files = [],
  values,
  defaults,
  onCreate,
  onConfirm,
  onCancel,
}) {
  const [selected, setSelected] = useState(() => {
    let previous = {};
    try {
      previous = JSON.parse(localStorage.getItem('last-import-attrs') || '{}');
    } catch {}

    const initial = {};
    for (const { key } of ATTR_META) {
      const existing = (values[key] || []).find(
        (v) => String(v.id) === String(previous[key])
      );
      initial[key] = existing
        ? existing.id
        : (defaults && defaults[key] ? defaults[key] : null);
    }
    return initial;
  });
  const [previewIdx, setPreviewIdx] = useState(0);
  const [makeGroup, setMakeGroup] = useState(false);
  // 提交后立即卸载预览：<img>/<video> 会短暂占用本地文件，导致源文件删不掉
  const [closing, setClosing] = useState(false);

  const allChosen = ATTR_META.every(({ key }) => selected[key]);

  const previewPath = files[previewIdx] || files[0];
  const baseName = (p) => {
    if (!p) return '';
    const parts = p.split(/[\\/]/);
    return parts[parts.length - 1];
  };

  return (
    <div className="dialog-overlay">
      <div className="dialog import-attrs-dialog import-attrs-wide">
        <h2>导入属性</h2>
        <p className="setting-hint">
          即将导入 {files.length} 个文件，请为它们选择以下属性（每项必填，可选择已有值或新建）。
        </p>

        <div className="import-attrs-body">
          {/* Preview of the media about to be imported */}
          <div className="import-preview">
            {previewPath && !closing && (
              <div className="import-preview-main">
                {isImagePath(previewPath) ? (
                  <img src={localFileUrl(previewPath)} alt={baseName(previewPath)} />
                ) : (
                  <video src={localFileUrl(previewPath)} controls muted />
                )}
                <div className="import-preview-name" title={previewPath}>
                  {baseName(previewPath)}
                </div>
              </div>
            )}
            {files.length > 1 && (
              <div className="import-preview-thumbs">
                {files.map((p, i) => (
                  <div
                    key={i}
                    className={'import-thumb' + (i === previewIdx ? ' active' : '')}
                    onClick={() => setPreviewIdx(i)}
                    title={baseName(p)}
                  >
                    <img src={localFileThumbUrl(p)} alt={baseName(p)} loading="lazy" decoding="async" />
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Attribute form */}
          <div className="import-attrs-form">
            {ATTR_META.map(({ key, label }) => (
              <AttrSelect
                key={key}
                label={label}
                dimension={key}
                values={values[key] || []}
                valueId={selected[key]}
                onChange={(id) => setSelected((s) => ({ ...s, [key]: id }))}
                onCreate={onCreate}
              />
            ))}

            {files.length >= 2 && (
              <label className="import-group-option">
                <input
                  type="checkbox"
                  checked={makeGroup}
                  onChange={(e) => setMakeGroup(e.target.checked)}
                />
                <span>导入后将本次文件按顺序建为一个有序组</span>
              </label>
            )}
          </div>
        </div>

        <div className="dialog-actions">
          <button className="ghost" onClick={onCancel}>取消</button>
          <button
            disabled={!allChosen}
            onClick={() => {
              try {
                localStorage.setItem('last-import-attrs', JSON.stringify(selected));
              } catch {}
              setClosing(true);
              // 等预览元素真正卸载、释放文件句柄后再开始导入
              setTimeout(() => onConfirm(selected, makeGroup), 80);
            }}
          >
            开始导入
          </button>
        </div>
      </div>
    </div>
  );
}
