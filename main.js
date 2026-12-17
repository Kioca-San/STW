'use strict';

/** STW — Chromium browser shell. Remote sites live in isolated WebContentsViews. */
const {
  app, BrowserWindow, WebContentsView, ipcMain, session, shell,
  Menu, MenuItem, clipboard, dialog,
} = require('electron');
const fs = require('node:fs');
const path = require('node:path');

app.setName('STW');

const SEARCH_ENGINES = {
  yandex: 'https://yandex.ru/search/?text=',
  google: 'https://www.google.com/search?q=',
  duckduckgo: 'https://duckduckgo.com/?q=',
  bing: 'https://www.bing.com/search?q=',
};
const DEFAULT_SETTINGS = Object.freeze({
  theme: 'p3',
  searchEngine: 'yandex',
  downloadPath: '',
  askDownloadLocation: false,
  restoreSession: false,
  doNotTrack: true,
  reduceMotion: false,
  zoomFactor: 1,
});
const THEMES = new Set(['p3', 'p4', 'p5']);
const HISTORY_CAP = 5000;
const SESSION_TAB_CAP = 30;
const HEADER_HEIGHT = 66;

const userDataDir = app.getPath('userData');
function loadJSON(filename, fallback) {
  try { return JSON.parse(fs.readFileSync(path.join(userDataDir, filename), 'utf8')); }
  catch { return fallback; }
}
function saveJSON(filename, value) {
  try {
    fs.mkdirSync(userDataDir, { recursive: true });
    fs.writeFileSync(path.join(userDataDir, filename), JSON.stringify(value));
  } catch (error) {
    console.error(`[STW] Could not save ${filename}:`, error.message);
  }
}
function clamp(value, min, max) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : min;
}
function isHTTPURL(value) {
  try { return ['http:', 'https:'].includes(new URL(value).protocol); }
  catch { return false; }
}
function normalizeSettings(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  return {
    theme: THEMES.has(input.theme) ? input.theme : DEFAULT_SETTINGS.theme,
    searchEngine: Object.hasOwn(SEARCH_ENGINES, input.searchEngine) ? input.searchEngine : DEFAULT_SETTINGS.searchEngine,
    downloadPath: typeof input.downloadPath === 'string' ? input.downloadPath : '',
    askDownloadLocation: Boolean(input.askDownloadLocation),
    restoreSession: Boolean(input.restoreSession),
    doNotTrack: input.doNotTrack !== false,
    reduceMotion: Boolean(input.reduceMotion),
    zoomFactor: clamp(input.zoomFactor ?? 1, 0.5, 2),
  };
}

let settings = normalizeSettings(loadJSON('settings.json', {}));
const savedBookmarks = loadJSON('bookmarks.json', []);
let bookmarks = Array.isArray(savedBookmarks)
  ? savedBookmarks.filter((entry) => entry && isHTTPURL(entry.url))
  : [];
const savedHistory = loadJSON('history.json', {});
let historyMap = savedHistory && typeof savedHistory === 'object' && !Array.isArray(savedHistory)
  ? Object.fromEntries(Object.entries(savedHistory).filter(([, entry]) => entry && isHTTPURL(entry.url)))
  : {};

let historySaveTimer = null;
let downloadsSaveTimer = null;
function persistHistory() {
  clearTimeout(historySaveTimer);
  historySaveTimer = setTimeout(() => saveJSON('history.json', historyMap), 250);
}
function recordHistory(url, title, countVisit = true) {
  if (!isHTTPURL(url)) return;
  const previous = historyMap[url];
  historyMap[url] = {
    url,
    title: title || previous?.title || url,
    time: countVisit || !previous ? Date.now() : previous.time,
    visits: (previous?.visits || 0) + (countVisit || !previous ? 1 : 0),
  };
  const keys = Object.keys(historyMap);
  if (keys.length > HISTORY_CAP) {
    keys.sort((a, b) => historyMap[a].time - historyMap[b].time);
    keys.slice(0, keys.length - HISTORY_CAP).forEach((key) => delete historyMap[key]);
  }
  persistHistory();
}
function getHistory() {
  return Object.values(historyMap).sort((a, b) => b.time - a.time);
}
function searchHistory(query, limit = 8) {
  const q = String(query || '').toLocaleLowerCase();
  return getHistory()
    .filter((entry) => !q || String(entry.url).toLocaleLowerCase().includes(q) || String(entry.title).toLocaleLowerCase().includes(q))
    .slice(0, limit);
}

