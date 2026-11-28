import React, { useState } from 'react';

const TYPES = [
  { key: 'image', label: '图片' },
  { key: 'gif', label: 'GIF' },
  { key: 'video', label: '视频' },
  { key: 'group', label: '有序组' },
];

const ALL_TYPES = TYPES.map((t) => t.key);

const TRANSITIONS = [
  { key: 'cut', label: '硬切' },
  { key: 'fade', label: '淡入淡出' },
];

const LOOP_MODES = [
  { key: 'count', label: '次数循环' },
  { key: 'dynamic', label: '动态循环' },
  { key: 'condition', label: '条件循环' },
];

export default function SlideshowSettings({ initial, onStart, onClose }) {
  const [types, setTypes] = useState(initial?.slideshowTypes || ALL_TYPES);
  const [interval, setIntervalValue] = useState(initial?.slideshowInterval || 5);
  const [transition, setTransition] = useState(initial?.slideshowTransition || 'cut');
  const [loopMode, setLoopMode] = useState(initial?.slideshowLoopMode || 'count');
  const [loopCount, setLoopCount] = useState(initial?.slideshowLoopCount ?? 1);
  const [loopDuration, setLoopDuration] = useState(initial?.slideshowLoopDuration || 30);
  const [order, setOrder] = useState(initial?.slideshowOrder || 'sequential');

  const submit = () => {
    if (types.length === 0) return;
    const n = Math.min(60, Math.max(1, Number(interval) || 5));
    const times = Math.min(99, Math.max(1, Number(loopCount) || 1));
    const seconds = Math.min(3600, Math.max(1, Number(loopDuration) || 30));
    onStart({
      types,
      interval: n,
      transition,
      order,
      loopMode,
      loopCount: times,
      loopDuration: seconds,
    });
  };

  const toggleType = (key) => {
    setTypes((prev) => (
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    ));
  };

  return (
    <div
      className="dialog-overlay"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="dialog slide-settings">
        <h2>幻灯片设置</h2>

        <div className="setting-row">
          <div className="setting-label">播放内容（可多选）</div>
          <div className="segmented">
            {TYPES.map((t) => (
              <button
                key={t.key}
                className={types.includes(t.key) ? 'active' : ''}
                onClick={() => toggleType(t.key)}
              >
                {t.label}
              </button>
            ))}
          </div>
          {types.length === 0 && (
            <p className="setting-hint">请至少选择一种内容</p>
          )}
        </div>

        <div className="setting-row">
          <div className="setting-label">切换方式</div>
          <div className="segmented">
            {TRANSITIONS.map((t) => (
              <button
                key={t.key}
                className={transition === t.key ? 'active' : ''}
                onClick={() => setTransition(t.key)}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        <div className="setting-row">
          <div className="setting-label">视频/GIF 循环</div>
          <div className="segmented">
            {LOOP_MODES.map((m) => (
              <button
                key={m.key}
                className={loopMode === m.key ? 'active' : ''}
                onClick={() => setLoopMode(m.key)}
              >
                {m.label}
              </button>
            ))}
          </div>

          {loopMode === 'count' && (
            <div className="interval-control" style={{ marginTop: 10 }}>
              <span className="info-dim">循环播放</span>
              <input
                type="number"
                min="1"
                max="99"
                value={loopCount}
                onChange={(e) => setLoopCount(e.target.value)}
              />
              <span className="info-dim">次后切换</span>
            </div>
          )}

          {loopMode === 'dynamic' && (
            <p className="setting-hint">
              视频/GIF 每次播放结束后自动重新开始，持续循环，直到点击屏幕退出。
            </p>
          )}

          {loopMode === 'condition' && (
            <>
              <div className="interval-control" style={{ marginTop: 10 }}>
                <span className="info-dim">循环播放至累计</span>
                <input
                  type="number"
                  min="1"
                  max="3600"
                  value={loopDuration}
                  onChange={(e) => setLoopDuration(e.target.value)}
                />
                <span className="info-dim">秒且本次播放完毕后切换</span>
              </div>
              <p className="setting-hint">
                若单个视频/GIF 的时长超过设定值，则完整播放一次后切换。
              </p>
            </>
          )}
        </div>

        <div className="setting-row">
          <div className="setting-label">播放顺序</div>
          <div className="segmented">
            <button
              className={order === 'sequential' ? 'active' : ''}
              onClick={() => setOrder('sequential')}
            >
              顺序播放
            </button>
            <button
              className={order === 'random' ? 'active' : ''}
              onClick={() => setOrder('random')}
            >
              随机播放
            </button>
          </div>
        </div>

        <div className="setting-row">
          <div className="setting-label">播放间隔</div>
          <div className="interval-control">
            <input
              type="range"
              min="1"
              max="30"
              value={interval}
              onChange={(e) => setIntervalValue(e.target.value)}
            />
            <input
              type="number"
              min="1"
              max="60"
              value={interval}
              onChange={(e) => setIntervalValue(e.target.value)}
            />
            <span className="info-dim">秒</span>
          </div>
        </div>

        <p className="setting-hint">视频/GIF 播放结束后按上方循环设置处理，间隔仅对图片生效；随机播放时只在组之间打乱，组内顺序不变。</p>

        <div className="dialog-actions">
          <button className="ghost" onClick={onClose}>取消</button>
          <button onClick={submit} disabled={types.length === 0}>开始播放</button>
        </div>
      </div>
    </div>
  );
}
