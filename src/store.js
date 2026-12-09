import { create } from 'zustand';

const api = window.api;

export const useStore = create((set, get) => ({
  // auth
  unlocked: false,
  settings: null,
  libraryPath: null,

  // data
  media: [],
  tags: [],
  tagsByMedia: {}, // { mediaId: [tag] }
  attrs: {},       // { type: [{id,name,count}], work: [...], ... }
  attrDefaults: {}, // { type: id, ... }

  // selection & filter
  selectedIds: [],
  activeTagIds: [],
  attrFilter: {}, // { subject: valueId, style: valueId, ... }
  excludeTagIds: [],
  excludeAttrFilter: {}, // { subject: valueId, style: valueId, ... }
  typeFilter: null, // 'image' | 'gif' | 'video' | 'group' | null
  typeCounts: { image: 0, gif: 0, video: 0, group: 0 },

  // ui
  loading: false,

  setUnlocked: (v) => set({ unlocked: v }),

  loadConfig: async () => {
    const cfg = await api.getConfig();
    set({ settings: cfg.settings, unlocked: cfg.unlocked, libraryPath: cfg.libraryPath });
  },

  updateSettings: async (partial) => {
    await api.updateSettings(partial);
    set((state) => ({ settings: { ...(state.settings || {}), ...partial } }));
  },

  loadMedia: async () => {
    const { activeTagIds, attrFilter, typeFilter, excludeTagIds, excludeAttrFilter } = get();
    set({ loading: true });
    const res = await api.listMedia({
      tagIds: activeTagIds,
      attrs: attrFilter,
      type: typeFilter,
      excludeTagIds,
      excludeAttrs: excludeAttrFilter,
    });
    if (res.ok) {
      const byType = { image: 0, gif: 0, video: 0, group: 0 };
      for (const row of res.counts || []) byType[row.type] = row.count;
      set({
        media: res.media,
        typeCounts: byType,
        ...(res.attrs ? { attrs: res.attrs } : {}),
      });
    }
    set({ loading: false });
  },

  loadAttrs: async () => {
    const res = await api.listAttrs();
    if (res.ok) {
      set({ attrs: res.values, attrDefaults: res.defaults });
    }
    return res;
  },

  updateMediaAttrs: async (mediaIds, attrs) => {
    const res = await api.updateMediaAttrs(mediaIds, attrs);
    if (res.ok) {
      await get().loadMedia();
      await get().loadAttrs();
    }
    return res;
  },

  createAttrValue: async (dimension, name) => {
    const res = await api.createAttrValue(dimension, name);
    if (res.ok) await get().loadAttrs();
    return res;
  },

  renameAttrValue: async (id, name) => {
    const res = await api.renameAttrValue(id, name);
    if (res.ok) await get().loadAttrs();
    return res;
  },

  deleteAttrValue: async (id) => {
    const res = await api.deleteAttrValue(id);
    if (res.ok) {
      await get().loadAttrs();
      await get().loadMedia();
    }
    return res;
  },

  setAttrFilter: (dimension, valueId) => {
    const next = { ...get().attrFilter };
    if (valueId) next[dimension] = valueId;
    else delete next[dimension];
    set({ attrFilter: next });
    get().loadMedia();
  },

  clearAttrFilter: () => {
    set({ attrFilter: {} });
    get().loadMedia();
  },

  setTypeFilter: (type) => {
    set({ typeFilter: type || null });
    get().loadMedia();
  },

  loadTags: async () => {
    const res = await api.listTags();
    if (res.ok) set({ tags: res.tags });
  },

  toggleTagFilter: (tagId, exclude = false) => {
    if (exclude) {
      const { excludeTagIds } = get();
      const next = excludeTagIds.includes(tagId)
        ? excludeTagIds.filter((id) => id !== tagId)
        : [...excludeTagIds, tagId];
      set({ excludeTagIds: next });
      get().loadMedia();
      return;
    }
    const { activeTagIds } = get();
    const next = activeTagIds.includes(tagId)
      ? activeTagIds.filter((id) => id !== tagId)
      : [...activeTagIds, tagId];
    set({ activeTagIds: next });
    get().loadMedia();
  },

  setTagFilter: (tagId, exclude = false) => {
    if (exclude) {
      set({ excludeTagIds: [tagId] });
      get().loadMedia();
      return;
    }
    set({ activeTagIds: [tagId] });
    get().loadMedia();
  },

  clearTagFilter: () => {
    set({ activeTagIds: [], excludeTagIds: [] });
    get().loadMedia();
  },

  // 眼睛按钮：切换 tag 的排除过滤。multi=true（Alt）时累加多个排除项，否则只排除这一项。
  setExcludeTagFilter: (tagId, multi = false) => {
    const { excludeTagIds } = get();
    const exists = excludeTagIds.includes(tagId);
    let next;
    if (exists) {
      next = excludeTagIds.filter((id) => id !== tagId);
    } else {
      next = multi ? [...excludeTagIds, tagId] : [tagId];
    }
    set({ excludeTagIds: next });
    get().loadMedia();
  },

  // 属性排除过滤：按维度设置被排除的属性值（某维度只允许排除一个值）
  setExcludeAttrFilter: (dimension, valueId) => {
    const next = { ...get().excludeAttrFilter };
    if (valueId) next[dimension] = valueId;
    else delete next[dimension];
    set({ excludeAttrFilter: next });
    get().loadMedia();
  },

  clearExcludeAttrFilter: () => {
    set({ excludeAttrFilter: {} });
    get().loadMedia();
  },

  toggleSelect: (mediaId) => {
    const { selectedIds } = get();
    set({
      selectedIds: selectedIds.includes(mediaId)
        ? selectedIds.filter((id) => id !== mediaId)
        : [...selectedIds, mediaId],
    });
  },

  selectRange: (mediaId) => {
    // simple: select from last selected to this
    const { selectedIds, media } = get();
    if (selectedIds.length === 0) {
      set({ selectedIds: [mediaId] });
      return;
    }
    const last = selectedIds[selectedIds.length - 1];
    const ids = media.map((m) => m.id);
    const a = ids.indexOf(last);
    const b = ids.indexOf(mediaId);
    if (a < 0 || b < 0) return;
    const [from, to] = a < b ? [a, b] : [b, a];
    const range = ids.slice(from, to + 1);
    set({ selectedIds: Array.from(new Set([...selectedIds, ...range])) });
  },

  clearSelection: () => set({ selectedIds: [] }),

  selectAll: () => set({ selectedIds: get().media.map((m) => m.id) }),

  loadTagsForMedia: async (mediaId) => {
    const res = await api.getTagsForMedia(mediaId);
    if (res.ok) {
      set((state) => ({
        tagsByMedia: { ...state.tagsByMedia, [mediaId]: res.tags },
      }));
    }
  },

  addTagsToSelected: async (tagNames) => {
    const { selectedIds } = get();
    if (selectedIds.length === 0) return;
    await api.addTagsToMedia(selectedIds, tagNames);
    await Promise.all([get().loadTags(), ...selectedIds.map((id) => get().loadTagsForMedia(id))]);
  },

  removeTagFromSelected: async (tagId) => {
    const { selectedIds } = get();
    if (selectedIds.length === 0) return;
    await api.removeTagFromMedia(selectedIds, tagId);
    await Promise.all([get().loadTags(), ...selectedIds.map((id) => get().loadTagsForMedia(id))]);
  },

  deleteSelected: async () => {
    const { selectedIds } = get();
    if (selectedIds.length === 0) return;
    await api.deleteMedia(selectedIds);
    set({ selectedIds: [], tagsByMedia: {} });
    await get().loadMedia();
    await get().loadTags();
  },

  removeSelected: async () => {
    const { selectedIds } = get();
    if (selectedIds.length === 0) return null;
    const res = await api.removeMedia(selectedIds);
    set({ selectedIds: [], tagsByMedia: {} });
    await get().loadMedia();
    await get().loadTags();
    return res;
  },

  // 导出：解密写盘到指定目录，库中数据保留（与 removeSelected 不同）。
  // scope = 'selected' 导出选中媒体；'filter' 导出符合当前筛选条件的全部媒体。
  // mode = 'folder' | 'zip' | 'encrypted'；encrypted 时需 password。
  // includeMeta = true 时在 zip / medbag 内附 manifest.json（tag + 属性元数据）。
  // excludeTagIds = number[] 从 manifest 里剔除的 tag id（路径中任意一段命中即剔除）。
  exportMedia: async (targetDir, mode, password, scope = 'selected', includeMeta = false, excludeTagIds = null) => {
    const s = get();
    const payload = { targetDir, includeMeta, excludeTagIds };
    payload.asZip = mode === 'zip';
    payload.asEncrypted = mode === 'encrypted';
    if (mode === 'encrypted') payload.password = password;
    if (scope === 'selected' && s.selectedIds.length > 0) {
      payload.ids = s.selectedIds;
    } else {
      payload.filter = {
        tagIds: s.activeTagIds,
        attrs: s.attrFilter,
        type: s.typeFilter,
        excludeTagIds: s.excludeTagIds,
        excludeAttrs: s.excludeAttrFilter,
      };
    }
    return api.exportMedia(payload);
  },

  // ---- Ordered groups ----

  createGroup: async (ids) => {
    const res = await api.createGroup(ids);
    if (res.ok) {
      // Tag ownership moved from the children to the new group
      set({ selectedIds: [], tagsByMedia: {} });
      await Promise.all([get().loadMedia(), get().loadTags()]);
    }
    return res;
  },

  splitGroups: async (ids) => {
    const res = await api.splitGroups(ids);
    if (res.ok) {
      // Released children inherit the group's tags: cached entries are stale
      set({ selectedIds: [], tagsByMedia: {} });
      await Promise.all([get().loadMedia(), get().loadTags()]);
    }
    return res;
  },

  mergeGroups: async (ids) => {
    const res = await api.mergeGroups(ids);
    if (res.ok) {
      set({ selectedIds: [], tagsByMedia: {} });
      await Promise.all([get().loadMedia(), get().loadTags()]);
    }
    return res;
  },

  // ---- Tag management ----

  createTag: async (name, parentId = null) => {
    const trimmed = (name || '').trim();
    if (!trimmed) return null;
    const res = await api.createTag(trimmed, parentId);
    await get().loadTags();
    return res;
  },

  renameTag: async (id, name) => {
    const trimmed = (name || '').trim();
    if (!trimmed) return;
    await api.renameTag(id, trimmed);
    await get().loadTags();
  },

  deleteTag: async (id) => {
    await api.deleteTag(id);
    const { activeTagIds } = get();
    if (activeTagIds.includes(id)) {
      set({ activeTagIds: activeTagIds.filter((t) => t !== id) });
    }
    await get().loadTags();
    await get().loadMedia();
  },
}));
