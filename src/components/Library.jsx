import React, { useState, useRef, useCallback, useEffect } from 'react';
import { useStore } from '../store';
import { confirmAction, refocus } from '../helpers';
import MediaCard from './MediaCard';
import TagSidebar from './TagSidebar';
import TagPanel from './TagPanel';
import DuplicateDialog from './DuplicateDialog';
import Slideshow from './Slideshow';
import SlideshowSettings from './SlideshowSettings';
import MediaViewer from './MediaViewer';
import HelpDialog from './HelpDialog';
import SettingsDialog from './SettingsDialog';
import ImportAttrsDialog, { ATTR_META } from './ImportAttrsDialog';
import AttrManageDialog from './AttrManageDialog';
import ExportDialog from './ExportDialog';
import MedbagPasswordDialog from './MedbagPasswordDialog';

const api = window.api;

export default function Library() {
  const {
    media, tags, selectedIds, activeTagIds, loading,
    loadMedia, loadTags, loadConfig, toggleSelect, selectRange, clearSelection,
    selectAll, deleteSelected, removeSelected, exportMedia, updateSettings, settings,
    createGroup, splitGroups, mergeGroups,
    attrs, attrDefaults, attrFilter, loadAttrs, createAttrValue, setAttrFilter, clearAttrFilter,
    typeFilter, typeCounts, setTypeFilter,
  } = useStore();

  const [dropActive, setDropActive] = useState(false);
  const [pendingDup, setPendingDup] = useState([]);
  const [slideshow, setSlideshow] = useState(null); // { items, index, transition, intervalSec }
  const [showSlideSettings, setShowSlideSettings] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showAttrManage, setShowAttrManage] = useState(false);
  const [showExport, setShowExport] = useState(false);
  const [exportScopeTags, setExportScopeTags] = useState([]); // 将要被导出的媒体实际带的 tags（id/name/parent_id）
  const [viewerItem, setViewerItem] = useState(null);
  const [notice, setNotice] = useState('');
  const [pendingImport, setPendingImport] = useState(null); // paths awaiting attribute selection
  const [pendingBag, setPendingBag] = useState(null); // .medbag path awaiting password
  const [bagFileForRetry, setBagFileForRetry] = useState(null); // 密码错误后重试的同一文件路径
  const [bagClearSignal, setBagClearSignal] = useState(0); // 递增以清空密码输入框
  const [bagManifestMeta, setBagManifestMeta] = useState(null); // { manifest, fileName } —— 待导入时附带展示
  const fileInputRef = useRef(null);
  const pendingManifestRef = useRef(null); // { manifest, fileName } —— 等 importPaths 完成后应用

  useEffect(() => {
    loadConfig();
    loadAttrs();
    loadMedia();
    loadTags();
  }, []);

  // Show a transient status message
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(''), 5000);
    return () => clearTimeout(t);
  }, [notice]);

  // ---- Import handling ----

  // Resolve an absolute path for a File object (works across Electron versions)
  const resolvePath = (file) => {
    try {
      const p = api.getPathForFile ? api.getPathForFile(file) : file.path;
      return p || '';
    } catch {
      return (file && file.path) || '';
    }
  };

  const importPaths = useCallback(async (paths, attrs, makeGroup = false) => {
    if (!paths || paths.length === 0) {
      setNotice('未能获取文件路径：请确认拖入的是文件（而非文件夹）');
      return;
    }
    try {
      const res = await api.importFiles(paths, attrs);
      if (!res.ok) {
        setNotice('导入失败: ' + res.error);
        return;
      }
      const parts = [];
      if (res.imported && res.imported.length) parts.push(`已导入 ${res.imported.length} 个`);
      const notRemoved = (res.imported || []).filter((r) => r.sourceRemoved === false);
      if (notRemoved.length) {
        const deferred = notRemoved.filter((r) => r.sourceDeferred).length;
        const failed = notRemoved.length - deferred;
        const bits = [];
        if (deferred) bits.push(`${deferred} 个源文件被占用，已转后台重试删除`);
        if (failed) bits.push(`${failed} 个源文件删除失败`);
        parts.push(bits.join('，'));
      }
      if (res.pending && res.pending.length) parts.push(`待确认相似项 ${res.pending.length} 个`);
      if (res.skipped && res.skipped.length) {
        const reasons = [...new Set(res.skipped.map((s) => s.reason))].join('；');
        parts.push(`跳过 ${res.skipped.length} 个（${reasons}）`);
      }
      // Optionally bundle everything that actually got imported, in file order
      if (makeGroup && res.imported && res.imported.length >= 2) {
        const g = await api.createGroup(res.imported.map((r) => r.id));
        if (g && g.ok) parts.push(`已建组（${res.imported.length} 项）`);
      }
      setNotice(parts.join('，') || '没有可导入的文件');
      if (res.pending && res.pending.length > 0) {
        setPendingDup(res.pending);
      }
      await Promise.all([loadMedia(), loadTags()]);

      // 如果是从 medbag 解密导入且用户选了「同步元数据」，在入库后应用 manifest。
      const pending = pendingManifestRef.current;
      if (pending && res.imported && res.imported.length > 0) {
        pendingManifestRef.current = null;
        try {
          const nameToMediaId = {};
          for (const r of res.imported) {
            if (r && r.id && r.original_name) nameToMediaId[r.original_name] = r.id;
          }
          const applyRes = await api.applyManifest({
            manifest: pending.manifest,
            nameToMediaId,
            excludeTagPaths: pending.excludeTagPaths || [],
          });
          if (applyRes && applyRes.ok) {
            parts.push(`已同步 tag/属性（${applyRes.appliedTags} 个 tag，${applyRes.appliedAttrs} 条属性）`);
            setNotice(parts.join('，'));
            await Promise.all([loadMedia(), loadTags(), loadAttrs()]);
          } else {
            setNotice('元数据同步失败：' + ((applyRes && applyRes.error) || '未知错误'));
          }
        } catch (e) {
          setNotice('元数据同步出错：' + (e?.message || e));
        }
      }
    } catch (e) {
      setNotice('导入出错: ' + (e?.message || e));
    }
  }, [loadMedia, loadTags]);

  const onResolveDup = async (decisions) => {
    // 先卸载对比弹窗（其中的本地预览图会占用源文件），再执行删除
    setPendingDup([]);
    await new Promise((r) => setTimeout(r, 150));
    const res = await api.resolveSimilar(decisions);
    const notRemoved = ((res && res.results) || []).filter((r) => r.sourceRemoved === false);
    if (notRemoved.length) {
      const deferred = notRemoved.filter((r) => r.sourceDeferred).length;
      const failed = notRemoved.length - deferred;
      const bits = [];
      if (deferred) bits.push(`${deferred} 个源文件被占用，已转后台重试删除`);
      if (failed) bits.push(`${failed} 个源文件删除失败`);
      setNotice(bits.join('，'));
    }
    await loadMedia();
    await loadTags();
  };

  // ---- Drag & drop ----

  const onDragOver = (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!dropActive) setDropActive(true);
  };
  const onDragLeave = (e) => {
    e.preventDefault();
    setDropActive(false);
  };
  const isMedbag = (p) => typeof p === 'string' && p.toLowerCase().endsWith('.medbag');

  // 把选/拖到的路径分为 medbag 与普通文件；medbag 单独走密码框流程。
  const routeImportPaths = (paths) => {
    const bags = paths.filter(isMedbag);
    const normal = paths.filter((p) => !isMedbag(p));
    if (bags.length > 0) {
      // 一次只处理一个 medbag（取第一个），其余忽略并提示。
      setPendingBag(bags[0]);
      if (bags.length > 1) setNotice(`一次只能导入一个加密包，已选择 ${bags[0]}`);
    }
    if (normal.length > 0) {
      setPendingImport(normal);
    }
  };

  const runImportBag = async (password) => {
    const bagPath = pendingBag || bagFileForRetry;
    setPendingBag(null);
    if (!bagPath) return;
    setNotice('正在解密加密数据…');
    const res = await api.importBag({ bagPath, password });
    if (!res || !res.ok) {
      const err = (res && res.error) || '未知错误';
      // 密码错误：重新弹出密码框，由 MedbagPasswordDialog 内的 clearSignal 清空输入
      if (err.includes('密码错误') || err.includes('解密') || err.includes('损坏')) {
        setBagFileForRetry(bagPath);
        setBagClearSignal((n) => n + 1);
        setNotice('密码错误，请重新输入：');
      } else {
        setBagFileForRetry(null);
        setNotice('导入失败：' + err);
      }
      return;
    }
    // 成功 → 清掉重试状态
    setBagFileForRetry(null);
    const paths = res.paths || [];
    if (paths.length === 0) {
      const reasons = (res.skipped || []).map((s) => s.reason);
      setNotice('没有可导入的文件' + (reasons.length ? '：' + [...new Set(reasons)].join('；') : ''));
      return;
    }
    // 如果包里含 manifest（tag/属性元数据），暂存起来——
    // 真正是否同步，由用户在 ImportAttrsDialog 里勾选决定。
    if (res.manifest && Array.isArray(res.manifest.files) && res.manifest.files.length > 0) {
      setBagManifestMeta({ manifest: res.manifest, fileName: bagPath.split(/[\\/]/).pop() });
    } else {
      setBagManifestMeta(null);
    }
    setNotice(`已解密 ${paths.length} 个文件，请确认属性后入库`);
    setPendingImport(paths);
  };

  const onDrop = (e) => {
    e.preventDefault();
    e.stopPropagation();
    setDropActive(false);
    const files = Array.from(e.dataTransfer.files || []);
    const paths = files.map(resolvePath).filter(Boolean);
    if (paths.length === 0) {
      setNotice('未能获取文件路径：请确认拖入的是文件（而非文件夹）');
      return;
    }
    routeImportPaths(paths);
  };

  const onPickFiles = (e) => {
    const files = Array.from(e.target.files || []);
    const paths = files.map(resolvePath).filter(Boolean);
    e.target.value = '';
    if (paths.length === 0) return;
    routeImportPaths(paths);
  };

  // ---- Slideshow ----

  const startSlideshow = async (cfg) => {
    setShowSlideSettings(false);
    // Content types are multi-select; all are on by default
    const allowed = cfg.types && cfg.types.length
      ? cfg.types
      : ['image', 'gif', 'video', 'group'];
    const picked = media.filter((m) => allowed.includes(m.type));
    if (picked.length === 0) {
      setNotice('没有符合筛选条件的媒体');
      return;
    }

    // Build playback units: a group plays its children in their stored order.
    // Random mode shuffles the units (groups) only, never inside a group.
    const units = [];
    for (const m of picked) {
      if (m.type === 'group') {
        const res = await api.getGroupItems(m.id);
        if (res.ok && res.items.length) {
          units.push({ type: 'group', id: m.id, items: res.items });
        }
      } else {
        units.push({ type: 'media', id: m.id, items: [m] });
      }
    }
    if (units.length === 0) {
      setNotice('没有可播放的内容');
      return;
    }

    await updateSettings({
      slideshowInterval: cfg.interval,
      slideshowTransition: cfg.transition,
      slideshowFilter: cfg.filter,
      slideshowTypes: cfg.types,
      slideshowLoopMode: cfg.loopMode,
      slideshowLoopCount: cfg.loopCount,
      slideshowLoopDuration: cfg.loopDuration,
      slideshowOrder: cfg.order,
    });
    setSlideshow({
      units,
      index: 0,
      transition: cfg.transition,
      intervalSec: cfg.interval,
      loopMode: cfg.loopMode,
      loopCount: cfg.loopCount,
      loopDuration: cfg.loopDuration,
      random: cfg.order === 'random',
    });
  };

  // ---- Selection helpers ----

  const handleCardToggle = (id, replace = false) => {
    if (replace) {
      // single select
      clearSelection();
      toggleSelect(id);
    } else {
      toggleSelect(id);
    }
  };

  return (
    <div className="app">
      <div className="topbar">
        <div className="title">CheckCheck</div>
        <button className="ghost" onClick={() => fileInputRef.current?.click()}>
          + 导入文件
        </button>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          hidden
          onChange={onPickFiles}
          accept="image/*,video/*,.medbag"
        />
        <button className="ghost" onClick={() => setShowSlideSettings(true)} disabled={media.length === 0}>
          ▶ 幻灯片
        </button>
        <button
          className="ghost"
          disabled={media.length === 0}
          onClick={async () => {
            // 预取：将要被导出的媒体实际带的 tags（不是库里全部 tags）
            const ids = selectedIds.length > 0
              ? selectedIds
              : media.map((m) => m.id);
            try {
              const res = await api.getTagsForMediaSet(ids);
              setExportScopeTags((res && res.ok && res.tags) || []);
            } catch {
              setExportScopeTags([]);
            }
            setShowExport(true);
          }}
        >
          ⬇ 导出
        </button>
        <button className="ghost" onClick={() => setShowSettings(true)}>⚙ 设置</button>
        <button className="ghost" onClick={() => setShowHelp(true)}>? 使用说明</button>
        <div className="spacer" />
        {selectedIds.length > 0 && (
          <>
            <span style={{ fontSize: 12, color: 'var(--text-dim)' }}>
              已选 {selectedIds.length}
            </span>
            <button className="ghost" onClick={selectAll}>全选</button>
            <button className="ghost" onClick={clearSelection}>取消</button>
            {selectedIds.length >= 2
              && !media.some((m) => m.type === 'group' && selectedIds.includes(m.id))
              && (
              <button className="ghost" onClick={async () => {
                const count = selectedIds.length;
                const res = await createGroup(selectedIds);
                setNotice(res.ok ? `已创建有序组（${count} 项）` : (res.error || '建组失败'));
              }}>建组</button>
            )}
            {selectedIds.length >= 2
              && media.some((m) => m.type === 'group' && selectedIds.includes(m.id))
              && (
              <button className="ghost" onClick={async () => {
                // Keep the click order so the merged children follow it
                const gids = selectedIds.filter((id) => media.some((m) => m.id === id && m.type === 'group'));
                const ids = selectedIds.filter((id) => media.some((m) => m.id === id));
                if (gids.length === 1) {
                  const count = ids.length - 1;
                  if (!(await confirmAction(`将选中的 ${count} 个媒体加入该有序组？`))) return;
                  const res = await mergeGroups(ids);
                  setNotice(res.ok ? `已加入 ${count} 个媒体` : (res.error || '合并失败'));
                } else {
                  if (!(await confirmAction(`将选中的 ${gids.length} 个有序组按顺序合并为一个组？`))) return;
                  const res = await mergeGroups(ids);
                  setNotice(res.ok ? `已合并为 1 个有序组（原 ${gids.length} 组）` : (res.error || '合并失败'));
                }
              }}>合并</button>
            )}
            {media.some((m) => m.type === 'group' && selectedIds.includes(m.id)) && (
              <button className="ghost" onClick={async () => {
                const gids = media.filter((m) => m.type === 'group' && selectedIds.includes(m.id)).map((m) => m.id);
                if (!(await confirmAction(`拆分选中的 ${gids.length} 个有序组？组内媒体将回到库中并继承组的 tag。`))) return;
                const res = await splitGroups(gids);
                if (res.ok) setNotice(`已拆分，释放 ${res.released.length} 个媒体`);
              }}>拆分组</button>
            )}
            <button className="ghost" onClick={async () => {
              if (!(await confirmAction(`将选中的 ${selectedIds.length} 个项目解密还原到原位置，并从库中移除？`))) return;
              const res = await removeSelected();
              if (res && res.failed && res.failed.length) {
                setNotice(`还原失败 ${res.failed.length} 个：` + res.failed.map((f) => f.reason).join('；'));
              } else if (res && res.restored) {
                setNotice(`已还原 ${res.restored.length} 个文件到原位置`);
              }
            }}>还原并移出</button>
            <button className="danger" onClick={async () => {
              if (await confirmAction(`彻底删除选中的 ${selectedIds.length} 个项目？\n（记录和加密文件都会被删除，无法恢复）`)) await deleteSelected();
            }}>彻底删除</button>
          </>
        )}
      </div>

      <div className="filterbar type-filterbar">
        <span className="filter-label">类型</span>
        {[
          { key: null, label: '全部' },
          { key: 'image', label: '图片' },
          { key: 'gif', label: 'GIF' },
          { key: 'video', label: '视频' },
        ].map((f) => {
          const count = f.key === null
            ? (typeCounts.image || 0) + (typeCounts.gif || 0) + (typeCounts.video || 0) + (typeCounts.group || 0)
            : (typeCounts[f.key] || 0);
          const active = typeFilter === f.key;
          return (
            <button
              key={String(f.key)}
              className={'type-pill' + (active ? ' active' : '')}
              onClick={() => setTypeFilter(f.key)}
              title={`筛选${f.label}`}
            >
              {f.label} <span className="pill-count">{count}</span>
            </button>
          );
        })}
      </div>

      <div className="filterbar">
        {ATTR_META.map(({ key, label }) => (
          <label key={key} className="filter-item">
            <span className="filter-label">{label}</span>
            <select
              value={attrFilter[key] || ''}
              onChange={(e) => setAttrFilter(key, e.target.value ? Number(e.target.value) : null)}
            >
              <option value="">全部</option>
              {(attrs[key] || []).map((v) => (
                <option key={v.id} value={v.id}>{v.name} ({v.count})</option>
              ))}
            </select>
          </label>
        ))}
        {Object.keys(attrFilter).length > 0 && (
          <button className="ghost" onClick={clearAttrFilter}>清除属性筛选</button>
        )}
        <button className="ghost" onClick={() => setShowAttrManage(true)}>管理属性</button>
      </div>

      {notice && <div className="notice">{notice}</div>}

      <div className="body">
        <TagSidebar />

        <div
          className={'main-content' + (dropActive ? ' drop-active' : '')}
          onDragOver={onDragOver}
          onDragLeave={onDragLeave}
          onDrop={onDrop}
        >
          {loading && media.length === 0 ? (
            <div className="empty">加载中…</div>
          ) : media.length === 0 ? (
            <div className="empty">
              <div style={{ fontSize: 48, marginBottom: 16 }}>🖼️</div>
              <div>媒体库为空</div>
              <div className="hint">拖拽图片/视频到此处，或点击「导入文件」开始</div>
            </div>
          ) : (
            <div className="grid">
              {media.map((m) => (
                <MediaCard
                  key={m.id}
                  item={m}
                  selected={selectedIds.includes(m.id)}
                  onToggle={handleCardToggle}
                  onSelectRange={selectRange}
                  onOpen={setViewerItem}
                />
              ))}
            </div>
          )}
        </div>

        <TagPanel />
      </div>

      {pendingDup.length > 0 && (
        <DuplicateDialog
          pending={pendingDup}
          onResolve={onResolveDup}
          onCancel={() => setPendingDup([])}
        />
      )}

      {slideshow && (
        <Slideshow
          units={slideshow.units}
          startIndex={slideshow.index}
          intervalSec={slideshow.intervalSec}
          transition={slideshow.transition}
          loopMode={slideshow.loopMode}
          loopCount={slideshow.loopCount}
          loopDuration={slideshow.loopDuration}
          random={slideshow.random}
          displayMode={settings?.displayMode}
          onClose={() => { setSlideshow(null); refocus(0); refocus(120); }}
        />
      )}

      {showSlideSettings && (
        <SlideshowSettings
          initial={settings}
          onStart={startSlideshow}
          onClose={() => setShowSlideSettings(false)}
        />
      )}

      {showHelp && <HelpDialog onClose={() => setShowHelp(false)} />}

      {showSettings && <SettingsDialog onClose={() => setShowSettings(false)} />}

      {showAttrManage && <AttrManageDialog onClose={() => setShowAttrManage(false)} />}

      {showExport && (
        <ExportDialog
          selectedCount={selectedIds.length}
          filteredCount={media.length}
          allTags={exportScopeTags}
          onClose={() => setShowExport(false)}
          onChoose={async (scope, mode, password, includeMeta, excludeTagIds) => {
            setShowExport(false);
            const targetDir = await api.chooseExportDir();
            if (!targetDir) return;
            setNotice('正在导出…');
            const res = await exportMedia(targetDir, mode, password, scope, includeMeta, excludeTagIds);
            if (!res || !res.ok) {
              setNotice('导出失败：' + ((res && res.error) || '未知错误'));
              return;
            }
            const label = mode === 'zip' ? '压缩包' : mode === 'encrypted' ? '加密数据' : '文件夹';
            const bits = [`已导出${label} ${res.count || (res.exported || []).length} 个媒体`];
            if (res.failed && res.failed.length) bits.push(`${res.failed.length} 个失败`);
            setNotice(bits.join('，') + '：' + res.path);
          }}
        />
      )}

      {(pendingBag || bagFileForRetry) && (
        <MedbagPasswordDialog
          fileName={(pendingBag || bagFileForRetry).split(/[\\/]/).pop()}
          clearSignal={bagClearSignal}
          onSubmit={runImportBag}
          onCancel={() => {
            setPendingBag(null);
            setBagFileForRetry(null);
          }}
        />
      )}

      {pendingImport && (
        <ImportAttrsDialog
          files={pendingImport}
          values={attrs}
          defaults={attrDefaults}
          onCreate={createAttrValue}
          manifestMeta={bagManifestMeta}
          onCancel={() => {
            setBagManifestMeta(null);
            setPendingImport(null);
          }}
          onConfirm={async (selected, makeGroup, syncManifest, excludedTagPathsFromDialog) => {
            const paths = pendingImport;
            const meta = bagManifestMeta;
            setPendingImport(null);
            setBagManifestMeta(null);
            // 用户在预览对话框里勾选了「同步 tag 与属性」→ 暂存供 importPaths 完成后应用
            if (syncManifest && meta) {
              pendingManifestRef.current = {
                manifest: meta.manifest,
                fileName: meta.fileName,
                excludeTagPaths: Array.isArray(excludedTagPathsFromDialog) ? excludedTagPathsFromDialog : [],
              };
            } else {
              pendingManifestRef.current = null;
            }
            await importPaths(paths, selected, makeGroup);
          }}
        />
      )}

      {viewerItem && (
        <MediaViewer item={viewerItem} onClose={() => { setViewerItem(null); refocus(0); refocus(120); }} />
      )}
    </div>
  );
}