/* ------------------------------------------------------------------ */
/* Window and native Chromium tabs                                     */
/* ------------------------------------------------------------------ */
let win = null;
let browserSession = null;
let headerHeight = HEADER_HEIGHT;
let sidePanelWidth = 0;
let activeTabId = null;
let nextTabId = 1;
const tabs = [];
const downloadItems = new Map();

function activeTab() { return tabs.find((tab) => tab.id === activeTabId) || null; }
function serializeTabs() {
  return {
    tabs: tabs.map((tab) => ({
      id: tab.id, url: tab.url, title: tab.title, favicon: tab.favicon,
      loading: tab.loading, canGoBack: tab.canGoBack, canGoForward: tab.canGoForward,
      isNewTab: tab.isNewTab, hasError: Boolean(tab.failedURL),
    })),
    activeTabId,
  };
}
function sendTabs() {
  if (win && !win.isDestroyed()) win.webContents.send('tabs-updated', serializeTabs());
}
function layoutViews() {
  if (!win || win.isDestroyed()) return;
  const { width, height } = win.getContentBounds();
  const tab = activeTab();
  if (tab?.view) {
    const contentWidth = Math.max(0, width - sidePanelWidth);
    tab.view.setBounds({
      x: 0,
      y: headerHeight,
      width: contentWidth,
      height: Math.max(0, height - headerHeight),
    });
  }
}
function persistSession() {
  const urls = settings.restoreSession
    ? tabs.map((tab) => tab.failedURL || tab.url).filter(isHTTPURL).slice(-SESSION_TAB_CAP)
    : [];
  saveJSON('session-tabs.json', urls);
}
function sendSettings() {
  saveJSON('settings.json', settings);
  if (win && !win.isDestroyed()) win.webContents.send('settings-updated', settings);
}

