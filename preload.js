'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('stw', {
  // window controls
  minimize: () => ipcRenderer.invoke('window:minimize'),
  toggleMaximize: () => ipcRenderer.invoke('window:toggle-maximize'),
  close: () => ipcRenderer.invoke('window:close'),
  isMaximized: () => ipcRenderer.invoke('window:is-maximized'),
  setLayout: (h) => ipcRenderer.invoke('layout:set', h),

  // tabs
  newTab: (url) => ipcRenderer.invoke('tab:new', url),
  closeTab: (id) => ipcRenderer.invoke('tab:close', id),
  activateTab: (id) => ipcRenderer.invoke('tab:activate', id),
  onTabsUpdated: (cb) => ipcRenderer.on('tabs-updated', (_e, data) => cb(data)),

  // navigation
  back: () => ipcRenderer.invoke('nav:back'),
  forward: () => ipcRenderer.invoke('nav:forward'),
  reload: () => ipcRenderer.invoke('nav:reload'),
  stop: () => ipcRenderer.invoke('nav:stop'),
  home: () => ipcRenderer.invoke('nav:home'),
  go: (input) => ipcRenderer.invoke('nav:go', input),

  // history
  getHistory: () => ipcRenderer.invoke('history:get'),
  searchHistory: (q) => ipcRenderer.invoke('history:search', q),
  clearHistory: () => ipcRenderer.invoke('history:clear'),
  removeHistory: (url) => ipcRenderer.invoke('history:remove', url),

  // downloads
  getDownloads: () => ipcRenderer.invoke('downloads:get'),
  openDownload: (id) => ipcRenderer.invoke('downloads:open', id),
  showDownloadInFolder: (id) => ipcRenderer.invoke('downloads:folder', id),
  clearDownloads: () => ipcRenderer.invoke('downloads:clear'),
  onDownloadsUpdated: (cb) => ipcRenderer.on('downloads-updated', (_e, data) => cb(data)),

  // bookmarks
  getBookmarks: () => ipcRenderer.invoke('bookmarks:get'),
  addBookmark: (url, title) => ipcRenderer.invoke('bookmarks:add', url, title),
  removeBookmark: (url) => ipcRenderer.invoke('bookmarks:remove', url),

  // settings
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (partial) => ipcRenderer.invoke('settings:set', partial),
  onSettingsUpdated: (cb) => ipcRenderer.on('settings-updated', (_e, data) => cb(data)),

  // renderer overlay coordination
  setViewVisible: (v) => ipcRenderer.invoke('view:set-visible', v),

  // shortcuts forwarded from web pages
  onFocusAddress: (cb) => ipcRenderer.on('focus-address', () => cb()),
  onOpenPanel: (cb) => ipcRenderer.on('open-panel', (_e, name) => cb(name)),
  onToggleBookmark: (cb) => ipcRenderer.on('toggle-bookmark', () => cb()),
  onWindowState: (cb) => ipcRenderer.on('window-state', (_e, maximized) => cb(maximized)),
});
