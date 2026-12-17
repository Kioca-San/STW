'use strict';
/**
 * STW Browser — main process
 * Chromium (Electron) shell with WebContentsView tabs,
 * persistent history / bookmarks / settings and a download manager.
 */
const { app, BrowserWindow, WebContentsView, ipcMain, session, shell, Menu, MenuItem, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');

const SEARCH_ENGINES = {
  google: 'https://www.google.com/search?q=',
  duckduckgo: 'https://duckduckgo.com/?q=',
  bing: 'https://www.bing.com/search?q=',
  yandex: 'https://yandex.ru/search/?text=',
};
const HISTORY_CAP = 5000;

/* ------------------------------------------------------------------ */
/* Persistent stores (JSON in userData)                                */
/* ------------------------------------------------------------------ */
const userDataDir = app.getPath('userData');

function loadJSON(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(path.join(userDataDir, file), 'utf8'));
  } catch {
    return fallback;
  }
}
function saveJSON(file, data) {
  try {
    fs.mkdirSync(userDataDir, { recursive: true });
    fs.writeFileSync(path.join(userDataDir, file), JSON.stringify(data));
  } catch { /* best effort */ }
}

const savedSettings = loadJSON('settings.json', {});
let settings = {
  theme: ['p3', 'p4', 'p5'].includes(savedSettings.theme) ? savedSettings.theme : 'p3',
  searchEngine: Object.prototype.hasOwnProperty.call(SEARCH_ENGINES, savedSettings.searchEngine)
    ? savedSettings.searchEngine
    : 'google',
};
const savedBookmarks = loadJSON('bookmarks.json', []);
let bookmarks = Array.isArray(savedBookmarks)
  ? savedBookmarks.filter((item) => item && typeof item.url === 'string')
  : [];
const savedHistory = loadJSON('history.json', {});
let historyMap = savedHistory && typeof savedHistory === 'object' && !Array.isArray(savedHistory)
  ? Object.fromEntries(Object.entries(savedHistory).filter(([, item]) => item && typeof item.url === 'string'))
  : {}; // url -> { url, title, time, visits }