function resolveInput(input) {
  const value = String(input || '').trim();
  if (!value) return null;
  if (/^https?:\/\//i.test(value)) {
    try { return new URL(value).href; } catch { return null; }
  }
  // Treat a domain, localhost, or an IP with an optional port/path as a URL.
  const looksLikeHost = !/\s/.test(value) && (
    /^(localhost|(?:[\w-]+\.)+[a-z\p{L}]{2,}|(?:\d{1,3}\.){3}\d{1,3})(?::\d+)?(?:[/?#]\S*)?$/iu.test(value)
  );
  if (looksLikeHost) {
    try { return new URL(`https://${value}`).href; } catch { /* fall through to search */ }
  }
  const engine = SEARCH_ENGINES[settings.searchEngine] || SEARCH_ENGINES.yandex;
  return engine + encodeURIComponent(value);
}

function escapeHTML(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]);
}
function errorAdvice(code) {
  const value = String(code || '').toUpperCase();
  if (value.includes('NAME_NOT_RESOLVED')) return 'Проверь DNS или подключение к интернету: браузер не смог найти адрес сайта.';
  if (value.includes('TIMED_OUT')) return 'Сайт не ответил вовремя. Проверь интернет, VPN или настройки системного прокси.';
  if (value.includes('CONNECTION_REFUSED')) return 'Сайт отклонил соединение. Проверь адрес и попробуй открыть его позже.';
  if (value.includes('CERT') || value.includes('SSL')) return 'Не удалось проверить TLS-сертификат. Проверь дату и время компьютера. STW не отключает проверку сертификатов.';
  if (value.includes('INTERNET_DISCONNECTED')) return 'Устройство сообщает, что нет подключения к интернету.';
  if (value.includes('BLOCKED_BY_CLIENT')) return 'Запрос заблокирован настройками сайта, антивирусом или сетевым фильтром.';
  return 'Проверь подключение, системный прокси/VPN и адрес. Подробный код ошибки показан ниже.';
}
function errorPageHTML(url, code, description) {
  const safeURL = escapeHTML(url);
  const safeCode = escapeHTML(code || 'NETWORK_ERROR');
  const safeDescription = escapeHTML(description || 'Не удалось установить соединение');
  const theme = settings.theme;
  const palette = theme === 'p4'
    ? { bg: '#fff0a0', fg: '#181304', accent: '#111111', secondary: '#edc900' }
    : theme === 'p5'
      ? { bg: '#160708', fg: '#ffffff', accent: '#e60012', secondary: '#f4f4f4' }
      : { bg: '#06152b', fg: '#ecf7ff', accent: '#32ccff', secondary: '#153565' };
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>STW — ошибка соединения</title><style>
  *{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:28px;background:${palette.bg};color:${palette.fg};font:16px/1.6 'Segoe UI',Arial,sans-serif}
  main{width:min(650px,100%);padding:clamp(24px,5vw,52px);border:1px solid ${palette.secondary};background:linear-gradient(135deg,${palette.secondary}77,transparent 75%);box-shadow:0 24px 80px #0005}
  .logo{font-size:13px;letter-spacing:.35em;color:${palette.accent};font-weight:800}h1{font-size:clamp(28px,5vw,42px);line-height:1.05;margin:22px 0 14px;letter-spacing:.02em}
  p{color:inherit;opacity:.82}code{display:block;overflow-wrap:anywhere;color:${palette.accent};font-size:13px;padding:12px;background:#0002;margin:16px 0}
  .url{font-size:13px;overflow-wrap:anywhere;opacity:.72}.actions{display:flex;gap:12px;flex-wrap:wrap;margin-top:26px}
  a{display:inline-block;padding:11px 18px;background:${palette.accent};color:${theme === 'p3' ? '#03101f' : '#fff'};font-weight:800;text-decoration:none;letter-spacing:.06em}
  .hint{font-size:13px;opacity:.62;margin-top:26px} </style></head>
  <body><main><div class="logo">STW / CONNECTION LOG</div><h1>Не удалось открыть страницу</h1>
  <p>${escapeHTML(errorAdvice(`${code || ''} ${description || ''}`))}</p><p class="url">${safeURL}</p>
  <code>${safeCode}${description ? ` — ${safeDescription}` : ''}</code>
  <div class="actions"><a href="${safeURL}">ПОВТОРИТЬ ПОПЫТКУ</a></div>
  <p class="hint">Если не открывается ни один сайт — проверь подключение компьютера, системный прокси или VPN. Ошибки сертификата STW намеренно не обходит.</p>
  </main></body></html>`;
}

function showLoadError(tab, url, code, description) {
  if (!tab || !tab.view || tab.view.webContents.isDestroyed()) return;
  if (tab.handlingErrorFor === url) return;
  tab.handlingErrorFor = url;
  tab.failedURL = url;
  tab.url = url;
  tab.title = 'Не удалось открыть страницу';
  tab.loading = false;
  tab.errorCode = String(code || 'NETWORK_ERROR');
  tab.errorDescription = String(description || '');
  tab.isNewTab = false;
  tab.showingErrorPage = true;
  sendTabs();
  const html = errorPageHTML(url, tab.errorCode, tab.errorDescription);
  tab.view.webContents.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`).catch((error) => {
    console.error('[STW] Could not show navigation error:', error.message);
  });
}

function applyBrowserUserAgent(webContents) {
  // Some services reject Electron's default UA. Keep Chromium's real version,
  // but do not advertise the app shell; TLS and web security stay enabled.
  const current = app.userAgentFallback || webContents.getUserAgent();
  const browserLike = String(current)
    .replace(/\sElectron\/[^\s]+/gi, '')
    .replace(/\sSTW\/[^\s]+/gi, '')
    .trim();
  if (browserLike) webContents.setUserAgent(browserLike, 'ru-RU,ru,en-US,en;q=0.9');
}

function attachShortcuts(webContents) {
  webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const ctrl = input.control || input.meta;
    const key = String(input.key || '').toLowerCase();
    const act = (callback) => { event.preventDefault(); callback(); };
    if (ctrl && key === 't') act(() => createTab(null));
    else if (ctrl && key === 'w') act(() => closeTab(activeTabId));
    else if (ctrl && key === 'r') act(() => reloadActiveTab());
    else if (ctrl && key === 'l') act(() => win?.webContents.send('focus-address'));
    else if (ctrl && key === 'h') act(() => win?.webContents.send('open-panel', 'history'));
    else if (ctrl && key === 'j') act(() => win?.webContents.send('open-panel', 'downloads'));
    else if (ctrl && key === 'd') act(() => win?.webContents.send('toggle-bookmark'));
    else if (ctrl && key === ',') act(() => win?.webContents.send('open-panel', 'settings'));
    else if (ctrl && key === 'f') act(() => win?.webContents.send('open-find'));
    else if (input.alt && key === 'arrowleft') act(() => webContents.goBack());
    else if (input.alt && key === 'arrowright') act(() => webContents.goForward());
    else if (ctrl && key === 'tab') act(() => cycleTab(input.shift ? -1 : 1));
    else if (ctrl && key === '0') act(() => updateZoom(1));
    else if (ctrl && (key === '+' || key === '=')) act(() => updateZoom(clamp(settings.zoomFactor + 0.1, 0.5, 2)));
    else if (ctrl && key === '-') act(() => updateZoom(clamp(settings.zoomFactor - 0.1, 0.5, 2)));
    else if (ctrl && /^[1-9]$/.test(key)) {
      const tab = tabs[Number(key) - 1];
      if (tab) act(() => activateTab(tab.id));
    }
  });
}

