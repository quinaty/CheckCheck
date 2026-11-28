import React, { useState } from 'react';
import { mediaUrl, thumbUrl } from '../helpers';

export default function MediaCard({ item, selected, onToggle, onSelectRange, onOpen }) {
  // Videos get an ffmpeg-extracted first frame; if that fails, fall back to a
  // real <video> element which still shows a frame with preload="metadata".
  const [videoFallback, setVideoFallback] = useState(false);
  const coverId = item.type === 'group' && item.cover_id ? item.cover_id : item.id;
  const coverIsVideo = item.type === 'video' || (item.type === 'group' && item.cover_type === 'video');

  const handleClick = (e) => {
    if (e.shiftKey) {
      onSelectRange(item.id);
    } else if (e.ctrlKey || e.metaKey) {
      onToggle(item.id);
    } else {
      // single click selects only this
      onToggle(item.id, true);
    }
  };

  return (
    <div
      className={'media-card' + (selected ? ' selected' : '')}
      onClick={handleClick}
      onDoubleClick={() => onOpen && onOpen(item)}
      title={item.original_name}
    >
      {coverIsVideo && videoFallback ? (
        <video src={mediaUrl(coverId)} muted preload="metadata" />
      ) : (
        <img
          src={thumbUrl(coverId)}
          alt={item.original_name}
          loading="lazy"
          decoding="async"
          onError={coverIsVideo ? () => setVideoFallback(true) : undefined}
        />
      )}
      <div className="badge">
        {item.type === 'video'
          ? '视频'
          : item.type === 'gif'
            ? 'GIF'
            : item.type === 'group'
              ? `组 · ${item.item_count || 0}`
              : '图片'}
      </div>
      <div className="check">✓</div>
    </div>
  );
}
