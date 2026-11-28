import React, { useState } from 'react';
import { thumbUrl, localFileThumbUrl } from '../helpers';

export default function DuplicateDialog({ pending, onResolve, onCancel }) {
  const [index, setIndex] = useState(0);
  const [decisions, setDecisions] = useState([]);

  if (!pending || pending.length === 0) return null;
  const cur = pending[index];
  const isLast = index === pending.length - 1;

  const decide = (action, replaceId = null) => {
    const decision = {
      filePath: cur.filePath,
      originalName: cur.originalName,
      mime: cur.mime,
      type: cur.type,
      phash: cur.phash,
      attrs: cur.attrs,
      action,
      replaceId,
    };
    const next = [...decisions, decision];
    if (isLast) {
      onResolve(next);
    } else {
      setDecisions(next);
      setIndex((i) => i + 1);
    }
  };

  return (
    <div className="dialog-overlay">
      <div className="dialog dup-dialog">
        <h2>发现相似内容（{index + 1}/{pending.length}）</h2>

        <div className="dup-compare">
          <div className="dup-col">
            <div className="dup-col-title">待导入</div>
            <div className="dup-item dup-new">
              <img src={localFileThumbUrl(cur.filePath)} alt="" decoding="async" />
              <div className="dup-info">
                <div className="name">{cur.originalName}</div>
                <div className="dist">新文件，尚未加入库</div>
              </div>
            </div>
          </div>

          <div className="dup-col">
            <div className="dup-col-title">库内已存在（Hamming 距离越小越相似）</div>
            {cur.similar.map((s) => (
              <div key={s.id} className="dup-item">
                <img src={thumbUrl(s.id)} alt="" loading="lazy" decoding="async" />
                <div className="dup-info">
                  <div className="name">{s.original_name}</div>
                  <div className="dist">距离: {s.distance} （≤5 视为相似）</div>
                </div>
                <button onClick={() => decide('replace', s.id)}>替换此项</button>
              </div>
            ))}
          </div>
        </div>

        <div className="dup-actions">
          <button className="ghost" onClick={() => decide('skip')}>跳过（删除新文件）</button>
          <button onClick={() => decide('add')}>仍然添加</button>
          <button className="ghost" onClick={onCancel}>取消全部</button>
        </div>
      </div>
    </div>
  );
}