function showContextMenu(params, webContents) {
  const menu = new Menu();
  const add = (item) => menu.append(new MenuItem(item));
  if (params.linkURL && isHTTPURL(params.linkURL)) {
    add({ label: 'Открыть ссылку в новой вкладке', click: () => createTab(params.linkURL) });
    add({ label: 'Копировать адрес ссылки', click: () => clipboard.writeText(params.linkURL) });
    add({ type: 'separator' });
  }
  if (params.mediaType === 'image' && params.srcURL && isHTTPURL(params.srcURL)) {
    add({ label: 'Открыть изображение в новой вкладке', click: () => createTab(params.srcURL) });
    add({ type: 'separator' });
  }
  add({ label: 'Назад', enabled: webContents.canGoBack(), click: () => webContents.goBack() });
  add({ label: 'Вперёд', enabled: webContents.canGoForward(), click: () => webContents.goForward() });
  add({ label: 'Обновить', click: () => webContents.reload() });
  add({ label: 'Найти на странице', accelerator: 'Ctrl+F', click: () => win?.webContents.send('open-find') });
  add({ type: 'separator' });
  if (params.isEditable) {
    add({ label: 'Вырезать', role: 'cut' });
    add({ label: 'Копировать', role: 'copy' });
    add({ label: 'Вставить', role: 'paste' });
    add({ label: 'Выбрать всё', role: 'selectAll' });
  } else if (params.selectionText) {
    add({ label: 'Копировать', role: 'copy' });
    add({ label: 'Выбрать всё', role: 'selectAll' });
  }
  add({ type: 'separator' });
  add({ label: 'Показать код элемента', click: () => webContents.openDevTools({ mode: 'detach' }) });
  menu.popup({ window: win });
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
  const webContents = view.webContents;
  applyBrowserUserAgent(webContents);
  webContents.setZoomFactor(settings.zoomFactor);

  webContents.on('did-start-loading', () => {
    tab.loading = true;
    if (!tab.showingErrorPage) {
      tab.failedURL = null;
      tab.handlingErrorFor = null;
    }
    sendTabs();
  });
  webContents.on('did-stop-loading', () => {
    tab.loading = false;
    tab.canGoBack = webContents.canGoBack();
    tab.canGoForward = webContents.canGoForward();
    sendTabs();
  });
  const onNavigation = () => {
    const currentURL = webContents.getURL();
    if (!isHTTPURL(currentURL)) return;
    if (tab.url !== currentURL) tab.favicon = '';
    tab.url = currentURL;
    tab.title = webContents.getTitle() || currentURL;
    tab.canGoBack = webContents.canGoBack();
    tab.canGoForward = webContents.canGoForward();
    tab.failedURL = null;
    tab.errorCode = null;
    tab.errorDescription = null;
    tab.handlingErrorFor = null;
    tab.showingErrorPage = false;
    recordHistory(tab.url, tab.title);
    persistSession();
    sendTabs();
  };
  webContents.on('did-navigate', onNavigation);
  webContents.on('did-navigate-in-page', onNavigation);
  webContents.on('page-title-updated', (_event, title) => {
    if (tab.showingErrorPage || !isHTTPURL(webContents.getURL())) return;
    tab.title = title || tab.url;
    recordHistory(tab.url, title, false);
    sendTabs();
  });
  webContents.on('page-favicon-updated', (_event, favicons) => {
    const icon = favicons?.[0];
    if (typeof icon === 'string' && /^(https?:|data:image\/)/i.test(icon)) {
      tab.favicon = icon;
      sendTabs();
    }
  });
  webContents.on('did-fail-load', (_event, code, description, failedURL, isMainFrame) => {
    if (isMainFrame && code !== -3 && !String(failedURL).startsWith('data:')) {
      showLoadError(tab, failedURL || url, code, description);
    }
  });
  webContents.on('render-process-gone', (_event, details) => {
    showLoadError(tab, tab.url || url, details?.reason || 'RENDERER_GONE', 'Вкладка неожиданно завершила работу. Попробуй загрузить страницу ещё раз.');
  });
  webContents.on('will-navigate', (event, targetURL) => {
    let protocol = '';
    try { protocol = new URL(targetURL).protocol; } catch { /* reject malformed destinations */ }
    if (['http:', 'https:', 'blob:'].includes(protocol)) return;
    event.preventDefault();
    if (protocol === 'mailto:' || protocol === 'tel:') shell.openExternal(targetURL);
  });
  webContents.setWindowOpenHandler(({ url: targetURL }) => {
    if (isHTTPURL(targetURL)) createTab(targetURL);
    else if (/^(mailto|tel):/i.test(targetURL)) shell.openExternal(targetURL);
    return { action: 'deny' };
  });
  webContents.on('context-menu', (_event, params) => showContextMenu(params, webContents));
  webContents.on('found-in-page', (_event, result) => {
    if (win && !win.isDestroyed()) win.webContents.send('find-result', {
      activeMatchOrdinal: result.activeMatchOrdinal,
      matches: result.matches,
      finalUpdate: result.finalUpdate,
    });
  });
  attachShortcuts(webContents);

  win.contentView.addChildView(view);
  view.setVisible(false);
  webContents.loadURL(url).catch((error) => {
    showLoadError(tab, url, error.code || 'LOAD_FAILED', error.message);
  });
}

