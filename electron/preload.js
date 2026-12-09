const { contextBridge, ipcRenderer, webUtils } = require('electron');

// Expose a controlled, safe API to the renderer process
contextBridge.exposeInMainWorld('api', {
  // Resolve the absolute path of a dropped/picked File object.
  // File.path was removed in Electron 32+, webUtils.getPathForFile is the replacement.
  getPathForFile: (file) => {
    try {
      if (webUtils && typeof webUtils.getPathForFile === 'function') {
        return webUtils.getPathForFile(file) || '';
      }
    } catch {}
    return (file && file.path) || '';
  },

  // Setup / unlock
  isFirstRun: () => ipcRenderer.invoke('app:first-run'),
  setup: (payload) => ipcRenderer.invoke('app:setup', payload),
  unlock: (password) => ipcRenderer.invoke('app:unlock', password),
  lock: () => ipcRenderer.invoke('app:lock'),
  getConfig: () => ipcRenderer.invoke('app:get-config'),
  updateSettings: (settings) => ipcRenderer.invoke('app:update-settings', settings),
  changePassword: (payload) => ipcRenderer.invoke('app:change-password', payload),
  // 原生对话框 / 退出全屏后恢复键盘焦点
  refocus: () => ipcRenderer.invoke('app:refocus'),

  // Library
  getLibraryPath: () => ipcRenderer.invoke('lib:get-path'),
  chooseLibraryPath: () => ipcRenderer.invoke('lib:choose-path'),
  migrateLibrary: (newPath) => ipcRenderer.invoke('lib:migrate', newPath),

  // Media
  listMedia: (filter) => ipcRenderer.invoke('media:list', filter),
  listTypeCounts: () => ipcRenderer.invoke('media:type-counts'),
  repairVideos: () => ipcRenderer.invoke('videos:repair'),
  onRepairProgress: (cb) => {
    const listener = (_event, data) => cb(data);
    ipcRenderer.on('videos:repair-progress', listener);
    return () => ipcRenderer.removeListener('videos:repair-progress', listener);
  },
  getMedia: (id) => ipcRenderer.invoke('media:get', id),
  deleteMedia: (ids) => ipcRenderer.invoke('media:delete', ids),
  removeMedia: (ids) => ipcRenderer.invoke('media:remove', ids),
  exportMedia: (payload) => ipcRenderer.invoke('media:export', payload),
  chooseExportDir: () => ipcRenderer.invoke('media:choose-dir'),
  chooseBagFile: () => ipcRenderer.invoke('media:choose-bag'),
  importBag: (payload) => ipcRenderer.invoke('media:import-bag', payload),
  applyManifest: (payload) => ipcRenderer.invoke('media:apply-manifest', payload),
  importFiles: (filePaths, attrs) => ipcRenderer.invoke('media:import', { filePaths, attrs }),
  updateMediaAttrs: (mediaIds, attrs) => ipcRenderer.invoke('media:update-attrs', { mediaIds, attrs }),
  resolveSimilar: (payload) => ipcRenderer.invoke('media:resolve-similar', payload),

  // Ordered groups
  createGroup: (ids) => ipcRenderer.invoke('media:create-group', ids),
  splitGroups: (ids) => ipcRenderer.invoke('media:split-groups', ids),
  mergeGroups: (ids) => ipcRenderer.invoke('media:merge-groups', ids),
  getGroupItems: (groupId) => ipcRenderer.invoke('media:group-items', groupId),
  setGroupOrder: (groupId, ids) => ipcRenderer.invoke('media:set-group-order', { groupId, ids }),

  // Attributes (type / work / author / subject / style)
  listAttrs: () => ipcRenderer.invoke('attrs:list'),
  createAttrValue: (dimension, name) => ipcRenderer.invoke('attrs:create', { dimension, name }),
  renameAttrValue: (id, name) => ipcRenderer.invoke('attrs:rename', { id, name }),
  deleteAttrValue: (id) => ipcRenderer.invoke('attrs:delete', id),

  // Tags
  listTags: () => ipcRenderer.invoke('tags:list'),
  createTag: (name, parentId) => ipcRenderer.invoke('tags:create', name, parentId || null),
  renameTag: (id, name) => ipcRenderer.invoke('tags:rename', id, name),
  deleteTag: (id) => ipcRenderer.invoke('tags:delete', id),
  getTagsForMedia: (mediaId) => ipcRenderer.invoke('tags:for-media', mediaId),
  getTagsForMediaSet: (mediaIds) => ipcRenderer.invoke('tags:for-media-set', mediaIds),
  addTagsToMedia: (mediaIds, tagNames) => ipcRenderer.invoke('tags:add-to-media', mediaIds, tagNames),
  removeTagFromMedia: (mediaIds, tagId) => ipcRenderer.invoke('tags:remove-from-media', mediaIds, tagId),

  // Slideshow
  getSlideshowMedia: (filter) => ipcRenderer.invoke('slideshow:media', filter),
});
