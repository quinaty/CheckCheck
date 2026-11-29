import React, { useState, useEffect, useRef, useCallback } from 'react';
import { mediaUrl } from '../helpers';

// Fisher-Yates shuffle on a copy, so random mode never mutates the source list
function shuffle(list) {
  const arr = [...list];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export default function Slideshow({
  units,
  startIndex,
  intervalSec,
  transition,
  loopMode,
  loopCount,
  loopDuration,
  random,
  displayMode,
  onClose,
}) {
  // Each unit is either a single media or an ordered group. Random mode
  // shuffles units only, so the order inside a group is always preserved.
  const [sequence] = useState(() => {
    const ordered = random ? shuffle(units || []) : (units || []);
    const out = [];
    for (const unit of ordered) {
      for (const media of unit.items) out.push(media);
    }
    return out;
  });

  const total = sequence.length;

  const [index, setIndex] = useState(startIndex ?? 0);
  const [playing, setPlaying] = useState(true);
  const [prevIndex, setPrevIndex] = useState(null);
  const [showControls, setShowControls] = useState(false);
  const [videoProgress, setVideoProgress] = useState(0);
  const [finished, setFinished] = useState(false);

  const timerRef = useRef(null);
  const lastIndexRef = useRef(startIndex ?? 0);
  // The on-screen <video>, kept so a loop restarts in place (seek to 0) instead
  // of remounting the element, which would show a black frame for a moment.
  const videoRef = useRef(null);
  // Always-current index for key/timer handlers, so rapid or held arrow keys
  // never act on a stale value from an old render.
  const indexRef = useRef(startIndex ?? 0);
  // Per-item replay bookkeeping (refs so they do not trigger re-renders)
  const playsRef = useRef(0);
  const playedSecRef = useRef(0);
  const videoDurationRef = useRef(0);

  const cur = sequence[index];
  const fade = transition === 'fade';

  const mode = loopMode || 'count';
  const maxPlays = Math.max(1, Number(loopCount) || 1);
  const threshold = Math.max(1, Number(loopDuration) || 30);

  const clearTimer = () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  const goNext = useCallback(() => {
    const i = indexRef.current;
    if (i + 1 >= total) {
      setFinished(true);
      return;
    }
    indexRef.current = i + 1;
    setIndex(i + 1);
  }, [total]);

  const goPrev = useCallback(() => {
    const i = indexRef.current;
    const next = (i - 1 + total) % total;
    indexRef.current = next;
    setIndex(next);
  }, [total]);

  // Close once the list is done
  useEffect(() => {
    if (finished) onClose();
  }, [finished, onClose]);

  // Reset per-item replay counters when the slide changes
  useEffect(() => {
    indexRef.current = index;
    playsRef.current = 0;
    playedSecRef.current = 0;
    videoDurationRef.current = 0;
    setVideoProgress(0);
  }, [index]);

  // Track previous slide for cross-fade
  useEffect(() => {
    const old = lastIndexRef.current;
    lastIndexRef.current = index;
    if (!fade || old === index) return undefined;
    setPrevIndex(old);
    const t = setTimeout(() => setPrevIndex(null), 480);
    return () => clearTimeout(t);
  }, [index, fade]);

  // How long a video/GIF should stay on screen, in seconds.
  // - count: file length × N
  // - dynamic: Infinity (loops until the user clicks the screen)
  // - condition: whole number of plays until the cumulative time reaches the
  //   threshold; a file longer than the threshold simply plays once.
  const gifDisplaySec = (item) => {
    const d = Number(item && item.duration);
    if (!d || d <= 0) return null;
    if (mode === 'dynamic') return Infinity;
    if (mode === 'count') return d * maxPlays;
    return d * Math.max(1, Math.ceil(threshold / d));
  };

  // On-screen time for an image slide
  const imageDuration = () => intervalSec || 5;

  // Decide whether a finished video/GIF play should be repeated
  const shouldReplay = (playedCount, accSec, fileSec) => {
    if (mode === 'dynamic') return true;
    if (mode === 'count') return playedCount < maxPlays;
    // condition: keep looping until the accumulated time reaches the threshold
    if (!fileSec) return false;
    return accSec < threshold;
  };

  const handleGifTimerDone = () => {
    goNext();
  };

  const handleVideoEnded = () => {
    const d = videoDurationRef.current || 0;
    const played = playsRef.current + 1;
    const acc = playedSecRef.current + d;
    playsRef.current = played;
    playedSecRef.current = acc;
    if (shouldReplay(played, acc, d)) {
      // Restart the same element in place: a remount would flash a black frame
      const v = videoRef.current;
      if (v) {
        setVideoProgress(0);
        try { v.currentTime = 0; } catch {}
        const p = v.play();
        if (p && p.catch) p.catch(() => {});
      }
    } else {
      goNext();
    }
  };

  // Auto-advance for images and GIFs (videos advance on 'ended')
  useEffect(() => {
    clearTimer();
    if (!playing || !cur || finished) return clearTimer;
    if (cur.type === 'video') return clearTimer;

    let sec;
    if (cur.type === 'gif') {
      const g = gifDisplaySec(cur);
      sec = g === null ? imageDuration() : g;
    } else {
      sec = imageDuration();
    }
    if (!isFinite(sec)) return clearTimer; // dynamic GIF: wait for a click
    timerRef.current = setTimeout(handleGifTimerDone, sec * 1000);
    return clearTimer;
  }, [index, playing, cur, intervalSec, goNext, finished, mode, maxPlays, threshold]);

  // Keyboard: ←/→ switch the previous/next media (works while playing videos
  // and GIFs). Capture phase + preventDefault so it is never swallowed by a
  // focused child or the default horizontal scroll.
  useEffect(() => {
    const onKey = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'ArrowRight' || e.key === 'Right') {
        e.preventDefault();
        goNext();
      } else if (e.key === 'ArrowLeft' || e.key === 'Left') {
        e.preventDefault();
        goPrev();
      } else if (e.key === 'Escape') {
        onClose();
      } else if (e.code === 'Space') {
        e.preventDefault();
        setPlaying((p) => !p);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [goNext, goPrev, onClose]);

  // Fullscreen
  useEffect(() => {
    const el = document.documentElement;
    if (el.requestFullscreen) el.requestFullscreen().catch(() => {});
    return () => {
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    };
  }, []);

  // The first Esc press only leaves fullscreen — Chromium consumes it before
  // the page sees a keydown. Close the slideshow as soon as fullscreen ends so
  // a single Esc is enough.
  useEffect(() => {
    const onFullscreenChange = () => {
      if (!document.fullscreenElement) onClose();
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, [onClose]);

  if (!cur) return null;

  // Reveal the control bar only when the cursor is near the bottom edge
  const onMouseMove = (e) => {
    const nearBottom = e.clientY > window.innerHeight - 110;
    if (nearBottom !== showControls) setShowControls(nearBottom);
  };

  const renderMedia = (item, isPrev) =>
    item.type === 'video' ? (
      <video
        key={`v-${index}`}
        ref={isPrev ? undefined : videoRef}
        src={mediaUrl(item.id)}
        autoPlay
        muted={isPrev}
        controls={false}
        // Dynamic mode loops natively, which is seamless (no seek, no flash)
        loop={mode === 'dynamic'}
        onLoadedMetadata={
          isPrev
            ? undefined
            : (e) => { videoDurationRef.current = e.target.duration || 0; }
        }
        onTimeUpdate={
          isPrev
            ? undefined
            : (e) => {
                const v = e.target;
                if (v.duration) setVideoProgress(v.currentTime / v.duration);
              }
        }
        onEnded={isPrev ? undefined : handleVideoEnded}
      />
    ) : (
      <img
        key={`i-${index}`}
        src={mediaUrl(item.id)}
        alt={item.original_name}
      />
    );

  // Progress bar span (seconds). Infinity for a dynamic-mode GIF.
  let progressSec = imageDuration();
  if (cur.type === 'gif') {
    const g = gifDisplaySec(cur);
    progressSec = g === null ? imageDuration() : g;
  }

  return (
    <div
      className={'slideshow' + (displayMode === 'fill' || displayMode === 'fit' ? ` fit-${displayMode}` : '')}
      onMouseMove={onMouseMove}
      onMouseLeave={() => setShowControls(false)}
      onClick={onClose}
    >
      {fade && prevIndex !== null && sequence[prevIndex] && (
        <div className="slide slide-prev">
          {renderMedia(sequence[prevIndex], true)}
        </div>
      )}

      <div className={'slide slide-cur' + (fade ? ' slide-anim' : '')} key={index}>
        {renderMedia(cur, false)}
      </div>

      <div className="counter">{index + 1} / {total}</div>

      {/* Progress bar stays visible at the bottom edge */}
      <div className="progress-bar">
        {cur.type === 'video' ? (
          <div
            className="progress-fill"
            style={{ width: `${Math.min(100, videoProgress * 100)}%` }}
          />
        ) : (
          <div
            className="progress-fill progress-anim"
            key={`p-${index}`}
            style={{
              animationDuration: `${isFinite(progressSec) ? progressSec : Math.max(1, Number(cur.duration) || 2)}s`,
              animationPlayState: playing ? 'running' : 'paused',
              animationIterationCount: isFinite(progressSec) ? 1 : 'infinite',
            }}
          />
        )}
      </div>

      {/* Controls appear only when the cursor is near the bottom edge */}
      <div className={'slideshow-footer' + (showControls ? ' visible' : '')}>
        <div className="controls" onClick={(e) => e.stopPropagation()}>
          <button title="上一张 (←)" onClick={goPrev}>⏮</button>
          <button
            title={playing ? '暂停 (空格)' : '播放 (空格)'}
            onClick={() => setPlaying((p) => !p)}
          >
            {playing ? '⏸' : '▶'}
          </button>
          <button title="下一张 (→)" onClick={goNext}>⏭</button>
          <button className="ghost" title="关闭 (Esc)" onClick={onClose}>✕</button>
        </div>
      </div>
    </div>
  );
}