function loadTabURL(tab, url) {
  if (!tab || !isHTTPURL(url)) return;
  if (!tab.view) {
    attachView(tab, url);
  } else {
    tab.url = url;
    tab.title = 'Загрузка…';
    tab.loading = true;
    tab.failedURL = null;
    tab.showingErrorPage = false;
    tab.handlingErrorFor = null;
    tab.view.webContents.loadURL(url).catch((error) => {
      showLoadError(tab, url, error.code || 'LOAD_FAILED', error.message);
    });
  }
  activateTab(tab.id);
  sendTabs();
}

function createTab(url = null, { activate = true } = {}) {
  if (url && !isHTTPURL(url)) return null;
  const tab = {
    id: nextTabId++, view: null, url: url || '', title: 'Новая вкладка', favicon: '',
    loading: false, canGoBack: false, canGoForward: false, isNewTab: !url,
    failedURL: null, errorCode: null, errorDescription: null, showingErrorPage: false,
  };
  tabs.push(tab);
  if (url) attachView(tab, url);
  if (activate) activateTab(tab.id);
  sendTabs();
  persistSession();
  return tab;
}
function activateTab(id) {
  const tab = tabs.find((entry) => entry.id === Number(id));
  if (!tab) return;
  activeTabId = tab.id;
  tabs.forEach((entry) => { if (entry.view) entry.view.setVisible(entry.id === tab.id); });
  layoutViews();
  sendTabs();
}
function closeTab(id) {
  const index = tabs.findIndex((tab) => tab.id === Number(id));
  if (index < 0) return;
  const [tab] = tabs.splice(index, 1);
  if (tab.view) {
    if (win && !win.isDestroyed()) win.contentView.removeChildView(tab.view);
    if (!tab.view.webContents.isDestroyed()) tab.view.webContents.close();
  }
  if (activeTabId === Number(id)) {
    const next = tabs[Math.min(index, tabs.length - 1)];
    if (next) activateTab(next.id);
    else {
      activeTabId = null;
      createTab(null);
    }
  }
  persistSession();
  sendTabs();
}
function cycleTab(direction) {
  if (!tabs.length) return;
  const index = tabs.findIndex((tab) => tab.id === activeTabId);
  activateTab(tabs[(index + direction + tabs.length) % tabs.length].id);
}
function reloadActiveTab() {
  const tab = activeTab();
  if (!tab?.view) return;
  if (tab.failedURL) loadTabURL(tab, tab.failedURL);
  else tab.view.webContents.reload();
}
function updateZoom(value) {
  settings.zoomFactor = clamp(value, 0.5, 2);
  tabs.forEach((tab) => {
    if (tab.view && !tab.view.webContents.isDestroyed()) tab.view.webContents.setZoomFactor(settings.zoomFactor);
  });
  sendSettings();
}