let historySaveTimer = null;
function persistHistory() {
  clearTimeout(historySaveTimer);
  historySaveTimer = setTimeout(() => saveJSON('history.json', historyMap), 400);
}
function recordHistory(url, title, countVisit = true) {
  if (!/^https?:\/\//i.test(url)) return;
  const now = Date.now();
  const prev = historyMap[url];
  historyMap[url] = {
    url,
    title: title || (prev && prev.title) || url,
    time: countVisit || !prev ? now : prev.time,
    visits: (prev ? prev.visits : 0) + (countVisit || !prev ? 1 : 0),
  };
  const keys = Object.keys(historyMap);
  if (keys.length > HISTORY_CAP) {
    keys.sort((a, b) => historyMap[a].time - historyMap[b].time);
    for (let i = 0; i < keys.length - HISTORY_CAP; i++) delete historyMap[keys[i]];
  }
  persistHistory();
}
function getHistory() {
  return Object.values(historyMap).sort((a, b) => b.time - a.time);
}
function searchHistory(q, limit = 8) {
  q = String(q || '').toLowerCase();
  if (!q) return getHistory().slice(0, limit);
  return getHistory()
    .filter((e) => String(e.url || '').toLowerCase().includes(q) || String(e.title || '').toLowerCase().includes(q))
    .slice(0, limit);
}

/* ------------------------------------------------------------------ */
/* Window + tabs                                                       */
/* ------------------------------------------------------------------ */
let win = null;
let headerHeight = 126; // titlebar + tabs + toolbar; updated by renderer via 'layout:set'
const tabs = []; // { id, view|null, url, title, favicon, loading, canGoBack, canGoForward, isNewTab }
let activeTabId = null;
let nextTabId = 1;

let browserSession = null; // initialized after Electron's ready event

function serializeTabs() {
  return {
    tabs: tabs.map((t) => ({
      id: t.id, url: t.url, title: t.title, favicon: t.favicon,
      loading: t.loading, canGoBack: t.canGoBack, canGoForward: t.canGoForward, isNewTab: t.isNewTab,
    })),
    activeTabId,
  };
}
function sendTabs() {
  if (win) win.webContents.send('tabs-updated', serializeTabs());
}
function activeTab() {
  return tabs.find((t) => t.id === activeTabId) || null;
}

function layoutViews() {
  if (!win) return;
  const { width, height } = win.getContentBounds();
  const t = activeTab();
  if (t && t.view) {
    t.view.setBounds({ x: 0, y: headerHeight, width, height: Math.max(0, height - headerHeight) });
  }
}

function resolveInput(input) {
  input = String(input || '').trim();
  if (!input) return null;
  if (/^stw:\/\/newtab$/i.test(input)) return null;
  if (/^https?:\/\//i.test(input)) {
    try { return new URL(input).href; } catch { return null; }
  }
  const looksLikeHost = !/\s/.test(input) && (
    /^(localhost|(?:[\w-]+\.)+[a-z]{2,}|(?:\d{1,3}\.){3}\d{1,3})(?::\d+)?(?:[/?#]\S*)?$/i.test(input)
  );
  if (looksLikeHost) {
    try { return new URL('https://' + input).href; } catch { /* search instead */ }
  }
  const engine = SEARCH_ENGINES[settings.searchEngine] || SEARCH_ENGINES.google;
  return engine + encodeURIComponent(input);
}

function escapeHTML(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function errorPageHTML(url, code, desc) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>STW</title>
<style>
  body{margin:0;height:100vh;display:flex;align-items:center;justify-content:center;background:#070d1a;color:#dbeeff;
  font-family:'Segoe UI',system-ui,sans-serif;text-align:center}
  .box{max-width:520px;padding:40px}
  h1{font-size:28px;letter-spacing:.12em;color:#35c4ff;margin:0 0 12px}
  p{color:#8fb8dd;line-height:1.6}
  code{color:#ff8a8a;font-size:13px}
</style></head><body><div class="box">
<h1>STW</h1><p>Не удалось загрузить страницу</p>
<p><code>${escapeHTML(url)}</code></p><p>${escapeHTML(desc)} (код ${escapeHTML(code)})</p>
</div></body></html>`;
}

function attachView(tab, url) {
  const view = new WebContentsView({
    webPreferences: {
      session: browserSession,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: true,
    },
  });
  tab.view = view;
  tab.isNewTab = false;
  tab.url = url;
  const wc = view.webContents;

  wc.on('did-start-loading', () => { tab.loading = true; sendTabs(); });
  wc.on('did-stop-loading', () => {
    tab.loading = false;
    tab.canGoBack = wc.canGoBack();
    tab.canGoForward = wc.canGoForward();
    sendTabs();
  });
  const onNav = () => {
    const currentUrl = wc.getURL();
    if (!/^https?:\/\//i.test(currentUrl)) return;
    tab.url = currentUrl;
    tab.title = wc.getTitle() || tab.title;
    tab.canGoBack = wc.canGoBack();
    tab.canGoForward = wc.canGoForward();
    recordHistory(tab.url, tab.title);
    sendTabs();
  };
  wc.on('did-navigate', onNav);
  wc.on('did-navigate-in-page', onNav);
  wc.on('page-title-updated', (_e, title) => {
    if (!/^https?:\/\//i.test(wc.getURL())) return;
    tab.title = title;
    recordHistory(tab.url, title, false);
    sendTabs();
  });
  wc.on('page-favicon-updated', (_e, favicons) => {
    const icon = favicons && favicons[0];
    if (typeof icon === 'string' && /^(https?:|data:image\/)/i.test(icon)) {
      tab.favicon = icon;
      sendTabs();
    }
  });
  wc.on('did-fail-load', (_e, code, desc, failedURL, isMainFrame) => {
    if (isMainFrame && code !== -3 && !failedURL.startsWith('data:')) {
      tab.url = failedURL;
      tab.title = 'Не удалось загрузить страницу';
      tab.loading = false;
      sendTabs();
      wc.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(errorPageHTML(failedURL, code, desc)));
    }
  });
  wc.on('will-navigate', (event, targetUrl) => {
    let protocol = '';
    try { protocol = new URL(targetUrl).protocol; } catch { /* block malformed target */ }
    if (protocol === 'http:' || protocol === 'https:' || protocol === 'blob:') return;
    event.preventDefault();
    if (protocol === 'mailto:' || protocol === 'tel:') shell.openExternal(targetUrl);
  });
  wc.setWindowOpenHandler(({ url: newUrl }) => {
    if (/^https?:\/\//i.test(newUrl)) createTab(newUrl);
    else if (/^(mailto|tel):/i.test(newUrl)) shell.openExternal(newUrl);
    return { action: 'deny' };
  });
  wc.on('context-menu', (_e, params) => showContextMenu(params, wc));
  attachShortcuts(wc);

  win.contentView.addChildView(view);
  view.setVisible(false);
  wc.loadURL(url);
}

function isHTTPURL(value) {
  try {
    const protocol = new URL(value).protocol;
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

function createTab(url, { activate = true } = {}) {
  if (url && !isHTTPURL(url)) return null;
  const tab = {
    id: nextTabId++, view: null, url: url || '', title: 'Новая вкладка',
    favicon: '', loading: false, canGoBack: false, canGoForward: false, isNewTab: !url,
  };
  tabs.push(tab);
  if (url) attachView(tab, url);
  if (activate) activateTab(tab.id);
  sendTabs();
  return tab;
}

function activateTab(id) {
  const tab = tabs.find((t) => t.id === id);
  if (!tab) return;
  activeTabId = id;
  for (const t of tabs) {
    if (t.view) t.view.setVisible(t.id === id);
  }
  layoutViews();
  sendTabs();
}

function closeTab(id) {
  const idx = tabs.findIndex((t) => t.id === id);
  if (idx === -1) return;
  const [tab] = tabs.splice(idx, 1);
  if (tab.view) {
    win.contentView.removeChildView(tab.view);
    tab.view.webContents.close();
  }
  if (activeTabId === id) {
    const next = tabs[Math.min(idx, tabs.length - 1)];
    if (next) activateTab(next.id);
    else { activeTabId = null; createTab(null); }
  }
  sendTabs();
}

function cycleTab(dir) {
  if (!tabs.length) return;
  const idx = tabs.findIndex((t) => t.id === activeTabId);
  const next = tabs[(idx + dir + tabs.length) % tabs.length];
  activateTab(next.id);
}

// Keep browser shortcuts available when a webContentsView has keyboard focus.
function attachShortcuts(wc) {
  wc.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const ctrl = input.control || input.meta;
    const key = String(input.key || '').toLowerCase();
    const act = (fn) => { event.preventDefault(); fn(); };
    if (ctrl && key === 't') act(() => createTab(null));
    else if (ctrl && key === 'w') act(() => closeTab(activeTabId));
    else if (ctrl && key === 'r') act(() => wc.reload());
    else if (ctrl && key === 'l') act(() => win && win.webContents.send('focus-address'));
    else if (ctrl && key === 'h') act(() => win && win.webContents.send('open-panel', 'history'));
    else if (ctrl && key === 'j') act(() => win && win.webContents.send('open-panel', 'downloads'));
    else if (ctrl && key === 'd') act(() => win && win.webContents.send('toggle-bookmark'));
    else if (input.alt && key === 'arrowleft') act(() => wc.goBack());
    else if (input.alt && key === 'arrowright') act(() => wc.goForward());
    else if (ctrl && key === 'tab') act(() => cycleTab(input.shift ? -1 : 1));
    else if (ctrl && /^[1-9]$/.test(key)) {
      const tab = tabs[Number(key) - 1];
      if (tab) act(() => activateTab(tab.id));
    }
  });
}

function showContextMenu(params, wc) {
  const menu = new Menu();
  const add = (item) => menu.append(new MenuItem(item));
  if (params.linkURL) {
    add({ label: 'Открыть ссылку в новой вкладке', click: () => createTab(params.linkURL) });
    add({ label: 'Копировать адрес ссылки', click: () => clipboard.writeText(params.linkURL) });
    add({ type: 'separator' });
  }
  if (params.mediaType === 'image' && params.srcURL) {
    add({ label: 'Открыть изображение в новой вкладке', click: () => createTab(params.srcURL) });
    add({ type: 'separator' });
  }
  add({ label: 'Назад', enabled: wc.canGoBack(), click: () => wc.goBack() });
  add({ label: 'Вперёд', enabled: wc.canGoForward(), click: () => wc.goForward() });
  add({ label: 'Обновить', click: () => wc.reload() });
  add({ type: 'separator' });
  if (params.isEditable) {
    add({ label: 'Вырезать', role: 'cut' });
    add({ label: 'Копировать', role: 'copy' });
    add({ label: 'Вставить', role: 'paste' });
    add({ label: 'Выбрать всё', role: 'selectAll' });
  } else if (params.selectionText) {
    add({ label: 'Копировать', role: 'copy' });
    add({ label: 'Выбрать всё', role: 'selectAll' });
  } else {
    add({ label: 'Выбрать всё', role: 'selectAll' });
  }
  add({ type: 'separator' });
  add({ label: 'Показать код элемента', click: () => wc.openDevTools({ mode: 'detach' }) });
  menu.popup({ window: win });
}

/* ------------------------------------------------------------------ */
/* Downloads                                                           */
/* ------------------------------------------------------------------ */
const restoredDownloads = loadJSON('downloads.json', []);
const downloads = new Map((Array.isArray(restoredDownloads) ? restoredDownloads : [])
  .filter((item) => item && typeof item.id === 'string' && typeof item.path === 'string')
  .map((item) => [item.id, { ...item, state: item.state === 'progressing' ? 'interrupted' : item.state }]));
let downloadsSaveTimer = null;
function persistDownloads() {
  clearTimeout(downloadsSaveTimer);
  downloadsSaveTimer = setTimeout(() => {
    const recent = [...downloads.values()].sort((a, b) => b.startTime - a.startTime).slice(0, 200);
    saveJSON('downloads.json', recent);
  }, 350);
}
function sendDownloads() {
  const list = [...downloads.values()].sort((a, b) => b.startTime - a.startTime);
  if (win) win.webContents.send('downloads-updated', list);
  persistDownloads();
}
function installDownloadHandler() {
  browserSession.on('will-download', (_event, item) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const filename = path.basename(item.getFilename());
    const downloadDir = app.getPath('downloads');
    const parsed = path.parse(filename);
    let savePath = path.join(downloadDir, filename);
    let suffix = 1;
    while (fs.existsSync(savePath)) {
      savePath = path.join(downloadDir, `${parsed.name} (${suffix++})${parsed.ext}`);
    }
    item.setSavePath(savePath);
    const record = {
      id, filename, path: savePath,
      received: 0, total: item.getTotalBytes() || 0,
      state: 'progressing', startTime: Date.now(),
    };
    downloads.set(id, record);
    sendDownloads();
    item.on('updated', () => {
      record.received = item.getReceivedBytes();
      record.total = item.getTotalBytes() || record.total;
      sendDownloads();
    });
    item.on('done', (_e, state) => {
      record.state = state; // 'completed' | 'cancelled' | 'interrupted'
      record.received = item.getReceivedBytes();
      record.total = item.getTotalBytes() || record.total;
      sendDownloads();
    });
  });
}

/* ------------------------------------------------------------------ */
/* IPC                                                                 */
/* ------------------------------------------------------------------ */
ipcMain.handle('window:minimize', () => win.minimize());
ipcMain.handle('window:toggle-maximize', () => (win.isMaximized() ? win.unmaximize() : win.maximize()));
ipcMain.handle('window:close', () => win.close());
ipcMain.handle('window:is-maximized', () => win.isMaximized());
ipcMain.handle('layout:set', (_e, h) => { headerHeight = Math.round(h) || headerHeight; layoutViews(); });

ipcMain.handle('tab:new', (_e, url) => createTab(url || null));
ipcMain.handle('tab:close', (_e, id) => closeTab(id));
ipcMain.handle('tab:activate', (_e, id) => activateTab(id));

ipcMain.handle('nav:back', () => { const t = activeTab(); if (t && t.view) t.view.webContents.goBack(); });
ipcMain.handle('nav:forward', () => { const t = activeTab(); if (t && t.view) t.view.webContents.goForward(); });
ipcMain.handle('nav:reload', () => { const t = activeTab(); if (t && t.view) t.view.webContents.reload(); });
ipcMain.handle('nav:stop', () => { const t = activeTab(); if (t && t.view) t.view.webContents.stop(); });
ipcMain.handle('nav:home', () => {
  const t = activeTab();
  if (t && t.view) { win.contentView.removeChildView(t.view); t.view.webContents.close(); }
  if (t) { t.view = null; t.isNewTab = true; t.url = ''; t.title = 'Новая вкладка'; t.favicon = ''; }
  activateTab(t ? t.id : activeTabId);
  sendTabs();
});
ipcMain.handle('nav:go', (_e, input) => {
  const url = resolveInput(input);
  if (!url) return;
  const t = activeTab();
  if (!t) { createTab(url); return; }
  if (t.isNewTab) {
    attachView(t, url);
    activateTab(t.id); // makes the fresh view visible + laid out
    sendTabs();
    return;
  }
  t.view.webContents.loadURL(url);
});

ipcMain.handle('history:get', () => getHistory());
ipcMain.handle('history:search', (_e, q) => searchHistory(q));
ipcMain.handle('history:clear', () => { historyMap = {}; persistHistory(); });
ipcMain.handle('history:remove', (_e, url) => { delete historyMap[url]; persistHistory(); });

ipcMain.handle('downloads:get', () => [...downloads.values()].sort((a, b) => b.startTime - a.startTime));
ipcMain.handle('downloads:open', (_e, id) => { const r = downloads.get(id); if (r) shell.openPath(r.path); });
ipcMain.handle('downloads:folder', (_e, id) => { const r = downloads.get(id); if (r) shell.showItemInFolder(r.path); });
ipcMain.handle('downloads:clear', () => { downloads.clear(); sendDownloads(); });

ipcMain.handle('bookmarks:get', () => bookmarks);
ipcMain.handle('bookmarks:add', (_e, url, title) => {
  if (!bookmarks.some((b) => b.url === url)) {
    bookmarks.push({ url, title: title || url, time: Date.now() });
    saveJSON('bookmarks.json', bookmarks);
  }
  return bookmarks;
});
ipcMain.handle('bookmarks:remove', (_e, url) => {
  bookmarks = bookmarks.filter((b) => b.url !== url);
  saveJSON('bookmarks.json', bookmarks);
  return bookmarks;
});

ipcMain.handle('settings:get', () => settings);
ipcMain.handle('settings:set', (_e, partial) => {
  if (partial && typeof partial === 'object') {
    if (['p3', 'p4', 'p5'].includes(partial.theme)) settings.theme = partial.theme;
    if (Object.prototype.hasOwnProperty.call(SEARCH_ENGINES, partial.searchEngine)) {
      settings.searchEngine = partial.searchEngine;
    }
  }
  saveJSON('settings.json', settings);
  if (win) win.webContents.send('settings-updated', settings);
  return settings;
});

ipcMain.handle('view:set-visible', (_e, visible) => {
  const t = activeTab();
  if (t && t.view) t.view.setVisible(!!visible);
});

/* ------------------------------------------------------------------ */
/* App lifecycle                                                       */
/* ------------------------------------------------------------------ */
function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    frame: false,
    backgroundColor: '#050b18',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  Menu.setApplicationMenu(null);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.webContents.on('did-finish-load', () => {
    sendTabs();
    sendDownloads();
    win.webContents.send('settings-updated', settings);
    win.webContents.send('window-state', win.isMaximized());
  });
  win.on('resize', layoutViews);
  win.on('maximize', () => {
    layoutViews();
    if (win) win.webContents.send('window-state', true);
  });
  win.on('unmaximize', () => {
    layoutViews();
    if (win) win.webContents.send('window-state', false);
  });
  win.on('closed', () => {
    const oldTabs = tabs.splice(0);
    activeTabId = null;
    win = null;
    for (const tab of oldTabs) {
      if (tab.view && !tab.view.webContents.isDestroyed()) tab.view.webContents.close();
    }
  });
}

app.on('before-quit', () => {
  clearTimeout(historySaveTimer);
  saveJSON('history.json', historyMap);
  clearTimeout(downloadsSaveTimer);
  saveJSON('downloads.json', [...downloads.values()].sort((a, b) => b.startTime - a.startTime).slice(0, 200));
});

app.whenReady().then(() => {
  browserSession = session.fromPartition('persist:stw');
  installDownloadHandler();
  createWindow();
  createTab(null); // start page
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
      if (!tabs.length) createTab(null);
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
