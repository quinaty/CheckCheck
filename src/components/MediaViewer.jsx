import React, { useEffect, useRef, useState } from 'react';
import { mediaUrl, thumbUrl } from '../helpers';
import { useStore } from '../store';
import { ATTR_META, AttrSelect } from './ImportAttrsDialog';

const api = window.api;

function formatSize(bytes) {
  if (!bytes) return '-';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function formatDate(ts) {
  if (!ts) return '-';
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatDuration(sec) {
  if (!sec) return null;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

function typeLabel(media) {
  if (!media) return '-';
  if (media.type === 'group') return '有序组';
  if (media.type === 'gif') return 'GIF';
  if (media.type === 'video') return '视频';
  return '图片';
}

const MIN_SCALE = 0.2;
const MAX_SCALE = 10;

export default function MediaViewer({ item, onClose }) {
  const displayMode = useStore((s) => s.settings?.displayMode) || 'contain';
  const [showInfo, setShowInfo] = useState(true);
  const [tags, setTags] = useState([]);
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [editingAttr, setEditingAttr] = useState(null);
  const [viewItem, setViewItem] = useState(item);
  // Ordered-group state: one child is shown at a time
  const [groupItems, setGroupItems] = useState([]);
  const [subIndex, setSubIndex] = useState(0);
  const [dragIdx, setDragIdx] = useState(null);
  const attrs = useStore((s) => s.attrs);
  const updateMediaAttrs = useStore((s) => s.updateMediaAttrs);
  const createAttrValue = useStore((s) => s.createAttrValue);

  const stageRef = useRef(null);
  const videoRef = useRef(null);
  const dragRef = useRef(null);

  const isGroup = item.type === 'group';
  // Attributes/tags act on the group itself; the media shown is its child
  const shown = isGroup ? (groupItems[subIndex] || null) : item;
  const isImage = !shown || shown.type === 'image' || shown.type === 'gif';

  // Load a group's children whenever the viewed item changes
  useEffect(() => {
    setViewItem(item);
    setSubIndex(0);
    setEditingAttr(null);
    setGroupItems([]);
    if (item.type !== 'group') return undefined;
    let alive = true;
    (async () => {
      const res = await api.getGroupItems(item.id);
      if (alive && res.ok) setGroupItems(res.items);
    })();
    return () => {
      alive = false;
    };
  }, [item.id]);

  useEffect(() => {
    let alive = true;
    (async () => {
      const res = await api.getTagsForMedia(item.id);
      if (alive && res.ok) setTags(res.tags);
    })();
    return () => {
      alive = false;
    };
  }, [item.id]);

  // Reset zoom when the displayed media changes
  useEffect(() => {
    setScale(1);
    setOffset({ x: 0, y: 0 });
  }, [shown && shown.id]);

  // Wheel zoom for images (native listener: React's onWheel is passive)
  useEffect(() => {
    const el = stageRef.current;
    if (!el || !isImage) return undefined;
    const onWheel = (e) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      setScale((s) => {
        const next = s * factor;
        return Math.min(MAX_SCALE, Math.max(MIN_SCALE, Math.round(next * 100) / 100));
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [isImage, shown && shown.id]);

  const stepSub = (delta) => {
    const n = groupItems.length;
    if (n === 0) return;
    setSubIndex((i) => (i + delta + n) % n);
  };

  // Keyboard: Esc close, I toggle info, Space play/pause, arrows switch inside a group
  useEffect(() => {
    const onKey = (e) => {
      // 焦点在输入框（如信息面板里编辑属性）时，按键交给输入框，
      // 否则 i / 空格 等快捷键会吞掉用户正在输入的字符
      const t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) {
        return;
      }
      if (e.key === 'Escape') {
        onClose();
      } else if (e.key === 'i' || e.key === 'I') {
        setShowInfo((v) => !v);
      } else if (isGroup && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        e.preventDefault();
        stepSub(e.key === 'ArrowRight' ? 1 : -1);
      } else if (e.code === 'Space') {
        e.preventDefault();
        const v = videoRef.current;
        if (v) {
          if (v.paused) v.play().catch(() => {});
          else v.pause();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, isGroup, groupItems.length]);

  // When a video plays in native fullscreen, the first Esc only leaves
  // fullscreen and never reaches our keydown handler. Close the viewer as soon
  // as fullscreen ends so one Esc is enough.
  useEffect(() => {
    const onFullscreenChange = () => {
      if (!document.fullscreenElement) onClose();
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, [onClose]);

  const resetZoom = () => {
    setScale(1);
    setOffset({ x: 0, y: 0 });
  };

  const onMouseDown = (e) => {
    if (!isImage || scale <= 1) return;
    dragRef.current = { startX: e.clientX, startY: e.clientY, ox: offset.x, oy: offset.y };
    e.preventDefault();
  };

  const onMouseMove = (e) => {
    const d = dragRef.current;
    if (!d) return;
    setOffset({ x: d.ox + (e.clientX - d.startX), y: d.oy + (e.clientY - d.startY) });
  };

  const stopDrag = () => {
    dragRef.current = null;
  };

  // Move the child at `from` to position `to`, then persist the new order
  const reorderGroup = async (from, to) => {
    if (from === null || to === null || from === to) return;
    const next = [...groupItems];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    setGroupItems(next);
    setSubIndex(next.findIndex((m) => m.id === moved.id));
    await api.setGroupOrder(item.id, next.map((m) => m.id));
    // The group's cover is its first child, so refresh the grid
    useStore.getState().loadMedia();
  };

  const dimensions = shown && shown.width && shown.height
    ? `${shown.width} × ${shown.height}`
    : '-';

  const attrName = (dimension) => {
    const id = viewItem[`attr_${dimension}_id`];
    if (!id) return '-';
    const found = (attrs[dimension] || []).find((v) => String(v.id) === String(id));
    return found ? found.name : '-';
  };

  const changeAttr = async (dimension, valueId) => {
    setEditingAttr(null);
    const res = await updateMediaAttrs([viewItem.id], { [dimension]: valueId });
    if (res.ok) {
      setViewItem((current) => ({ ...current, [`attr_${dimension}_id`]: valueId }));
    }
  };

  return (
    <div
      className="viewer"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={'viewer-stage' + (displayMode === 'fill' || displayMode === 'fit' ? ` fit-${displayMode}` : '')}
        ref={stageRef}
        onMouseDown={onMouseDown}
        onMouseMove={onMouseMove}
        onMouseUp={stopDrag}
        onMouseLeave={stopDrag}
        style={{ cursor: isImage && scale > 1 ? 'grab' : 'default' }}
      >
        {!shown ? (
          <div className="empty">{isGroup ? '加载中…' : '没有媒体'}</div>
        ) : isImage ? (
          <img
            src={mediaUrl(shown.id)}
            alt={shown.original_name}
            draggable={false}
            style={{
              transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})`,
              transition: dragRef.current ? 'none' : 'transform 0.06s linear',
            }}
          />
        ) : (
          <video key={shown.id} ref={videoRef} src={mediaUrl(shown.id)} controls autoPlay />
        )}
      </div>

      {showInfo && (
        <aside className="viewer-info">
          <div className="viewer-info-head">
            <span>文件信息</span>
            <button className="ghost" onClick={() => setShowInfo(false)}>隐藏</button>
          </div>

          {isGroup && (
            <div className="group-strip-wrap">
              <div className="group-strip-title">
                子项 <span className="info-dim">{subIndex + 1} / {groupItems.length} · 拖动调整顺序</span>
              </div>
              <div className="group-strip">
                {groupItems.map((m, i) => (
                  <div
                    key={m.id}
                    className={
                      'group-thumb'
                      + (i === subIndex ? ' active' : '')
                      + (dragIdx === i ? ' dragging' : '')
                    }
                    draggable
                    onDragStart={() => setDragIdx(i)}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault();
                      reorderGroup(dragIdx, i);
                      setDragIdx(null);
                    }}
                    onDragEnd={() => setDragIdx(null)}
                    onClick={() => setSubIndex(i)}
                    title={`${i + 1}. ${m.original_name}`}
                  >
                    <img src={thumbUrl(m.id)} alt="" loading="lazy" decoding="async" draggable={false} />
                    <span className="group-thumb-idx">{i + 1}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {isGroup && (
            <div className="info-row">
              <div className="info-label">组内</div>
              <div className="info-value">
                {groupItems.length ? `${subIndex + 1} / ${groupItems.length}` : '-'}
                <span className="info-dim"> · ← → 切换</span>
              </div>
            </div>
          )}
          <div className="info-row">
            <div className="info-label">文件名</div>
            <div className="info-value">{item.original_name}</div>
          </div>
          {isGroup && shown && (
            <div className="info-row">
              <div className="info-label">当前媒体</div>
              <div className="info-value">{shown.original_name}</div>
            </div>
          )}
          <div className="info-row">
            <div className="info-label">类型</div>
            <div className="info-value">
              {isGroup
                ? `有序组 · ${groupItems.length} 项`
                : typeLabel(shown)}
              {!isGroup && shown && (
                <span className="info-dim"> · {shown.mime_type}</span>
              )}
            </div>
          </div>
          <div className="info-row">
            <div className="info-label">尺寸</div>
            <div className="info-value">{dimensions}</div>
          </div>
          {shown && (shown.type === 'video' || shown.mime_type === 'image/gif') && formatDuration(shown.duration) && (
            <div className="info-row">
              <div className="info-label">时长</div>
              <div className="info-value">{formatDuration(shown.duration)}</div>
            </div>
          )}
          <div className="info-row">
            <div className="info-label">大小</div>
            <div className="info-value">{formatSize(item.file_size)}</div>
          </div>
          <div className="info-row">
            <div className="info-label">导入日期</div>
            <div className="info-value">{formatDate(item.imported_at)}</div>
          </div>
          {!isGroup && (
            <div className="info-row">
              <div className="info-label">标识码</div>
              <div className="info-value info-mono" title="用于相似内容检测的感知哈希">
                {item.phash || '-'}
              </div>
            </div>
          )}

          {ATTR_META.map(({ key, label }) => (
            <div className="info-row" key={key}>
              <div className="info-label">{label}</div>
              {editingAttr === key ? (
                <div className="info-value info-value-edit">
                  <AttrSelect
                    label=""
                    dimension={key}
                    values={attrs[key] || []}
                    valueId={viewItem[`attr_${key}_id`]}
                    onChange={(id) => changeAttr(key, id)}
                    onCreate={createAttrValue}
                  />
                  <button
                    type="button"
                    className="info-edit"
                    title="取消修改"
                    onClick={() => setEditingAttr(null)}
                  >
                    ×
                  </button>
                </div>
              ) : (
                <div className="info-value">
                  {attrName(key)}
                  <button
                    type="button"
                    className="info-edit"
                    title={`修改${label}`}
                    onClick={() => setEditingAttr(key)}
                  >
                    ✎
                  </button>
                </div>
              )}
            </div>
          ))}
          <div className="info-row">
            <div className="info-label">Tag</div>
            <div className="info-value">
              {tags.length === 0 ? (
                <span className="info-dim">暂无</span>
              ) : (
                <div className="info-tags">
                  {tags.map((t) => (
                    <span key={t.id} className="info-tag">{t.name}</span>
                  ))}
                </div>
              )}
            </div>
          </div>
        </aside>
      )}

      <div className="viewer-toolbar">
        {isGroup && groupItems.length > 1 && (
          <>
            <button className="ghost" onClick={() => stepSub(-1)} title="上一项 (←)">← 上一项</button>
            <button className="ghost" onClick={() => stepSub(1)} title="下一项 (→)">下一项 →</button>
            <span className="viewer-hint">
              {subIndex + 1} / {groupItems.length} · 在右侧列表拖动可调整组内顺序
            </span>
          </>
        )}
        {isImage && (
          <>
            <button className="ghost" onClick={resetZoom}>
              {Math.round(scale * 100)}% (重置)
            </button>
            <span className="viewer-hint">滚轮缩放 · 放大后拖拽移动</span>
          </>
        )}
        {!showInfo && (
          <button className="ghost" onClick={() => setShowInfo(true)}>显示信息 (I)</button>
        )}
        <button className="ghost" onClick={onClose}>关闭 (Esc)</button>
      </div>
    </div>
  );
}