/* ------------------------------------------------------------------ */
/* Downloads                                                           */
/* ------------------------------------------------------------------ */
const restoredDownloads = loadJSON('downloads.json', []);
const downloads = new Map((Array.isArray(restoredDownloads) ? restoredDownloads : [])
  .filter((entry) => entry && typeof entry.id === 'string' && typeof entry.path === 'string')
  .map((entry) => [entry.id, { ...entry, state: entry.state === 'progressing' ? 'interrupted' : entry.state }]));
function persistDownloads() {
  clearTimeout(downloadsSaveTimer);
  downloadsSaveTimer = setTimeout(() => {
    saveJSON('downloads.json', [...downloads.values()].sort((a, b) => b.startTime - a.startTime).slice(0, 200));
  }, 300);
}
function sendDownloads() {
  const list = [...downloads.values()].sort((a, b) => b.startTime - a.startTime);
  if (win && !win.isDestroyed()) win.webContents.send('downloads-updated', list);
  persistDownloads();
}
function uniqueDownloadPath(directory, filename) {
  const safeName = path.basename(filename || 'download');
  const parsed = path.parse(safeName);
  let candidate = path.join(directory, safeName);
  let index = 1;
  while (fs.existsSync(candidate)) candidate = path.join(directory, `${parsed.name} (${index++})${parsed.ext}`);
  return candidate;
}
function installDownloadHandler() {
  browserSession.on('will-download', (_event, item) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const filename = path.basename(item.getFilename());
    const directory = settings.downloadPath || app.getPath('downloads');
    let savePath = '';
    if (settings.askDownloadLocation) {
      item.setSaveDialogOptions({
        defaultPath: path.join(directory, filename),
        buttonLabel: 'Сохранить',
        title: 'Сохранить файл',
      });
    } else {
      savePath = uniqueDownloadPath(directory, filename);
      item.setSavePath(savePath);
    }
    const record = {
      id, filename, path: savePath, received: 0, total: item.getTotalBytes() || 0,
      state: 'progressing', startTime: Date.now(),
    };
    downloads.set(id, record);
    downloadItems.set(id, item);
    sendDownloads();
    item.on('updated', () => {
      record.received = item.getReceivedBytes();
      record.total = item.getTotalBytes() || record.total;
      if (item.getSavePath()) record.path = item.getSavePath();
      sendDownloads();
    });
    item.on('done', (_event, state) => {
      record.state = state;
      record.received = item.getReceivedBytes();
      record.total = item.getTotalBytes() || record.total;
      record.path = item.getSavePath() || record.path;
      if (record.path) record.filename = path.basename(record.path);
      downloadItems.delete(id);
      sendDownloads();
    });
  });
}

/* ------------------------------------------------------------------ */
/* IPC                                                                 */
/* ------------------------------------------------------------------ */
ipcMain.handle('window:minimize', () => win?.minimize());
ipcMain.handle('window:toggle-maximize', () => {
  if (!win) return false;
  if (win.isMaximized()) win.unmaximize(); else win.maximize();
  return win.isMaximized();
});
ipcMain.handle('window:close', () => win?.close());
ipcMain.handle('window:is-maximized', () => Boolean(win?.isMaximized()));
ipcMain.handle('layout:set', (_event, height) => {
  headerHeight = clamp(height, 40, 150);
  layoutViews();
});
ipcMain.handle('view:set-layout', (_event, visible, panelWidth) => {
  const bounds = win?.getContentBounds();
  sidePanelWidth = bounds && visible !== false
    ? clamp(panelWidth, 0, Math.max(0, bounds.width - 320))
    : 0;
  const tab = activeTab();
  if (tab?.view) tab.view.setVisible(visible !== false);
  layoutViews();
});

