'use strict';

/** STW — Chromium browser shell. Remote sites live in isolated WebContentsViews. */
const {
  app, BrowserWindow, WebContentsView, ipcMain, session, shell,
  Menu, MenuItem, clipboard, dialog,
} = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

app.setName('STW');
// Electron's Chromium already ships with acceleration enabled by default. Keep
// QUIC off for DPI/proxy compatibility and allow media autoplay after page load.
app.commandLine.appendSwitch('disable-quic');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
if (process.platform === 'linux') {
  // VA-API is Linux-only; do not force it on Windows/macOS where it is unsupported.
  app.commandLine.appendSwitch('enable-features', 'VaapiVideoDecoder');
}
const CHROME_PLATFORM = process.platform === 'win32'
  ? (process.arch === 'arm64' ? 'Windows NT 10.0; Win64; ARM64' : 'Windows NT 10.0; Win64; x64')
  : process.platform === 'darwin' ? 'Macintosh; Intel Mac OS X 10_15_7'
    : `X11; Linux ${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}`;
const CHROME_USER_AGENT = `Mozilla/5.0 (${CHROME_PLATFORM}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome} Safari/537.36`;
try {
  const fallback = String(app.userAgentFallback || CHROME_USER_AGENT);
  app.userAgentFallback = fallback.replace(/Electron\/\S+\s/g, '').replace(/Electron\/\S+$/g, '').trim();
} catch (error) {
  console.warn('[STW] Could not update the fallback User-Agent:', error.message);
}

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
  tabPosition: 'right',
  autoHideSideTabs: true,
  adBlockEnabled: true,
  zapretEnabled: false,
  zapretPreset: 'youtube',
  zapretPath: '',
});
const TAB_POSITIONS = new Set(['top', 'bottom', 'left', 'right']);
const ZAPRET_PRESETS = new Set(['youtube', 'discord', 'all']);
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
    tabPosition: TAB_POSITIONS.has(input.tabPosition) ? input.tabPosition : DEFAULT_SETTINGS.tabPosition,
    autoHideSideTabs: input.autoHideSideTabs !== false,
    adBlockEnabled: input.adBlockEnabled !== false,
    zapretEnabled: Boolean(input.zapretEnabled),
    zapretPreset: ZAPRET_PRESETS.has(input.zapretPreset) ? input.zapretPreset : DEFAULT_SETTINGS.zapretPreset,
    zapretPath: typeof input.zapretPath === 'string' ? input.zapretPath : '',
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
let sidePanelPosition = 'right';
let viewsVisible = true;
let activeTabId = null;
let nextTabId = 1;
let splitViewEnabled = false;
let splitTabIds = [];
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
    splitView: splitViewEnabled,
    splitTabIds: [...splitTabIds],
  };
}
function sendTabs() {
  if (win && !win.isDestroyed()) win.webContents.send('tabs-updated', serializeTabs());
}
function layoutViews() {
  if (!win || win.isDestroyed()) return;
  const { width, height } = win.getContentBounds();
  const insetLeft = sidePanelPosition === 'left' ? sidePanelWidth : 0;
  const insetRight = sidePanelPosition === 'right' ? sidePanelWidth : 0;
  const insetTop = sidePanelPosition === 'top' ? sidePanelWidth : 0;
  const insetBottom = sidePanelPosition === 'bottom' ? sidePanelWidth : 0;
  const contentX = insetLeft;
  const contentY = headerHeight + insetTop;
  const contentWidth = Math.max(0, width - insetLeft - insetRight);
  const contentHeight = Math.max(0, height - headerHeight - insetTop - insetBottom);
  const visibleTabs = splitViewEnabled
    ? splitTabIds.map((id) => tabs.find((entry) => entry.id === id)).filter((entry) => entry?.view)
    : [activeTab()].filter((entry) => entry?.view);
  tabs.forEach((entry) => { if (entry.view) entry.view.setVisible(viewsVisible && visibleTabs.includes(entry)); });
  if (!viewsVisible) return;
  if (splitViewEnabled && visibleTabs.length === 2) {
    const gutter = 5;
    const paneWidth = Math.max(0, Math.floor((contentWidth - gutter) / 2));
    visibleTabs[0].view.setBounds({ x: contentX, y: contentY, width: paneWidth, height: contentHeight });
    visibleTabs[1].view.setBounds({ x: contentX + paneWidth + gutter, y: contentY, width: Math.max(0, contentWidth - paneWidth - gutter), height: contentHeight });
    return;
  }
  splitViewEnabled = false;
  splitTabIds = [];
  const tab = visibleTabs[0] || activeTab();
  if (tab?.view) tab.view.setBounds({ x: contentX, y: contentY, width: contentWidth, height: contentHeight });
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
    ? { bg: '#1a1a1a', fg: '#ffffff', accent: '#ffd400', secondary: '#383838' }
    : theme === 'p5'
      ? { bg: '#0d0d0d', fg: '#ffffff', accent: '#e60012', secondary: '#363636' }
      : { bg: '#061a40', fg: '#ffffff', accent: '#00e5ff', secondary: '#0077ff' };
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>STW — ошибка соединения</title><style>
  *{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:28px;background:${palette.bg};color:${palette.fg};font:16px/1.6 'Segoe UI',Arial,sans-serif}
  main{width:min(650px,100%);padding:clamp(24px,5vw,52px);border:1px solid ${palette.secondary};background:linear-gradient(135deg,${palette.secondary}77,transparent 75%);box-shadow:0 24px 80px #0005}
  .logo{font-size:13px;letter-spacing:.35em;color:${palette.accent};font-weight:800}h1{font-size:clamp(28px,5vw,42px);line-height:1.05;margin:22px 0 14px;letter-spacing:.02em}
  p{color:inherit;opacity:.82}code{display:block;overflow-wrap:anywhere;color:${palette.accent};font-size:13px;padding:12px;background:#0002;margin:16px 0}
  .url{font-size:13px;overflow-wrap:anywhere;opacity:.72}.actions{display:flex;gap:12px;flex-wrap:wrap;margin-top:26px}
  a{display:inline-block;padding:11px 18px;background:${palette.accent};color:${theme === 'p5' ? '#fff' : '#061a40'};font-weight:800;text-decoration:none;letter-spacing:.06em}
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
  // Report the exact Chromium version shipped with this Electron build, without
  // exposing Electron/STW tokens. Certificate checks and webSecurity stay on.
  webContents.setUserAgent(CHROME_USER_AGENT, 'ru-RU,ru,en-US,en;q=0.9');
}

const YOUTUBE_MEDIA_RECOVERY_SCRIPT = `(() => {
  if (window.__stwMediaRecoveryInstalled) return true;
  window.__stwMediaRecoveryInstalled = true;
  let recoveries = 0;
  let lastRecoveryAt = 0;
  let lastVideoId = '';
  const videoId = () => {
    try { return document.getElementById('movie_player')?.getVideoData?.()?.video_id || new URL(location.href).searchParams.get('v') || ''; }
    catch { return ''; }
  };
  const recover = () => {
    const player = document.getElementById('movie_player');
    const video = document.querySelector('video.html5-main-video, video');
    if (!player || !video) return;
    const id = videoId();
    const now = Date.now();
    if (id !== lastVideoId) { lastVideoId = id; recoveries = 0; lastRecoveryAt = 0; }
    if (!id || recoveries >= 2 || now - lastRecoveryAt < 30000) return;
    const errorNode = document.querySelector('.ytp-error, .ytp-error-content-wrap, #error-screen');
    const errorText = (errorNode?.innerText || '').trim();
    const videoError = video.error && [2, 3, 4].includes(video.error.code);
    if (!videoError && !/обновите\s+страницу|неизвестн(?:ая|ую)\s+ошибка|an error occurred|something went wrong|playback error|player-error/i.test(errorText)) return;
    const currentTime = Number.isFinite(video.currentTime) ? video.currentTime : 0;
    const wasPlaying = !video.paused && !video.ended;
    const volume = video.volume;
    const muted = video.muted;
    const playbackRate = video.playbackRate;
    recoveries += 1;
    lastRecoveryAt = now;
    try {
      // Recreate only the player stream, preserving the current page and playhead.
      if (typeof player.loadVideoById === 'function') {
        player.loadVideoById({ videoId: id, startSeconds: currentTime });
        window.setTimeout(() => {
          try {
            const currentPlayer = document.getElementById('movie_player');
            const currentVideo = document.querySelector('video.html5-main-video, video');
            if (typeof currentPlayer?.seekTo === 'function') currentPlayer.seekTo(currentTime, true);
            if (currentVideo) {
              currentVideo.volume = volume;
              currentVideo.muted = muted;
              currentVideo.playbackRate = playbackRate;
              if (wasPlaying) currentVideo.play().catch(() => {});
            }
          } catch (_) {}
        }, 1100);
      } else if (videoError && typeof video.load === 'function') {
        video.load();
        video.addEventListener('loadedmetadata', () => {
          try {
            video.currentTime = currentTime;
            video.volume = volume;
            video.muted = muted;
            video.playbackRate = playbackRate;
            if (wasPlaying) video.play().catch(() => {});
          } catch (_) {}
        }, { once: true });
      } else if (typeof player.seekTo === 'function') {
        player.seekTo(currentTime, true);
        if (wasPlaying) window.setTimeout(() => player.playVideo?.(), 600);
      }
    } catch (_) {}
  };
  document.addEventListener('error', (event) => {
    if (event.target instanceof HTMLVideoElement) window.setTimeout(recover, 900);
  }, true);
  let observerQueued = false;
  const observer = new MutationObserver(() => {
    if (observerQueued || !document.querySelector('.ytp-error, .ytp-error-content-wrap, #error-screen')) return;
    observerQueued = true;
    window.setTimeout(() => { recover(); observerQueued = false; }, 1200);
  });
  observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  window.addEventListener('yt-navigate-finish', () => { recoveries = 0; lastVideoId = videoId(); });
  return true;
})()`;

function installYouTubeMediaRecovery(webContents) {
  try {
    const url = new URL(webContents.getURL());
    if (!['youtube.com', 'www.youtube.com', 'm.youtube.com', 'www.youtube-nocookie.com', 'youtube-nocookie.com'].includes(url.hostname)) return;
    webContents.executeJavaScript(YOUTUBE_MEDIA_RECOVERY_SCRIPT, false).catch((error) => {
      console.debug('[STW] YouTube player recovery injection skipped:', error.message);
    });
  } catch { /* not a page with a parseable HTTP URL */ }
}

async function requestPictureInPicture(webContents) {
  if (!webContents || webContents.isDestroyed()) return false;
  try {
    return Boolean(await webContents.executeJavaScript(`(async () => {
      const video = [...document.querySelectorAll('video')].find((item) => item.readyState > 0) || document.querySelector('video');
      if (!video || !document.pictureInPictureEnabled) return false;
      if (document.pictureInPictureElement) { await document.exitPictureInPicture(); return true; }
      await video.requestPictureInPicture();
      return true;
    })()`, true));
  } catch (error) {
    console.warn('[STW] Picture-in-Picture was unavailable:', error.message);
    return false;
  }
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
    else if (ctrl && key === 'k') act(() => win?.webContents.send('open-command-palette'));
    else if (ctrl && input.shift && key === 'p') act(() => requestPictureInPicture(webContents));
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
  if (params.mediaType === 'video') {
    add({ label: 'Переключить Picture-in-Picture', click: () => requestPictureInPicture(webContents) });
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
      partition: 'persist:main',
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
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
  webContents.on('did-navigate-in-page', (event, targetURL) => { onNavigation(event, targetURL); installYouTubeMediaRecovery(webContents); });
  webContents.on('page-title-updated', (_event, title) => {
    if (tab.showingErrorPage || !isHTTPURL(webContents.getURL())) return;
    tab.title = title || tab.url;
    recordHistory(tab.url, title, false);
    sendTabs();
  });
  webContents.on('dom-ready', () => installYouTubeMediaRecovery(webContents));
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
  if (splitViewEnabled && !splitTabIds.includes(tab.id)) {
    const companion = splitTabIds.find((splitId) => splitId !== tab.id && tabs.some((entry) => entry.id === splitId && entry.view));
    if (companion) splitTabIds = [tab.id, companion];
    else { splitViewEnabled = false; splitTabIds = []; }
  }
  layoutViews();
  sendTabs();
}
function toggleSplitView() {
  if (splitViewEnabled) {
    splitViewEnabled = false;
    splitTabIds = [];
    layoutViews();
    sendTabs();
    return { ok: true, enabled: false };
  }
  const current = activeTab();
  const other = tabs.find((entry) => entry.id !== current?.id && entry.view && !entry.view.webContents.isDestroyed());
  if (!current?.view || !other) return { ok: false, enabled: false, reason: 'Открой две обычные страницы, чтобы включить Split View.' };
  splitViewEnabled = true;
  splitTabIds = [current.id, other.id];
  layoutViews();
  sendTabs();
  return { ok: true, enabled: true };
}
function reorderTabs(sourceId, targetId) {
  const from = tabs.findIndex((entry) => entry.id === Number(sourceId));
  const to = tabs.findIndex((entry) => entry.id === Number(targetId));
  if (from < 0 || to < 0 || from === to) return false;
  const [moved] = tabs.splice(from, 1);
  const insertAt = tabs.findIndex((entry) => entry.id === Number(targetId));
  tabs.splice(insertAt < 0 ? Math.min(to, tabs.length) : insertAt, 0, moved);
  sendTabs();
  persistSession();
  return true;
}
function closeTab(id) {
  const index = tabs.findIndex((tab) => tab.id === Number(id));
  if (index < 0) return;
  const [tab] = tabs.splice(index, 1);
  if (splitTabIds.includes(tab.id)) {
    splitViewEnabled = false;
    splitTabIds = [];
  }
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
  layoutViews();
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
/* Request filtering and local Zapret process management               */
/* ------------------------------------------------------------------ */
const TRACKER_HOSTS = [
  'doubleclick.net', 'googlesyndication.com', 'googleadservices.com',
  'adservice.google.com', 'adnxs.com', 'taboola.com', 'outbrain.com',
  'hotjar.com', 'clarity.ms', 'scorecardresearch.com', 'analytics.tiktok.com',
  'pixel.facebook.com', 'ads-twitter.com', 'adroll.com',
];
function hostMatches(host, domain) { return host === domain || host.endsWith(`.${domain}`); }
function isTrackerRequest(value) {
  try {
    const host = new URL(value).hostname.toLowerCase();
    return TRACKER_HOSTS.some((domain) => hostMatches(host, domain));
  } catch { return false; }
}
function installRequestBlocker() {
  browserSession.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*'] },
    (details, callback) => callback({ cancel: Boolean(settings.adBlockEnabled && isTrackerRequest(details.url)) }),
  );
}

let zapretChild = null;
let zapretSignature = '';
let zapretStatus = {
  state: process.platform === 'win32' ? 'stopped' : 'unsupported',
  detail: process.platform === 'win32' ? 'Запуск не выполнялся.' : 'Встроенное управление доступно только в Windows.',
};
let zapretPollTimer = null;
let zapretQueue = Promise.resolve();
let zapretStopRequested = false;
let quitAfterZapretStop = false;
const zapretStopFile = path.join(userDataDir, 'zapret-stop.flag');
const zapretPidFile = path.join(userDataDir, 'zapret-process.state');
function sendZapretStatus() {
  if (win && !win.isDestroyed()) win.webContents.send('zapret-status', { ...zapretStatus, enabled: settings.zapretEnabled });
}
function setZapretStatus(state, detail) {
  if (zapretStatus.state === state && zapretStatus.detail === detail) return;
  zapretStatus = { state, detail };
  sendZapretStatus();
}
function psLiteral(value) { return `'${String(value).replace(/'/g, "''")}'`; }
function buildZapretArguments(preset) {
  const hosts = {
    youtube: ['youtube.com', 'youtu.be', 'googlevideo.com', 'youtubei.googleapis.com', 'ytimg.com', 'gvt1.com'],
    discord: ['discord.com', 'discord.gg', 'discordapp.com', 'discordapp.net', 'discord.media'],
    all: [],
  }[preset];
  let hostlistArgument = null;
  if (hosts.length) {
    const hostlistPath = path.join(userDataDir, `zapret-${preset}-hosts.txt`);
    fs.mkdirSync(userDataDir, { recursive: true });
    fs.writeFileSync(hostlistPath, `${hosts.join('\n')}\n`, 'utf8');
    hostlistArgument = `--hostlist="${hostlistPath}"`;
  }
  const args = ['--wf-tcp=80,443'];
  const addTargetRule = (port, mode) => {
    args.push(`--filter-tcp=${port}`);
    if (hostlistArgument) args.push(hostlistArgument);
    args.push(`--dpi-desync=${mode}`, '--dpi-desync-repeats=6');
  };
  addTargetRule(80, 'fake,multisplit');
  args.push('--new');
  addTargetRule(443, 'fake,multisplit');
  if (preset === 'discord' || preset === 'all') {
    args.push('--wf-udp=50000-50100', '--new', '--filter-udp=50000-50100');
    if (hostlistArgument) args.push(hostlistArgument);
    args.push('--dpi-desync=fake');
  }
  return args;
}
function controllerScriptForZapret(executable, preset) {
  const args = buildZapretArguments(preset);
  const workDir = path.dirname(executable);
  const parentPid = process.pid;
  return [
    "$ErrorActionPreference = 'Stop'",
    `$exe = ${psLiteral(executable)}`,
    `$working = ${psLiteral(workDir)}`,
    `$stopFile = ${psLiteral(zapretStopFile)}`,
    `$stateFile = ${psLiteral(zapretPidFile)}`,
    `$parentPid = ${parentPid}`,
    `$arguments = @(${args.map(psLiteral).join(',')})`,
    'try {',
    '  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()',
    '  $principal = New-Object Security.Principal.WindowsPrincipal($identity)',
    "  if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'PowerShell controller has no administrator token.' }",
    '  $process = Start-Process -FilePath $exe -ArgumentList $arguments -WorkingDirectory $working -WindowStyle Hidden -PassThru',
    '  [System.IO.File]::WriteAllText($stateFile, [string]$process.Id)',
    '  while ($true) {',
    '    $process.Refresh()',
    '    if ($process.HasExited) { break }',
    '    if (Test-Path $stopFile) { break }',
    '    if (-not (Get-Process -Id $parentPid -ErrorAction SilentlyContinue)) { break }',
    '    Start-Sleep -Milliseconds 500',
    '  }',
    '  $process.Refresh()',
    '  if (-not $process.HasExited) { Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue }',
    '  exit 0',
    '} catch {',
    '  [System.IO.File]::WriteAllText($stateFile, ("ERROR: " + $_.Exception.Message))',
    '  exit 1',
    '} finally {',
    '  Remove-Item -LiteralPath $stopFile -Force -ErrorAction SilentlyContinue',
    '}',
  ].join('\n');
}
function stopZapret() {
  const child = zapretChild;
  if (!child) {
    if (!settings.zapretEnabled) setZapretStatus(process.platform === 'win32' ? 'stopped' : 'unsupported', process.platform === 'win32' ? 'Zapret выключен.' : 'Встроенное управление доступно только в Windows.');
    return Promise.resolve(true);
  }
  zapretStopRequested = true;
  setZapretStatus('stopping', 'Останавливаем winws.exe…');
  try {
    fs.mkdirSync(userDataDir, { recursive: true });
    fs.writeFileSync(zapretStopFile, 'stop', 'utf8');
  } catch (error) {
    console.warn('[STW] Could not signal Zapret controller:', error.message);
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ok);
    };
    const timer = setTimeout(() => {
      if (zapretChild === child) setZapretStatus('stopping', 'Контроллер получил команду остановки; ждём завершения WinDivert…');
      finish(false);
    }, 6000);
    timer.unref?.();
    child.once('close', () => finish(true));
  });
}
function startZapret() {
  if (process.platform !== 'win32') {
    setZapretStatus('unsupported', 'Встроенное управление Zapret доступно только в Windows.');
    return Promise.resolve(false);
  }
  const executable = settings.zapretPath;
  if (!executable || !path.isAbsolute(executable) || !fs.existsSync(executable) || path.basename(executable).toLowerCase() !== 'winws.exe') {
    setZapretStatus('error', 'Укажи существующий winws.exe из установленного тобой дистрибутива Zapret.');
    return Promise.resolve(false);
  }
  const signature = `${executable}\n${settings.zapretPreset}`;
  if (zapretChild && signature === zapretSignature) return Promise.resolve(true);
  zapretStopRequested = false;
  try {
    fs.mkdirSync(userDataDir, { recursive: true });
    fs.rmSync(zapretStopFile, { force: true });
    fs.rmSync(zapretPidFile, { force: true });
    const elevatedScript = controllerScriptForZapret(executable, settings.zapretPreset);
    const encodedScript = Buffer.from(elevatedScript, 'utf16le').toString('base64');
    const bootstrap = `$encoded = '${encodedScript}'; $child = Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList ('-NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ' + $encoded) -Verb RunAs -WindowStyle Hidden -PassThru -Wait; exit $child.ExitCode`;
    setZapretStatus('starting', 'Ожидаем подтверждение UAC и запуск драйвера…');
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', bootstrap], {
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    zapretChild = child;
    zapretSignature = signature;
    let stderr = '';
    child.stderr?.on('data', (chunk) => { stderr = (stderr + chunk.toString()).slice(-1200); });
    child.on('error', (error) => {
      if (zapretChild === child) {
        zapretChild = null;
        zapretSignature = '';
        clearInterval(zapretPollTimer);
        setZapretStatus('error', `Не удалось запустить PowerShell: ${error.message}`);
      }
    });
    child.on('close', (code) => {
      if (zapretChild !== child) return;
      zapretChild = null;
      zapretSignature = '';
      clearInterval(zapretPollTimer);
      let stateText = '';
      try { stateText = fs.readFileSync(zapretPidFile, 'utf8').trim(); } catch { /* no status file */ }
      if (settings.zapretEnabled && !quitAfterZapretStop && !zapretStopRequested) {
        const detail = stateText.startsWith('ERROR:') ? stateText.slice(6).trim()
          : stderr.trim() || `PowerShell завершился (код ${code ?? 'неизвестен'}). Проверь подтверждение UAC и WinDivert.`;
        setZapretStatus('error', detail);
      } else if (process.platform === 'win32') {
        setZapretStatus('stopped', 'Zapret выключен; winws.exe остановлен.');
      }
      try { fs.rmSync(zapretPidFile, { force: true }); } catch { /* best effort */ }
    });
    zapretPollTimer = setInterval(() => {
      if (zapretChild !== child) { clearInterval(zapretPollTimer); return; }
      let stateText = '';
      try { stateText = fs.readFileSync(zapretPidFile, 'utf8').trim(); } catch { /* controller not ready yet */ }
      if (/^\d+$/.test(stateText)) setZapretStatus('running', `winws.exe работает · PID ${stateText} · ${settings.zapretPreset.toUpperCase()}`);
      else if (stateText.startsWith('ERROR:')) setZapretStatus('error', stateText.slice(6).trim());
    }, 500);
    zapretPollTimer.unref?.();
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(true), 750);
      timer.unref?.();
      child.once('close', () => { clearTimeout(timer); resolve(false); });
    });
  } catch (error) {
    setZapretStatus('error', error.message);
    return Promise.resolve(false);
  }
}
function queueZapretRestart(force = false) {
  zapretQueue = zapretQueue.then(async () => {
    if (quitAfterZapretStop) { await stopZapret(); return false; }
    if (!settings.zapretEnabled) {
      await stopZapret();
      return false;
    }
    const signature = `${settings.zapretPath}\n${settings.zapretPreset}`;
    if (!force && zapretChild && signature === zapretSignature) return true;
    if (zapretChild) {
      const stopped = await stopZapret();
      if (!stopped && zapretChild) {
        setZapretStatus('error', 'Контроллер не подтвердил остановку. Не запускаю второй winws.exe.');
        return false;
      }
    }
    return startZapret();
  }).catch((error) => {
    setZapretStatus('error', error.message || 'Не удалось перезапустить Zapret.');
    return false;
  });
  return zapretQueue;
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
ipcMain.handle('view:set-layout', (_event, visible, panelExtent, position) => {
  const bounds = win?.getContentBounds();
  viewsVisible = visible !== false;
  sidePanelPosition = ['left', 'right', 'top', 'bottom'].includes(position) ? position : 'right';
  const maximum = bounds ? (sidePanelPosition === 'top' || sidePanelPosition === 'bottom' ? Math.max(0, bounds.height - headerHeight - 160) : Math.max(0, bounds.width - 320)) : 0;
  sidePanelWidth = bounds && viewsVisible ? clamp(panelExtent, 0, maximum) : 0;
  layoutViews();
});

ipcMain.handle('tab:new', (_event, url) => createTab(url || null));
ipcMain.handle('tab:close', (_event, id) => closeTab(id));
ipcMain.handle('tab:activate', (_event, id) => activateTab(id));
ipcMain.handle('tab:reorder', (_event, sourceId, targetId) => reorderTabs(sourceId, targetId));
ipcMain.handle('view:toggle-split', () => toggleSplitView());
ipcMain.handle('media:picture-in-picture', () => requestPictureInPicture(activeTab()?.view?.webContents));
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
  const zapretBefore = `${settings.zapretEnabled}|${settings.zapretPreset}|${settings.zapretPath}`;
  if (THEMES.has(partial.theme)) settings.theme = partial.theme;
  if (Object.hasOwn(SEARCH_ENGINES, partial.searchEngine)) settings.searchEngine = partial.searchEngine;
  for (const key of ['askDownloadLocation', 'restoreSession', 'doNotTrack', 'reduceMotion', 'autoHideSideTabs', 'adBlockEnabled', 'zapretEnabled']) {
    if (typeof partial[key] === 'boolean') settings[key] = partial[key];
  }
  if (TAB_POSITIONS.has(partial.tabPosition)) settings.tabPosition = partial.tabPosition;
  if (ZAPRET_PRESETS.has(partial.zapretPreset)) settings.zapretPreset = partial.zapretPreset;
  if (Object.hasOwn(partial, 'zoomFactor')) settings.zoomFactor = clamp(partial.zoomFactor, 0.5, 2);
  if (Object.hasOwn(partial, 'downloadPath') && typeof partial.downloadPath === 'string') settings.downloadPath = partial.downloadPath;
  if (Object.hasOwn(partial, 'zapretPath') && typeof partial.zapretPath === 'string') settings.zapretPath = partial.zapretPath;
  tabs.forEach((tab) => {
    if (tab.view && !tab.view.webContents.isDestroyed()) tab.view.webContents.setZoomFactor(settings.zoomFactor);
  });
  sendSettings();
  persistSession();
  const zapretAfter = `${settings.zapretEnabled}|${settings.zapretPreset}|${settings.zapretPath}`;
  if (zapretBefore !== zapretAfter) queueZapretRestart();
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
ipcMain.handle('settings:choose-zapret-path', async () => {
  if (process.platform !== 'win32') return settings.zapretPath;
  const result = await dialog.showOpenDialog(win, {
    title: 'Выбери winws.exe из установленного Zapret',
    defaultPath: settings.zapretPath || app.getPath('downloads'),
    properties: ['openFile'],
    filters: [{ name: 'Zapret winws.exe', extensions: ['exe'] }, { name: 'Все файлы', extensions: ['*'] }],
  });
  if (!result.canceled && result.filePaths[0]) {
    settings.zapretPath = result.filePaths[0];
    sendSettings();
    if (settings.zapretEnabled) queueZapretRestart();
  }
  return settings.zapretPath;
});
ipcMain.handle('zapret:get-status', () => ({ ...zapretStatus, enabled: settings.zapretEnabled }));
ipcMain.handle('zapret:restart', () => queueZapretRestart(true));
ipcMain.handle('settings:reset', () => {
  settings = { ...DEFAULT_SETTINGS };
  sendSettings();
  tabs.forEach((tab) => {
    if (tab.view && !tab.view.webContents.isDestroyed()) tab.view.webContents.setZoomFactor(settings.zoomFactor);
  });
  persistSession();
  queueZapretRestart();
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
    backgroundColor: '#061a40',
    icon: path.join(__dirname, 'assets', 'stw-icon.png'),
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
    sendZapretStatus();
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

app.on('before-quit', (event) => {
  clearTimeout(historySaveTimer);
  clearTimeout(downloadsSaveTimer);
  saveJSON('history.json', historyMap);
  saveJSON('downloads.json', [...downloads.values()].sort((a, b) => b.startTime - a.startTime).slice(0, 200));
  persistSession();
  if (!quitAfterZapretStop) {
    quitAfterZapretStop = true;
    if (zapretChild) {
      event.preventDefault();
      stopZapret().finally(() => app.quit());
    }
  }
});

app.whenReady().then(() => {
  try { session.defaultSession.setUserAgent(CHROME_USER_AGENT, 'ru-RU,ru,en-US,en;q=0.9'); } catch (error) {
    console.warn('[STW] Could not set the default Chromium User-Agent:', error.message);
  }
  browserSession = session.fromPartition('persist:main');
  browserSession.setUserAgent(CHROME_USER_AGENT, 'ru-RU,ru,en-US,en;q=0.9');
  installDownloadHandler();
  installPrivacyHeaders();
  installRequestBlocker();
  createWindow();
  openStartupTabs();
  if (settings.zapretEnabled) queueZapretRestart();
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
