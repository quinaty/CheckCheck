import React, { useState, useRef, useEffect } from 'react';

const api = window.api;

export default function TagInput({ allTags, onAdd }) {
  const [value, setValue] = useState('');
  const [showSuggest, setShowSuggest] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const wrapRef = useRef(null);

  const trimmed = value.trim();

  // Map of id -> tag, used to render the full "parent / child" path
  const byId = {};
  allTags.forEach((t) => { byId[t.id] = t; });
  const pathOf = (t) => {
    const parts = [t.name];
    let p = t.parent_id;
    const seen = new Set([t.id]);
    while (p && byId[p] && !seen.has(p)) {
      seen.add(p);
      parts.unshift(byId[p].name);
      p = byId[p].parent_id;
    }
    return parts.join(' / ');
  };

  // Fuzzy match score: exact > prefix > substring > subsequence, -1 = no match
  const scoreOf = (name, query) => {
    const n = name.toLowerCase();
    const q = query.toLowerCase();
    if (n === q) return 0;
    if (n.startsWith(q)) return 1;
    if (n.includes(q)) return 2;
    let i = 0;
    for (const ch of n) {
      if (ch === q[i]) i += 1;
      if (i === q.length) return 3;
    }
    return -1;
  };

  const suggestions = trimmed
    ? allTags
        .map((t) => ({ t, s: scoreOf(t.name, trimmed) }))
        .filter((x) => x.s >= 0)
        .sort((a, b) => a.s - b.s || a.t.name.length - b.t.name.length)
        .slice(0, 10)
        .map((x) => x.t)
    : allTags.slice(0, 10);
  const isExactExisting = allTags.some((t) => t.name.toLowerCase() === trimmed.toLowerCase());

  useEffect(() => {
    const handler = (e) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) {
        setShowSuggest(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  useEffect(() => { setActiveIdx(0); }, [value]);

  // Pass a tag id to apply an existing tag (needed when two parents have a
  // child with the same name); pass nothing to create from the typed text.
  const commit = (tagId) => {
    if (typeof tagId === 'number') {
      onAdd(tagId);
    } else {
      const n = (tagId ?? value).trim();
      if (!n) return;
      onAdd(n);
    }
    setValue('');
    setShowSuggest(false);
  };

  const onKeyDown = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (showSuggest && suggestions[activeIdx]) {
        commit(suggestions[activeIdx].id);
      } else {
        commit();
      }
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setShowSuggest(true);
      setActiveIdx((i) => Math.min(i + 1, suggestions.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIdx((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Escape') {
      setShowSuggest(false);
    }
  };

  return (
    <div className="tag-input-wrap" ref={wrapRef}>
      <input
        value={value}
        onChange={(e) => { setValue(e.target.value); setShowSuggest(true); }}
        onFocus={() => setShowSuggest(true)}
        // Focus alone is not enough: the input often keeps focus after the list
        // closes, so a later click fires no focus event and the list stays shut.
        onClick={() => setShowSuggest(true)}
        onKeyDown={onKeyDown}
        placeholder="输入 tag 后回车添加"
      />
      {showSuggest && (
        <div className="tag-suggestions">
          {suggestions.map((t, i) => (
            <div
              key={t.id}
              className={'tag-suggestion' + (i === activeIdx ? ' active' : '')}
              onMouseDown={(e) => { e.preventDefault(); commit(t.id); }}
              onMouseEnter={() => setActiveIdx(i)}
            >
              {pathOf(t)} <span className="new">已存在</span>
            </div>
          ))}
          {trimmed && !isExactExisting && (
            <div
              className={'tag-suggestion' + (activeIdx === suggestions.length ? ' active' : '')}
              onMouseDown={(e) => { e.preventDefault(); commit(); }}
              onMouseEnter={() => setActiveIdx(suggestions.length)}
            >
              新建 “{trimmed}” <span className="new">新</span>
            </div>
          )}
          {suggestions.length === 0 && !trimmed && (
            <div className="tag-suggestion" style={{ color: 'var(--text-dim)' }}>暂无 tag，输入新建</div>
          )}
        </div>
      )}
    </div>
  );
}