ipcMain.handle('tab:new', (_event, url) => createTab(url || null));
ipcMain.handle('tab:close', (_event, id) => closeTab(id));
ipcMain.handle('tab:activate', (_event, id) => activateTab(id));
ipcMain.handle('tab:close-others', (_event, id) => {
  const keep = tabs.find((tab) => tab.id === Number(id));
  if (!keep) return;
  for (const tab of [...tabs]) if (tab.id !== keep.id) closeTab(tab.id);
  activateTab(keep.id);
});
ipcMain.handle('nav:back', () => { const tab = activeTab(); if (tab?.view?.webContents.canGoBack()) tab.view.webContents.goBack(); });
ipcMain.handle('nav:forward', () => { const tab = activeTab(); if (tab?.view?.webContents.canGoForward()) tab.view.webContents.goForward(); });
ipcMain.handle('nav:reload', () => reloadActiveTab());
ipcMain.handle('nav:stop', () => { const tab = activeTab(); tab?.view?.webContents.stop(); });
ipcMain.handle('nav:home', () => {
  const tab = activeTab();
  if (!tab) return createTab(null);
  if (tab.view) {
    if (win && !win.isDestroyed()) win.contentView.removeChildView(tab.view);
    if (!tab.view.webContents.isDestroyed()) tab.view.webContents.close();
  }
  Object.assign(tab, {
    view: null, url: '', title: 'Новая вкладка', favicon: '', loading: false,
    canGoBack: false, canGoForward: false, isNewTab: true, failedURL: null,
    showingErrorPage: false, errorCode: null, errorDescription: null,
  });
  activateTab(tab.id);
  persistSession();
  sendTabs();
});
ipcMain.handle('nav:go', (_event, input) => {
  const url = resolveInput(input);
  if (!url) return;
  let tab = activeTab();
  if (!tab) tab = createTab(null);
  loadTabURL(tab, url);
});
ipcMain.handle('nav:find', (_event, query, options) => {
  const tab = activeTab();
  if (tab?.view && query) tab.view.webContents.findInPage(String(query), {
    forward: options?.forward !== false,
    findNext: Boolean(options?.findNext),
    matchCase: Boolean(options?.matchCase),
  });
});
ipcMain.handle('nav:stop-find', () => {
  const tab = activeTab();
  if (tab?.view) tab.view.webContents.stopFindInPage('clearSelection');
});
ipcMain.handle('nav:set-zoom', (_event, value) => updateZoom(value));
ipcMain.handle('history:get', () => getHistory());
ipcMain.handle('history:search', (_event, query) => searchHistory(query));
ipcMain.handle('history:clear', () => { historyMap = {}; persistHistory(); });
ipcMain.handle('history:remove', (_event, url) => { delete historyMap[url]; persistHistory(); });
ipcMain.handle('downloads:get', () => [...downloads.values()].sort((a, b) => b.startTime - a.startTime));
ipcMain.handle('downloads:open', (_event, id) => {
  const item = downloads.get(id);
  if (item?.path && item.state === 'completed') return shell.openPath(item.path);
  return '';
});
ipcMain.handle('downloads:folder', (_event, id) => {
  const item = downloads.get(id);
  if (item?.path) shell.showItemInFolder(item.path);
});
ipcMain.handle('downloads:cancel', (_event, id) => downloadItems.get(id)?.cancel());
ipcMain.handle('downloads:clear', () => {
  for (const [id, entry] of downloads) if (entry.state !== 'progressing') downloads.delete(id);
  sendDownloads();
});
ipcMain.handle('bookmarks:get', () => bookmarks);
ipcMain.handle('bookmarks:add', (_event, url, title) => {
  if (isHTTPURL(url) && !bookmarks.some((bookmark) => bookmark.url === url)) {
    bookmarks.push({ url, title: String(title || url).slice(0, 300), time: Date.now() });
    saveJSON('bookmarks.json', bookmarks);
  }
  return bookmarks;
});
ipcMain.handle('bookmarks:remove', (_event, url) => {
  bookmarks = bookmarks.filter((bookmark) => bookmark.url !== url);
  saveJSON('bookmarks.json', bookmarks);
  return bookmarks;
});
ipcMain.handle('settings:get', () => settings);
ipcMain.handle('settings:set', (_event, partial) => {
  if (!partial || typeof partial !== 'object') return settings;
  if (THEMES.has(partial.theme)) settings.theme = partial.theme;
  if (Object.hasOwn(SEARCH_ENGINES, partial.searchEngine)) settings.searchEngine = partial.searchEngine;
  for (const key of ['askDownloadLocation', 'restoreSession', 'doNotTrack', 'reduceMotion']) {
    if (typeof partial[key] === 'boolean') settings[key] = partial[key];
  }
  if (Object.hasOwn(partial, 'zoomFactor')) settings.zoomFactor = clamp(partial.zoomFactor, 0.5, 2);
  if (Object.hasOwn(partial, 'downloadPath') && typeof partial.downloadPath === 'string') settings.downloadPath = partial.downloadPath;
  tabs.forEach((tab) => {
    if (tab.view && !tab.view.webContents.isDestroyed()) tab.view.webContents.setZoomFactor(settings.zoomFactor);
  });
  sendSettings();
  persistSession();
  return settings;
});
ipcMain.handle('settings:choose-download-path', async () => {
  const result = await dialog.showOpenDialog(win, {
    title: 'Выбери папку для загрузок',
    defaultPath: settings.downloadPath || app.getPath('downloads'),
    properties: ['openDirectory', 'createDirectory'],
  });
  if (!result.canceled && result.filePaths[0]) {
    settings.downloadPath = result.filePaths[0];
    sendSettings();
  }
  return settings.downloadPath;
});
ipcMain.handle('settings:reset', () => {
  settings = { ...DEFAULT_SETTINGS };
  sendSettings();
  tabs.forEach((tab) => {
    if (tab.view && !tab.view.webContents.isDestroyed()) tab.view.webContents.setZoomFactor(settings.zoomFactor);
  });
  persistSession();
  return settings;
});
ipcMain.handle('privacy:clear-data', async () => {
  historyMap = {};
  persistHistory();
  await Promise.all([
    browserSession.clearCache(),
    browserSession.clearStorageData({
      storages: ['cookies', 'localstorage', 'indexdb', 'serviceworkers', 'cachestorage', 'websql', 'filesystem'],
    }),
    browserSession.clearAuthCache(),
  ]);
  return true;
});
/* ------------------------------------------------------------------ */
/* Startup / shutdown                                                   */
/* ------------------------------------------------------------------ */
function installPrivacyHeaders() {
  browserSession.webRequest.onBeforeSendHeaders(
    { urls: ['http://*/*', 'https://*/*'] },
    (details, callback) => {
      const requestHeaders = { ...details.requestHeaders };
      if (settings.doNotTrack) requestHeaders.DNT = '1';
      else delete requestHeaders.DNT;
      callback({ requestHeaders });
    },
  );
}
function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 820,
    minHeight: 560,
    frame: false,
    backgroundColor: '#07111f',
    autoHideMenuBar: true,
    title: 'STW',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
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
  win.on('maximize', () => { layoutViews(); win?.webContents.send('window-state', true); });
  win.on('unmaximize', () => { layoutViews(); win?.webContents.send('window-state', false); });
  win.on('close', persistSession);
  win.on('closed', () => {
    const oldTabs = tabs.splice(0);
    activeTabId = null;
    win = null;
    oldTabs.forEach((tab) => {
      if (tab.view && !tab.view.webContents.isDestroyed()) tab.view.webContents.close();
    });
  });
}
function openStartupTabs() {
  const previous = settings.restoreSession ? loadJSON('session-tabs.json', []) : [];
  const urls = Array.isArray(previous) ? previous.filter(isHTTPURL).slice(-SESSION_TAB_CAP) : [];
  if (!urls.length) {
    createTab(null);
    return;
  }
  urls.forEach((url) => createTab(url, { activate: false }));
  activateTab(tabs[tabs.length - 1].id);
}

app.on('before-quit', () => {
  clearTimeout(historySaveTimer);
  clearTimeout(downloadsSaveTimer);
  saveJSON('history.json', historyMap);
  saveJSON('downloads.json', [...downloads.values()].sort((a, b) => b.startTime - a.startTime).slice(0, 200));
  persistSession();
});

app.whenReady().then(() => {
  browserSession = session.fromPartition('persist:stw');
  installDownloadHandler();
  installPrivacyHeaders();
  createWindow();
  openStartupTabs();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
      if (!tabs.length) openStartupTabs();
    }
  });
});
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
