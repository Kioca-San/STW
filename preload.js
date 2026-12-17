'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const on = (channel, callback) => ipcRenderer.on(channel, (_event, data) => callback(data));

contextBridge.exposeInMainWorld('stw', {
  // Window chrome
  minimize: () => ipcRenderer.invoke('window:minimize'),
  toggleMaximize: () => ipcRenderer.invoke('window:toggle-maximize'),
  close: () => ipcRenderer.invoke('window:close'),
  isMaximized: () => ipcRenderer.invoke('window:is-maximized'),
  setLayout: (height) => ipcRenderer.invoke('layout:set', height),
  setViewLayout: (visible, panelExtent = 0, position = 'right') => ipcRenderer.invoke('view:set-layout', visible, panelExtent, position),

  // Tabs
  newTab: (url) => ipcRenderer.invoke('tab:new', url),
  closeTab: (id) => ipcRenderer.invoke('tab:close', id),
  closeOtherTabs: (id) => ipcRenderer.invoke('tab:close-others', id),
  reorderTabs: (sourceId, targetId) => ipcRenderer.invoke('tab:reorder', sourceId, targetId),
  activateTab: (id) => ipcRenderer.invoke('tab:activate', id),
  onTabsUpdated: (callback) => on('tabs-updated', callback),

  // Navigation
  back: () => ipcRenderer.invoke('nav:back'),
  forward: () => ipcRenderer.invoke('nav:forward'),
  reload: () => ipcRenderer.invoke('nav:reload'),
  stop: () => ipcRenderer.invoke('nav:stop'),
  home: () => ipcRenderer.invoke('nav:home'),
  go: (input) => ipcRenderer.invoke('nav:go', input),
  find: (query, options) => ipcRenderer.invoke('nav:find', query, options),
  stopFind: () => ipcRenderer.invoke('nav:stop-find'),
  setZoom: (factor) => ipcRenderer.invoke('nav:set-zoom', factor),
  pictureInPicture: () => ipcRenderer.invoke('media:picture-in-picture'),
  toggleSplitView: () => ipcRenderer.invoke('view:toggle-split'),
  onFindResult: (callback) => on('find-result', callback),

  // History
  getHistory: () => ipcRenderer.invoke('history:get'),
  searchHistory: (query) => ipcRenderer.invoke('history:search', query),
  clearHistory: () => ipcRenderer.invoke('history:clear'),
  removeHistory: (url) => ipcRenderer.invoke('history:remove', url),

  // Downloads
  getDownloads: () => ipcRenderer.invoke('downloads:get'),
  openDownload: (id) => ipcRenderer.invoke('downloads:open', id),
  showDownloadInFolder: (id) => ipcRenderer.invoke('downloads:folder', id),
  cancelDownload: (id) => ipcRenderer.invoke('downloads:cancel', id),
  clearDownloads: () => ipcRenderer.invoke('downloads:clear'),
  onDownloadsUpdated: (callback) => on('downloads-updated', callback),

  // Bookmarks
  getBookmarks: () => ipcRenderer.invoke('bookmarks:get'),
  addBookmark: (url, title) => ipcRenderer.invoke('bookmarks:add', url, title),
  removeBookmark: (url) => ipcRenderer.invoke('bookmarks:remove', url),

  // Browser settings / privacy
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (partial) => ipcRenderer.invoke('settings:set', partial),
  resetSettings: () => ipcRenderer.invoke('settings:reset'),
  chooseDownloadPath: () => ipcRenderer.invoke('settings:choose-download-path'),
  chooseZapretPath: () => ipcRenderer.invoke('settings:choose-zapret-path'),
  restartZapret: () => ipcRenderer.invoke('zapret:restart'),
  getZapretStatus: () => ipcRenderer.invoke('zapret:get-status'),
  clearBrowsingData: () => ipcRenderer.invoke('privacy:clear-data'),
  onSettingsUpdated: (callback) => on('settings-updated', callback),
  onZapretStatus: (callback) => on('zapret-status', callback),

  // Renderer actions requested while a site has focus
  onFocusAddress: (callback) => ipcRenderer.on('focus-address', callback),
  onOpenPanel: (callback) => on('open-panel', callback),
  onOpenFind: (callback) => ipcRenderer.on('open-find', callback),
  onOpenCommandPalette: (callback) => ipcRenderer.on('open-command-palette', callback),
  onToggleBookmark: (callback) => ipcRenderer.on('toggle-bookmark', callback),
  onWindowState: (callback) => on('window-state', callback),
});
