'use strict';

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const HEADER_HEIGHT = 66;

const THEMES = {
  p3: {
    name: 'Tartarus Blue', short: 'PERSONA 3 RELOAD / BLUE HOUR',
    kicker: 'THE BLUE HOUR', tagline: 'Погрузись в море открытий',
    overline: 'MOONLIGHT / BLUE HOUR', menuTitle: 'TARTARUS / ВЫБЕРИ МАРШРУТ',
    preview: '../assets/persona-wall-p3.jpg',
    description: 'Persona 3 Reload · синие диагонали · циановые команды',
  },
  p4: {
    name: 'Midnight Yellow', short: 'PERSONA 4 / MIDNIGHT CHANNEL',
    kicker: 'MIDNIGHT CHANNEL', tagline: 'Поймай сигнал и выбери маршрут',
    overline: 'CHANNEL 04 / TV WORLD', menuTitle: 'MIDNIGHT CHANNEL / SELECT',
    preview: '../assets/persona-wall-p4.jpg',
    description: 'Persona 4 · чёрные вырезы · жёлтая типографика',
  },
  p5: {
    name: 'Phantom Red', short: 'PERSONA 5 / TAKE YOUR HEART',
    kicker: 'TAKE YOUR HEART', tagline: 'Вырвись за пределы привычного',
    overline: 'THE PHANTOMS / STW', menuTitle: 'THE PHANTOMS / CHOOSE A COMMAND',
    preview: '../assets/persona-wall-p5.jpg',
    description: 'Persona 5 · красные ленты · чёрно-белый комиксный контраст',
  },
};
const ENGINES = {
  yandex: 'Яндекс', google: 'Google', duckduckgo: 'DuckDuckGo', bing: 'Bing',
};
const DEFAULT_LINKS = [
  { title: 'Яндекс', url: 'https://yandex.ru', letter: 'Я' },
  { title: 'YouTube', url: 'https://www.youtube.com', letter: '▶' },
  { title: 'Wikipedia', url: 'https://ru.wikipedia.org', letter: 'W' },
  { title: 'Steam', url: 'https://store.steampowered.com', letter: 'S' },
];
const HOME_COMMANDS = [
  { action: 'search', title: 'Поиск в сети', note: 'НАЙТИ НОВУЮ ЦЕЛЬ' },
  { action: 'tabs', title: 'Открытые вкладки', note: 'ПЕРЕКЛЮЧИТЬСЯ' },
  { action: 'history', title: 'История', note: 'ПУТЕШЕСТВИЯ ВО ВРЕМЕНИ' },
  { action: 'bookmarks', title: 'Закладки', note: 'ИЗБРАННЫЕ МЕСТА' },
  { action: 'downloads', title: 'Загрузки', note: 'ПОЛУЧЕННЫЕ ФАЙЛЫ' },
  { action: 'settings', title: 'Настройки', note: 'НАСТРОИТЬ STW' },
];
const PANEL_COPY = {
  tabs: ['Вкладки', 'ТВОИ ОТКРЫТЫЕ МИРЫ', 'STW / TAB SELECT'],
  history: ['История', 'НЕДАВНИЕ ПУТЕШЕСТВИЯ', 'STW / ARCHIVE'],
  bookmarks: ['Закладки', 'СОХРАНЁННЫЕ МЕСТА', 'STW / FAVOURITES'],
  downloads: ['Загрузки', 'ФАЙЛЫ НА ТВОЁМ УСТРОЙСТВЕ', 'STW / DOWNLOADS'],
  settings: ['Настройки', 'ПЕРСОНАЛИЗАЦИЯ И ПРИВАТНОСТЬ', 'STW / CONTROL ROOM'],
  find: ['Найти на странице', 'ПОИСК ПО ТЕКУЩЕМУ САЙТУ', 'STW / FIND'],
};

const escapeHTML = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[ch]);
const hostOf = (url) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url || ''; } };
const letterOf = (value) => String(value || 'S').trim().charAt(0).toLocaleUpperCase() || 'S';
const formatTime = (value) => new Date(value).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const formatSize = (bytes) => {
  if (bytes < 1024) return `${bytes || 0} Б`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} КБ`;
  return `${(bytes / 1024 / 1024).toFixed(1)} МБ`;
};

let tabs = [];
let activeTabId = null;
let settings = { theme: 'p3', searchEngine: 'yandex', zoomFactor: 1, tabPosition: 'right', autoHideSideTabs: true, adBlockEnabled: true, zapretEnabled: false, zapretPreset: 'youtube', zapretPath: '' };
let panelMode = null;
let bookmarks = [];
let historyEntries = [];
let downloads = [];
let suggestionItems = [];
let suggestionQuery = '';
let suggestionIndex = -1;
let suggestionTimer = null;
let suggestionRequest = 0;
let progressTimer = null;
let themeWipeActive = false;
let panelRenderToken = 0;
let findQuery = '';
let selectedHomeIndex = 0;
let splitView = false;
let splitTabIds = [];
let draggedTabId = null;
let panelCloseTimer = null;
let toastTimer = null;
let commandSelection = 0;
let commandItems = [];
let zapretStatus = { state: 'stopped', detail: 'Проверяем состояние…' };

const activeTab = () => tabs.find((tab) => tab.id === activeTabId) || null;

/* ── Native WebContentsView layout / browser chrome ──────────────── */
function syncTabPosition() {
  const position = ['top', 'bottom', 'left', 'right'].includes(settings.tabPosition) ? settings.tabPosition : 'right';
  document.body.dataset.tabPosition = position;
  $('#panel').dataset.tabPosition = position;
  const isSide = position === 'left' || position === 'right';
  const useRail = isSide && settings.autoHideSideTabs;
  $('#tab-edge-rail').hidden = !useRail || (panelMode === 'tabs' && !$('#panel').hidden);
  $('#panel').classList.toggle('tab-mode', panelMode === 'tabs');
  return position;
}
function syncViewLayout() {
  const panelVisible = Boolean(panelMode && !$('#panel').hidden);
  const position = syncTabPosition();
  let panelExtent = 0;
  let panelPosition = 'right';
  if (panelVisible) {
    if (panelMode === 'tabs') {
      panelPosition = position;
      panelExtent = position === 'top' || position === 'bottom' ? 176 : Math.min(350, Math.max(0, window.innerWidth - 320));
    } else {
      panelPosition = 'right';
      panelExtent = Math.min(440, Math.max(0, window.innerWidth - 320));
    }
  } else if (settings.autoHideSideTabs && (position === 'left' || position === 'right')) {
    // Leave a 5px sliver of the web view exposed so its edge trigger is reachable.
    panelPosition = position;
    panelExtent = 5;
  }
  const popoverVisible = !$('#menu').hidden || !$('#suggestions').hidden || !$('#command-palette').hidden || themeWipeActive;
  stw.setViewLayout(!popoverVisible, panelExtent, panelPosition);
}
function updateProgress(tab) {
  const bar = $('#progress-bar');
  clearTimeout(progressTimer);
  if (tab?.loading) {
    bar.className = 'loading';
  } else if (bar.classList.contains('loading')) {
    bar.className = 'done';
    progressTimer = setTimeout(() => { bar.className = ''; }, 520);
  } else {
    bar.className = '';
  }
}
function faviconMarkup(tab, className = 'li-ico') {
  const icon = tab.favicon && /^(https?:|data:image\/)/i.test(tab.favicon)
    ? `<img src="${escapeHTML(tab.favicon)}" alt="">`
    : escapeHTML(letterOf(tab.title || hostOf(tab.url)));
  return `<span class="${className}">${icon}</span>`;
}

function renderTabs() {
  const tab = activeTab();
  $('#tabs-count').textContent = String(tabs.length || 1);
  $('#nav-back').disabled = !(tab && tab.canGoBack);
  $('#nav-forward').disabled = !(tab && tab.canGoForward);
  $('#nav-reload').disabled = !(tab && !tab.isNewTab);
  const address = $('#address');
  if (document.activeElement !== address) address.value = tab && !tab.isNewTab ? (tab.url || '') : '';
  const lock = $('#lock-icon');
  const secure = Boolean(tab?.url?.startsWith('https://'));
  lock.classList.toggle('insecure', Boolean(tab?.url && !secure));
  lock.title = tab?.url ? (secure ? 'Защищённое соединение' : 'Подключение без HTTPS') : 'STW';
  $('#startpage').hidden = !(tab && tab.isNewTab);
  $('#split-btn').classList.toggle('active', splitView);
  $('#split-btn').title = splitView ? 'Выключить Split View' : 'Разделить окно · Split View';
  $('#split-btn').disabled = tabs.filter((entry) => !entry.isNewTab).length < 2 && !splitView;
  $('#bookmark-btn').classList.toggle('saved', Boolean(tab?.url && bookmarks.some((item) => item.url === tab.url)));
  updateProgress(tab);
  if (panelMode === 'tabs') renderPanel();
  syncViewLayout();
}

/* ── Home page ───────────────────────────────────────────────────── */
function renderHomeMenu() {
  $('#home-menu').innerHTML = HOME_COMMANDS.map((item, index) => `
    <button class="home-command ${index === selectedHomeIndex ? 'selected' : ''}" data-home-action="${item.action}">
      <span class="cmd-num">0${index + 1}</span>
      <span class="cmd-label">${escapeHTML(item.title)}</span>
      <span class="cmd-arrow">›</span>
    </button>`).join('');
  $$('.home-command').forEach((button) => {
    button.addEventListener('mouseenter', () => {
      selectedHomeIndex = HOME_COMMANDS.findIndex((item) => item.action === button.dataset.homeAction);
      $$('.home-command').forEach((item, index) => item.classList.toggle('selected', index === selectedHomeIndex));
    });
    button.addEventListener('click', () => dispatchHomeAction(button.dataset.homeAction));
  });
}
function renderThemePips() {
  $('#theme-pips').innerHTML = Object.keys(THEMES).map((key) => `
    <button class="theme-pip ${settings.theme === key ? 'current' : ''}" data-theme="${key}" title="${escapeHTML(THEMES[key].name)}" aria-label="${escapeHTML(THEMES[key].name)}"></button>`).join('');
  $$('.theme-pip').forEach((button) => button.addEventListener('click', () => switchTheme(button.dataset.theme)));
}
function renderQuickLinks() {
  const saved = bookmarks.slice(0, 4).map((bookmark) => ({
    title: bookmark.title || hostOf(bookmark.url), url: bookmark.url,
    letter: letterOf(bookmark.title || hostOf(bookmark.url)),
  }));
  const links = saved.length ? saved : DEFAULT_LINKS;
  $('#quick-links').innerHTML = links.map((link) => `
    <button class="quick-link" data-url="${escapeHTML(link.url)}" title="${escapeHTML(link.url)}">
      <span class="quick-icon">${escapeHTML(link.letter || letterOf(link.title))}</span>
      <span class="quick-name">${escapeHTML(link.title)}</span>
    </button>`).join('');
  $$('.quick-link').forEach((button) => button.addEventListener('click', () => stw.go(button.dataset.url)));
}
function applyTheme(theme) {
  if (!THEMES[theme]) theme = 'p3';
  document.body.dataset.theme = theme;
  document.body.classList.toggle('reduce-motion', Boolean(settings.reduceMotion));
  $('#sp-kicker').textContent = THEMES[theme].kicker;
  $('#sp-tagline').textContent = THEMES[theme].tagline;
  $('#sp-origin').textContent = THEMES[theme].overline;
  $('#command-title').textContent = THEMES[theme].menuTitle;
  $('#theme-footer').textContent = THEMES[theme].short;
  renderThemePips();
  syncTabPosition();
  if (panelMode === 'settings') renderPanel();
}
function switchTheme(theme) {
  if (!THEMES[theme] || theme === settings.theme || themeWipeActive) return;
  themeWipeActive = true;
  syncViewLayout();
  const wipe = $('#wipe');
  wipe.hidden = false;
  wipe.style.animation = 'none';
  void wipe.offsetWidth;
  wipe.style.animation = '';
  setTimeout(async () => {
    settings = { ...settings, theme };
    applyTheme(theme);
    await stw.setSettings({ theme });
  }, 280);
  setTimeout(() => {
    wipe.hidden = true;
    themeWipeActive = false;
    syncViewLayout();
  }, 680);
}
function dispatchHomeAction(action) {
  if (action === 'search') { $('#sp-search-input').focus(); return; }
  if (action === 'tabs') openPanel('tabs');
  else if (['history', 'bookmarks', 'downloads', 'settings'].includes(action)) openPanel(action);
}

function updateClock() {
  const now = new Date();
  $('#sp-clock').textContent = now.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  $('#sp-date').textContent = now.toLocaleDateString('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' }).toUpperCase();
}
setInterval(updateClock, 1000);
updateClock();
$('#sp-search').addEventListener('submit', (event) => {
  event.preventDefault();
  const query = $('#sp-search-input').value.trim();
  if (query) stw.go(query);
});

/* ── Persona command palette (Ctrl+K) ────────────────────────────── */
function showToast(message) {
  const toast = $('#toast');
  toast.textContent = String(message || '');
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 3000);
}
function createCommandItems(query = '') {
  const q = query.trim().toLocaleLowerCase();
  const commands = [
    { id: 'newtab', title: 'Новая вкладка', subtitle: 'Открыть новую стартовую страницу', icon: '+' },
    { id: 'search', title: 'Поиск в сети', subtitle: 'Перейти или искать введённый запрос', icon: '⌕' },
    { id: 'theme', title: 'Сменить тему Persona', subtitle: THEMES[settings.theme]?.name || 'Переключить оформление Persona', icon: '✳' },
    { id: 'tabs', title: 'Показать вкладки', subtitle: `${tabs.length} открыто`, icon: '▤' },
    { id: 'history', title: 'Открыть историю', subtitle: 'Недавние страницы', icon: '↺' },
    { id: 'bookmarks', title: 'Открыть закладки', subtitle: 'Сохранённые сайты', icon: '★' },
    { id: 'downloads', title: 'Открыть загрузки', subtitle: 'Файлы на устройстве', icon: '↓' },
    { id: 'settings', title: 'Открыть настройки', subtitle: 'Темы, вкладки, приватность и Zapret', icon: '⚙' },
    { id: 'split', title: splitView ? 'Выключить Split View' : 'Включить Split View', subtitle: 'Показать две открытые вкладки рядом', icon: '◫' },
    { id: 'pip', title: 'Picture-in-Picture', subtitle: 'Вынести видео в отдельное мини-окно', icon: '▣' },
  ];
  if (q) commands.unshift({ id: 'navigate', title: `Открыть или найти «${query.trim()}»`, subtitle: 'Адрес сайта или поисковый запрос', icon: '↗', query: query.trim() });
  const tabItems = tabs.map((tab) => ({
    id: `tab:${tab.id}`, title: tab.title || 'Новая вкладка',
    subtitle: tab.isNewTab ? 'STW / Стартовая страница' : hostOf(tab.url), icon: tab.favicon ? '◉' : letterOf(tab.title || tab.url),
    tabId: tab.id,
  }));
  const bookmarkItems = bookmarks.map((bookmark) => ({
    id: `bookmark:${bookmark.url}`, title: bookmark.title || hostOf(bookmark.url), subtitle: bookmark.url, icon: '★', url: bookmark.url,
  }));
  return [...commands, ...tabItems, ...bookmarkItems].filter((item) => !q
    || item.title.toLocaleLowerCase().includes(q)
    || item.subtitle.toLocaleLowerCase().includes(q)
    || item.id.toLocaleLowerCase().includes(q));
}
function renderCommandResults() {
  const query = $('#command-input').value;
  commandItems = createCommandItems(query);
  commandSelection = Math.max(0, Math.min(commandSelection, commandItems.length - 1));
  $('#command-results').innerHTML = commandItems.length ? commandItems.map((item, index) => `
    <button class="command-result ${index === commandSelection ? 'selected' : ''}" role="option" aria-selected="${index === commandSelection}" data-command-index="${index}">
      <span class="command-result-icon">${escapeHTML(item.icon)}</span>
      <span class="command-result-copy"><span class="command-result-title">${escapeHTML(item.title)}</span><span class="command-result-sub">${escapeHTML(item.subtitle)}</span></span>
      ${item.id.startsWith('tab:') ? '<kbd>ВКЛАДКА</kbd>' : ''}
    </button>`).join('') : '<div class="palette-empty">Ничего не найдено.</div>';
  $$('.command-result').forEach((button) => button.addEventListener('mouseenter', () => {
    commandSelection = Number(button.dataset.commandIndex);
    $$('.command-result').forEach((row, index) => row.classList.toggle('selected', index === commandSelection));
  }));
  $$('.command-result').forEach((button) => button.addEventListener('click', () => runCommand(commandItems[Number(button.dataset.commandIndex)])));
}
function openCommandPalette() {
  clearTimeout(panelCloseTimer);
  if (panelMode === 'find') stw.stopFind();
  panelMode = null;
  $('#panel').hidden = true;
  $('#menu').hidden = true;
  hideSuggestions();
  $('#command-palette').hidden = false;
  $('#command-input').value = '';
  commandSelection = 0;
  renderCommandResults();
  syncViewLayout();
  $('#command-input').focus();
}
function closeCommandPalette() {
  $('#command-palette').hidden = true;
  syncViewLayout();
}
async function runCommand(item) {
  if (!item) return;
  closeCommandPalette();
  if (item.id === 'navigate') stw.go(item.query);
  else if (item.id === 'newtab') stw.newTab();
  else if (item.id === 'search') { address.focus(); address.select(); }
  else if (item.id === 'theme') {
    const keys = Object.keys(THEMES);
    switchTheme(keys[(keys.indexOf(settings.theme) + 1) % keys.length]);
  } else if (['tabs', 'history', 'bookmarks', 'downloads', 'settings'].includes(item.id)) openPanel(item.id);
  else if (item.id === 'split') await toggleSplitView();
  else if (item.id === 'pip') await togglePictureInPicture();
  else if (item.id.startsWith('tab:')) stw.activateTab(item.tabId);
  else if (item.id.startsWith('bookmark:')) stw.go(item.url);
}
function togglePictureInPicture() {
  stw.pictureInPicture().then((ok) => { if (!ok) showToast('На этой странице нет доступного видео для Picture-in-Picture.'); });
}
async function toggleSplitView() {
  const result = await stw.toggleSplitView();
  if (!result?.ok) showToast(result?.reason || 'Не удалось включить Split View.');
}
$('#command-input').addEventListener('input', () => { commandSelection = 0; renderCommandResults(); });
$('#command-input').addEventListener('keydown', (event) => {
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    commandSelection = (commandSelection + (event.key === 'ArrowDown' ? 1 : -1) + commandItems.length) % Math.max(1, commandItems.length);
    renderCommandResults();
    $('#command-results .selected')?.scrollIntoView({ block: 'nearest' });
  } else if (event.key === 'Enter') {
    event.preventDefault();
    runCommand(commandItems[commandSelection]);
  } else if (event.key === 'Escape') {
    event.preventDefault();
    closeCommandPalette();
  }
});
$('#palette-close').addEventListener('click', closeCommandPalette);
$('#command-palette').addEventListener('click', (event) => {
  if (event.target.classList.contains('palette-backdrop')) closeCommandPalette();
});

/* ── Address field and local suggestions ─────────────────────────── */
const address = $('#address');
const suggestions = $('#suggestions');
function hideSuggestions() {
  suggestionRequest++;
  suggestions.hidden = true;
  suggestionItems = [];
  suggestionIndex = -1;
  syncViewLayout();
}
async function showSuggestions(query) {
  const requestId = ++suggestionRequest;
  const q = query.trim();
  if (!q) { hideSuggestions(); return; }
  const recent = await stw.searchHistory(q);
  if (requestId !== suggestionRequest) return;
  suggestionQuery = q;
  const engineName = ENGINES[settings.searchEngine] || 'Поиск';
  suggestionItems = [
    { kind: 'search', title: `Искать «${q}»`, url: '', host: engineName },
    ...recent.map((entry) => ({ kind: 'url', title: entry.title || entry.url, url: entry.url, host: hostOf(entry.url) })),
  ];
  suggestionIndex = -1;
  suggestions.innerHTML = suggestionItems.map((item, index) => `
    <div class="sugg-item" data-index="${index}">
      <span class="sugg-ico">${item.kind === 'search' ? '⌕' : escapeHTML(letterOf(item.title))}</span>
      <span class="sugg-main"><span class="sugg-title">${escapeHTML(item.title)}</span><span class="sugg-url">${escapeHTML(item.host)}</span></span>
    </div>`).join('');
  suggestions.hidden = false;
  syncViewLayout();
  $$('.sugg-item').forEach((element) => element.addEventListener('mousedown', (event) => {
    event.preventDefault();
    const item = suggestionItems[Number(element.dataset.index)];
    hideSuggestions();
    if (item?.kind === 'search') stw.go(query);
    else if (item?.url) stw.go(item.url);
    address.blur();
  }));
}
address.addEventListener('focus', () => address.select());
address.addEventListener('input', () => {
  clearTimeout(suggestionTimer);
  suggestionTimer = setTimeout(() => showSuggestions(address.value), 100);
});
address.addEventListener('keydown', (event) => {
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    if (suggestions.hidden || !suggestionItems.length) return;
    event.preventDefault();
    const direction = event.key === 'ArrowDown' ? 1 : -1;
    suggestionIndex = Math.max(-1, Math.min(suggestionItems.length - 1, suggestionIndex + direction));
    $$('.sugg-item').forEach((element, index) => element.classList.toggle('sel', index === suggestionIndex));
    if (suggestionIndex >= 0) {
      const selected = suggestionItems[suggestionIndex];
      address.value = selected.kind === 'url' ? selected.url : suggestionQuery;
    }
  } else if (event.key === 'Enter') {
    event.preventDefault();
    const selected = suggestionIndex >= 0 ? suggestionItems[suggestionIndex] : null;
    const value = address.value.trim();
    hideSuggestions();
    if (selected?.kind === 'url') stw.go(selected.url);
    else if (value) stw.go(value);
    address.blur();
  } else if (event.key === 'Escape') {
    hideSuggestions();
    address.blur();
  }
});
address.addEventListener('blur', () => setTimeout(hideSuggestions, 90));

/* ── Side drawer and browser libraries ───────────────────────────── */
function openPanel(mode) {
  if (!PANEL_COPY[mode]) mode = 'tabs';
  if (panelMode === 'find' && mode !== 'find') stw.stopFind();
  suggestionRequest++;
  suggestions.hidden = true;
  suggestionItems = [];
  clearTimeout(panelCloseTimer);
  $('#command-palette').hidden = true;
  panelMode = mode;
  $('#menu').hidden = true;
  $('#panel').hidden = false;
  const [title, subtitle, eyebrow] = PANEL_COPY[mode];
  $('#panel-title').textContent = title;
  $('#panel-subtitle').textContent = subtitle;
  $('#panel-eyebrow').textContent = eyebrow;
  syncTabPosition();
  $$('.panel-nav button').forEach((button) => button.classList.toggle('active', button.dataset.panel === mode));
  syncViewLayout();
  renderPanel();
}
function closePanel() {
  clearTimeout(panelCloseTimer);
  if (panelMode === 'find') stw.stopFind();
  panelMode = null;
  $('#panel').hidden = true;
  $$('.panel-nav button').forEach((button) => button.classList.remove('active'));
  syncViewLayout();
}
function togglePanel(mode) { panelMode === mode && !$('#panel').hidden ? closePanel() : openPanel(mode); }
function listRowActions(deleteLabel = 'Удалить') {
  return `<button class="li-act" data-delete title="${escapeHTML(deleteLabel)}"><svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V5h6v2m-8 0l1 13h8l1-13"/></svg></button>`;
}
function renderTabList() {
  $('#panel-count').textContent = `${String(tabs.length).padStart(2, '0')} OPEN`;
  const closeActions = `<div class="panel-actions"><button class="panel-btn" id="panel-new-tab">＋ Новая вкладка</button><button class="panel-btn" id="close-other-tabs">Закрыть остальные</button></div>`;
  const rows = tabs.map((tab, index) => `
    <div class="list-item ${tab.id === activeTabId ? 'active' : ''}" data-tab-id="${tab.id}" draggable="true" style="animation-delay:${Math.min(index * 22, 260)}ms">
      ${tab.loading ? '<span class="li-ico">◌</span>' : faviconMarkup(tab)}
      <span class="li-main" data-select-tab="${tab.id}"><span class="li-title">${escapeHTML(tab.title || 'Новая вкладка')}</span><span class="li-sub">${escapeHTML(tab.isNewTab ? 'STW / START PAGE' : hostOf(tab.url))}${tab.hasError ? ' · ошибка соединения' : ''}</span></span>
      <button class="tab-close-button" data-close-tab="${tab.id}" title="Закрыть вкладку"><svg viewBox="0 0 12 12"><path d="M1.5 1.5l9 9m0-9l-9 9"/></svg></button>
    </div>`).join('');
  return `${closeActions}${rows || '<div class="panel-empty">Открытых вкладок пока нет.</div>'}`;
}
async function renderPanel() {
  const mode = panelMode;
  if (!mode || $('#panel').hidden) return;
  const token = ++panelRenderToken;
  const body = $('#panel-body');
  if (mode === 'tabs') {
    body.innerHTML = renderTabList();
    $('#panel-new-tab')?.addEventListener('click', () => { closePanel(); stw.newTab(); });
    $('#close-other-tabs')?.addEventListener('click', () => stw.closeOtherTabs(activeTabId));
    $$('[data-select-tab]').forEach((element) => element.addEventListener('click', () => {
      stw.activateTab(Number(element.dataset.selectTab));
      closePanel();
    }));
    $$('[data-close-tab]').forEach((button) => button.addEventListener('click', () => stw.closeTab(Number(button.dataset.closeTab))));
    $$('[data-tab-id]').forEach((row) => {
      row.addEventListener('auxclick', (event) => {
        if (event.button === 1) { event.preventDefault(); stw.closeTab(Number(row.dataset.tabId)); }
      });
      row.addEventListener('dragstart', (event) => {
        draggedTabId = Number(row.dataset.tabId);
        row.classList.add('dragging');
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', String(draggedTabId));
      });
      row.addEventListener('dragend', () => { draggedTabId = null; row.classList.remove('dragging'); $$('.drag-target').forEach((item) => item.classList.remove('drag-target')); });
      row.addEventListener('dragover', (event) => { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; row.classList.add('drag-target'); });
      row.addEventListener('dragleave', () => row.classList.remove('drag-target'));
      row.addEventListener('drop', (event) => {
        event.preventDefault();
        row.classList.remove('drag-target');
        const sourceId = draggedTabId || Number(event.dataTransfer.getData('text/plain'));
        if (sourceId && sourceId !== Number(row.dataset.tabId)) stw.reorderTabs(sourceId, Number(row.dataset.tabId));
      });
    });
    return;
  }
  if (mode === 'history') {
    historyEntries = await stw.getHistory();
    if (token !== panelRenderToken || panelMode !== mode) return;
    $('#panel-count').textContent = `${String(historyEntries.length).padStart(2, '0')} RECORDS`;
    body.innerHTML = `<div class="panel-actions"><button class="panel-btn danger" id="clear-history">Очистить историю</button><button class="panel-btn" id="clear-browser-data">Очистить данные сайтов</button></div>
      ${historyEntries.length ? historyEntries.map((entry, index) => `
        <div class="list-item" data-history-url="${escapeHTML(entry.url)}" style="animation-delay:${Math.min(index * 14, 250)}ms">
          <span class="li-ico">${escapeHTML(letterOf(entry.title || entry.url))}</span>
          <span class="li-main"><span class="li-title">${escapeHTML(entry.title || entry.url)}</span><span class="li-sub">${escapeHTML(entry.url)} · ${formatTime(entry.time)}${entry.visits > 1 ? ` · ×${entry.visits}` : ''}</span></span>
          ${listRowActions()}
        </div>`).join('') : '<div class="panel-empty">История пока пуста.<br>Открытые страницы будут сохраняться здесь.</div>'}`;
    $('#clear-history')?.addEventListener('click', async () => { await stw.clearHistory(); renderPanel(); });
    $('#clear-browser-data')?.addEventListener('click', clearBrowserData);
    $$('[data-history-url]').forEach((element) => {
      element.querySelector('.li-main').addEventListener('click', () => { stw.go(element.dataset.historyUrl); closePanel(); });
      element.querySelector('[data-delete]').addEventListener('click', async () => { await stw.removeHistory(element.dataset.historyUrl); renderPanel(); });
    });
    return;
  }
  if (mode === 'bookmarks') {
    $('#panel-count').textContent = `${String(bookmarks.length).padStart(2, '0')} SAVED`;
    body.innerHTML = bookmarks.length ? bookmarks.map((bookmark, index) => `
      <div class="list-item" data-bookmark-url="${escapeHTML(bookmark.url)}" style="animation-delay:${Math.min(index * 14, 250)}ms">
        <span class="li-ico">★</span><span class="li-main"><span class="li-title">${escapeHTML(bookmark.title || bookmark.url)}</span><span class="li-sub">${escapeHTML(bookmark.url)}</span></span>
        ${listRowActions()}
      </div>`).join('') : '<div class="panel-empty">Закладки пока пусты.<br>Нажми на звёздочку в адресной строке, чтобы сохранить страницу.</div>';
    $$('[data-bookmark-url]').forEach((element) => {
      element.querySelector('.li-main').addEventListener('click', () => { stw.go(element.dataset.bookmarkUrl); closePanel(); });
      element.querySelector('[data-delete]').addEventListener('click', async () => {
        bookmarks = await stw.removeBookmark(element.dataset.bookmarkUrl);
        renderQuickLinks(); renderTabs(); renderPanel();
      });
    });
    return;
  }
  if (mode === 'downloads') {
    $('#panel-count').textContent = `${String(downloads.length).padStart(2, '0')} FILES`;
    body.innerHTML = `<div class="panel-actions"><button class="panel-btn" id="clear-downloads">Очистить завершённые</button></div>
      ${downloads.length ? downloads.map((item) => {
        const percent = item.total ? Math.round(item.received / item.total * 100) : 0;
        const state = item.state === 'completed' ? 'Готово'
          : item.state === 'cancelled' ? 'Отменено'
          : item.state === 'interrupted' ? 'Прервано'
          : `Загрузка… ${percent}%`;
        const stateClass = item.state === 'completed' ? 'done' : item.state === 'progressing' ? '' : 'err';
        return `<div class="list-item" data-download-id="${escapeHTML(item.id)}">
          <span class="li-ico">↓</span><span class="li-main"><span class="li-title">${escapeHTML(item.filename)}</span>
          ${item.state === 'progressing' ? `<span class="dl-progress"><i style="width:${percent}%"></i></span>` : ''}
          <span class="dl-state ${stateClass}">${state} · ${formatSize(item.received)}${item.total ? ` / ${formatSize(item.total)}` : ''}</span></span>
          ${item.state === 'completed' ? `<button class="li-act" data-show-folder="${escapeHTML(item.id)}" title="Показать в папке"><svg viewBox="0 0 24 24"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg></button>` : item.state === 'progressing' ? `<button class="li-act" data-cancel-download="${escapeHTML(item.id)}" title="Отменить загрузку">×</button>` : ''}
        </div>`;
      }).join('') : '<div class="panel-empty">Загрузок пока нет.<br>Скачанные файлы появятся в этом разделе.</div>'}`;
    $('#clear-downloads')?.addEventListener('click', () => stw.clearDownloads());
    $$('[data-download-id]').forEach((element) => element.querySelector('.li-main').addEventListener('click', () => stw.openDownload(element.dataset.downloadId)));
    $$('[data-show-folder]').forEach((button) => button.addEventListener('click', () => stw.showDownloadInFolder(button.dataset.showFolder)));
    $$('[data-cancel-download]').forEach((button) => button.addEventListener('click', () => stw.cancelDownload(button.dataset.cancelDownload)));
    return;
  }
  if (mode === 'find') {
    body.innerHTML = `<div class="set-group"><h3>ПОИСК ПО ТЕКУЩЕЙ СТРАНИЦЕ</h3>
      <label class="settings-label" for="find-input">Что ищем?</label>
      <div class="find-controls"><input id="find-input" class="find-input" type="text" value="${escapeHTML(findQuery)}" placeholder="Введи слово или фразу" autocomplete="off"><button id="find-prev" class="panel-btn" title="Предыдущее">↑</button><button id="find-next" class="panel-btn" title="Следующее">↓</button></div>
      <p class="settings-help" id="find-count">Введи запрос — STW найдёт совпадения на открытой странице.</p></div>`;
    const input = $('#find-input');
    const runFind = (forward = true) => {
      const nextQuery = input.value.trim();
      const queryChanged = nextQuery !== findQuery;
      findQuery = nextQuery;
      if (findQuery) stw.find(findQuery, { forward, findNext: !queryChanged });
      else { stw.stopFind(); $('#find-count').textContent = 'Введи запрос — STW найдёт совпадения на открытой странице.'; }
    };
    input.addEventListener('input', () => runFind(true));
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') { event.preventDefault(); runFind(!event.shiftKey); }
      if (event.key === 'Escape') { stw.stopFind(); closePanel(); }
    });
    $('#find-prev').addEventListener('click', () => runFind(false));
    $('#find-next').addEventListener('click', () => runFind(true));
    input.focus(); input.select();
    return;
  }
  if (mode === 'settings') renderSettingsPanel(body, token);
}

function renderSettingsPanel(body = $('#panel-body'), token = ++panelRenderToken) {
  const selectedEngine = settings.searchEngine || 'yandex';
  const downloadFolder = settings.downloadPath || 'Системная папка «Загрузки»';
  const zapretPath = settings.zapretPath || 'winws.exe не выбран';
  body.innerHTML = `
    <section class="set-group"><h3>ОФОРМЛЕНИЕ / PERSONA STYLES</h3><div class="theme-pick">
      ${Object.entries(THEMES).map(([key, theme]) => `<button class="theme-opt ${settings.theme === key ? 'current' : ''}" data-theme="${key}">
        <img class="theme-preview" src="${theme.preview}" alt=""><span class="theme-opt-copy"><span class="to-name">${escapeHTML(theme.name)}</span><span class="to-desc">${escapeHTML(theme.description)}</span></span><span class="to-check">✓</span>
      </button>`).join('')}
    </div></section>
    <section class="set-group"><h3>ПОИСК И МАСШТАБ</h3>
      <div class="settings-row"><span class="settings-copy"><span class="settings-label">Поисковая система</span><span class="settings-help">Используется для запросов в адресной строке.</span></span>
        <select class="set-select" id="engine-select">${Object.entries(ENGINES).map(([key, name]) => `<option value="${key}" ${selectedEngine === key ? 'selected' : ''}>${name}</option>`).join('')}</select></div>
      <div class="settings-row"><span class="settings-copy"><span class="settings-label">Масштаб страниц</span><span class="settings-help">Работает также через Ctrl + / Ctrl −.</span></span>
        <input class="set-range" id="zoom-range" type="range" min="50" max="200" step="5" value="${Math.round((settings.zoomFactor || 1) * 100)}"><span class="range-value" id="zoom-value">${Math.round((settings.zoomFactor || 1) * 100)}%</span></div>
    </section>
    <section class="set-group"><h3>ВКЛАДКИ / ПАНЕЛЬ</h3>
      <div class="settings-row"><span class="settings-copy"><span class="settings-label">Расположение вкладок</span><span class="settings-help">Боковые панели выезжают от края окна.</span></span>
        <select class="set-select" id="tab-position-select">
          <option value="top" ${settings.tabPosition === 'top' ? 'selected' : ''}>Сверху</option>
          <option value="bottom" ${settings.tabPosition === 'bottom' ? 'selected' : ''}>Снизу</option>
          <option value="left" ${settings.tabPosition === 'left' ? 'selected' : ''}>Слева</option>
          <option value="right" ${settings.tabPosition === 'right' ? 'selected' : ''}>Справа</option>
        </select></div>
      <div class="settings-row"><span class="settings-copy"><span class="settings-label">Автоскрытие боковой панели</span><span class="settings-help">Полоска у края 5 px; наведи курсор, чтобы показать вкладки.</span></span><button class="settings-toggle ${settings.autoHideSideTabs ? 'on' : ''}" data-setting="autoHideSideTabs" aria-label="Автоскрытие боковой панели"></button></div>
    </section>
    <section class="set-group"><h3>ЗАПУСК И ЗАГРУЗКИ</h3>
      <div class="settings-row"><span class="settings-copy"><span class="settings-label">Восстанавливать вкладки</span><span class="settings-help">Открывать сайты из предыдущего сеанса.</span></span><button class="settings-toggle ${settings.restoreSession ? 'on' : ''}" data-setting="restoreSession" aria-label="Восстанавливать вкладки"></button></div>
      <div class="settings-row"><span class="settings-copy"><span class="settings-label">Спрашивать место сохранения</span><span class="settings-help">Показывать диалог для каждого файла.</span></span><button class="settings-toggle ${settings.askDownloadLocation ? 'on' : ''}" data-setting="askDownloadLocation" aria-label="Спрашивать место сохранения"></button></div>
      <div class="settings-row"><span class="settings-copy"><span class="settings-label">Папка загрузок</span><span class="settings-help path-field" title="${escapeHTML(downloadFolder)}">${escapeHTML(downloadFolder)}</span></span><button id="choose-download-path" class="path-button">ИЗМЕНИТЬ</button></div>
    </section>
    <section class="set-group"><h3>ПРИВАТНОСТЬ И УДОБСТВО</h3>
      <div class="settings-row"><span class="settings-copy"><span class="settings-label">Отправлять Do Not Track</span><span class="settings-help">Просьба сайтам не отслеживать тебя.</span></span><button class="settings-toggle ${settings.doNotTrack ? 'on' : ''}" data-setting="doNotTrack" aria-label="Отправлять Do Not Track"></button></div>
      <div class="settings-row"><span class="settings-copy"><span class="settings-label">Уменьшить анимации</span><span class="settings-help">Отключить переходы для более спокойного интерфейса.</span></span><button class="settings-toggle ${settings.reduceMotion ? 'on' : ''}" data-setting="reduceMotion" aria-label="Уменьшить анимации"></button></div>
      <div class="settings-row"><span class="settings-copy"><span class="settings-label">Блокировать рекламу и трекеры</span><span class="settings-help">Локальный фильтр известных рекламных и аналитических доменов.</span></span><button class="settings-toggle ${settings.adBlockEnabled ? 'on' : ''}" data-setting="adBlockEnabled" aria-label="Блокировать рекламу и трекеры"></button></div>
      <div class="panel-actions"><button class="panel-btn danger" id="clear-all-data">Очистить историю, cookies и кэш</button><button class="panel-btn" id="reset-settings">Сбросить настройки</button></div>
    </section>
    <section class="set-group"><h3>ОБХОД БЛОКИРОВОК / ZAPRET</h3>
      <div class="settings-row"><span class="settings-copy"><span class="settings-label">Запускать Zapret</span><span class="settings-help">Windows попросит подтверждение UAC для winws.exe и WinDivert.</span></span><button class="settings-toggle ${settings.zapretEnabled ? 'on' : ''}" data-setting="zapretEnabled" aria-label="Запускать Zapret"></button></div>
      <div class="settings-row"><span class="settings-copy"><span class="settings-label">Пресет</span><span class="settings-help">Профиль для выбранных доменов и портов.</span></span>
        <select class="set-select" id="zapret-preset">
          <option value="youtube" ${settings.zapretPreset === 'youtube' ? 'selected' : ''}>YouTube</option>
          <option value="discord" ${settings.zapretPreset === 'discord' ? 'selected' : ''}>Discord</option>
          <option value="all" ${settings.zapretPreset === 'all' ? 'selected' : ''}>Всё</option>
        </select></div>
      <div class="settings-row"><span class="settings-copy"><span class="settings-label">Исполняемый файл</span><span class="settings-help path-field" title="${escapeHTML(zapretPath)}">${escapeHTML(zapretPath)}</span></span><button id="choose-zapret-path" class="path-button">ВЫБРАТЬ</button></div>
      <div class="zapret-status" id="zapret-status" data-state="${escapeHTML(zapretStatus.state)}">${escapeHTML(zapretStatus.detail || 'Запуск не выполнялся.')}</div>
      <div class="panel-actions"><button class="panel-btn" id="zapret-restart">Перезапустить Zapret</button></div>
      <p class="settings-help zapret-warning">STW не поставляет winws.exe/WinDivert и не скачивает их. Используй только доверенную официальную сборку Zapret; запуск фильтрует сетевые пакеты, требует прав администратора и может изменить сетевое поведение системы. Закрытие STW посылает контроллеру команду остановки.</p>
    </section>
    <section class="set-group"><h3>О STW</h3><span class="settings-help">STW Browser · Chromium · История, закладки и настройки хранятся локально.</span></section>`;

  $$('.theme-opt', body).forEach((button) => button.addEventListener('click', () => switchTheme(button.dataset.theme)));
  $('#engine-select', body).addEventListener('change', async (event) => {
    settings = await stw.setSettings({ searchEngine: event.target.value });
  });
  $('#tab-position-select', body).addEventListener('change', async (event) => {
    settings = await stw.setSettings({ tabPosition: event.target.value });
    syncTabPosition();
    syncViewLayout();
  });
  $('#zapret-preset', body).addEventListener('change', async (event) => {
    settings = await stw.setSettings({ zapretPreset: event.target.value });
  });
  $('#zoom-range', body).addEventListener('input', async (event) => {
    const factor = Number(event.target.value) / 100;
    $('#zoom-value', body).textContent = `${event.target.value}%`;
    settings = { ...settings, zoomFactor: factor };
    await stw.setZoom(factor);
  });
  $$('.settings-toggle', body).forEach((button) => button.addEventListener('click', async () => {
    const key = button.dataset.setting;
    const value = !settings[key];
    button.classList.toggle('on', value);
    settings = await stw.setSettings({ [key]: value });
    if (key === 'reduceMotion') document.body.classList.toggle('reduce-motion', value);
  }));
  $('#choose-download-path', body).addEventListener('click', async () => {
    const path = await stw.chooseDownloadPath();
    if (path && panelMode === 'settings' && token === panelRenderToken) renderSettingsPanel(body, token);
  });
  $('#choose-zapret-path', body).addEventListener('click', async () => {
    const path = await stw.chooseZapretPath();
    if (path) {
      settings = { ...settings, zapretPath: path };
      if (panelMode === 'settings' && token === panelRenderToken) renderSettingsPanel(body, token);
      showToast('Путь к winws.exe сохранён.');
    }
  });
  $('#zapret-restart', body).addEventListener('click', async () => {
    await stw.restartZapret();
    showToast(settings.zapretEnabled ? 'Команда перезапуска Zapret отправлена.' : 'Сначала включи Zapret.');
  });
  $('#clear-all-data', body).addEventListener('click', clearBrowserData);
  $('#reset-settings', body).addEventListener('click', async () => {
    if (!window.confirm('Сбросить оформление, поиск и настройки браузера? История и закладки останутся.')) return;
    settings = await stw.resetSettings();
    applyTheme(settings.theme);
    if (panelMode === 'settings') renderPanel();
  });
}
async function clearBrowserData() {
  if (!window.confirm('Удалить историю, cookies, кэш и данные сайтов на этом устройстве?')) return;
  await stw.clearBrowsingData();
  historyEntries = [];
  if (panelMode === 'history' || panelMode === 'settings') renderPanel();
}

/* ── Bookmarks / downloads ───────────────────────────────────────── */
async function refreshBookmarks() {
  bookmarks = await stw.getBookmarks();
  renderQuickLinks();
  renderTabs();
}
async function toggleBookmark() {
  const tab = activeTab();
  if (!tab?.url || tab.isNewTab) return;
  if (bookmarks.some((bookmark) => bookmark.url === tab.url)) bookmarks = await stw.removeBookmark(tab.url);
  else bookmarks = await stw.addBookmark(tab.url, tab.title);
  renderQuickLinks(); renderTabs();
  if (panelMode === 'bookmarks') renderPanel();
}
function updateDownloads(data) {
  downloads = data;
  if (panelMode === 'downloads') renderPanel();
}

/* ── Top menu / chrome actions ───────────────────────────────────── */
const menu = $('#menu');
function toggleMenu(force) {
  menu.hidden = !(force ?? menu.hidden);
  if (!menu.hidden) {
    if (panelMode === 'find') stw.stopFind();
    $('#panel').hidden = true;
    $$('.panel-nav button').forEach((button) => button.classList.remove('active'));
    panelMode = null;
    syncTabPosition();
  }
  syncViewLayout();
}
$('#brand').addEventListener('click', () => { hideSuggestions(); stw.home(); });
$('#nav-back').addEventListener('click', () => stw.back());
$('#nav-forward').addEventListener('click', () => stw.forward());
$('#nav-reload').addEventListener('click', () => stw.reload());
$('#nav-home').addEventListener('click', () => stw.home());
$('#bookmark-btn').addEventListener('click', toggleBookmark);
$('#theme-btn').addEventListener('click', () => {
  const keys = Object.keys(THEMES);
  switchTheme(keys[(keys.indexOf(settings.theme) + 1) % keys.length]);
});
$('#tabs-btn').addEventListener('click', () => togglePanel('tabs'));
$('#pip-btn').addEventListener('click', togglePictureInPicture);
$('#split-btn').addEventListener('click', toggleSplitView);
$('#tab-edge-rail').addEventListener('mouseenter', () => {
  if (settings.autoHideSideTabs && ['left', 'right'].includes(settings.tabPosition) && (panelMode !== 'tabs' || $('#panel').hidden)) openPanel('tabs');
});
$('#tab-edge-rail').addEventListener('click', () => openPanel('tabs'));
$('#panel').addEventListener('mouseenter', () => clearTimeout(panelCloseTimer));
$('#panel').addEventListener('mouseleave', () => {
  if (panelMode === 'tabs' && settings.autoHideSideTabs && ['left', 'right'].includes(settings.tabPosition)) {
    clearTimeout(panelCloseTimer);
    panelCloseTimer = setTimeout(closePanel, 320);
  }
});
$('#menu-btn').addEventListener('click', (event) => { event.stopPropagation(); toggleMenu(); });
$('#panel-close').addEventListener('click', closePanel);
$$('#panel-nav button').forEach((button) => button.addEventListener('click', () => openPanel(button.dataset.panel)));
$('#win-min').addEventListener('click', () => stw.minimize());
$('#win-max').addEventListener('click', () => stw.toggleMaximize());
$('#win-close').addEventListener('click', () => stw.close());
$('#topbar').addEventListener('dblclick', (event) => {
  if (!event.target.closest('button, input, #address-wrap')) stw.toggleMaximize();
});
$('#menu').querySelectorAll('[data-action]').forEach((button) => button.addEventListener('click', () => {
  const action = button.dataset.action;
  toggleMenu(false);
  if (['history', 'bookmarks', 'downloads', 'settings'].includes(action)) openPanel(action);
  else if (action === 'newtab') stw.newTab();
  else if (action === 'find') openPanel('find');
}));
document.addEventListener('click', (event) => {
  if (!menu.hidden && !event.target.closest('#menu') && !event.target.closest('#menu-btn')) toggleMenu(false);
});

function updateWindowState(maximized) {
  const button = $('#win-max');
  button.title = maximized ? 'Восстановить' : 'Развернуть';
  button.setAttribute('aria-label', button.title);
  button.dataset.maximized = String(Boolean(maximized));
}

/* ── Keyboard shortcuts ──────────────────────────────────────────── */
document.addEventListener('keydown', (event) => {
  if (!$('#command-palette').hidden) return;
  const ctrl = event.ctrlKey || event.metaKey;
  const key = event.key.toLowerCase();
  const inInput = [address, $('#sp-search-input'), $('#command-input')].includes(document.activeElement) || document.activeElement?.tagName === 'SELECT';
  if (ctrl && key === 'k') { event.preventDefault(); openCommandPalette(); }
  else if (ctrl && event.shiftKey && key === 'p') { event.preventDefault(); togglePictureInPicture(); }
  else if (ctrl && key === 't') { event.preventDefault(); stw.newTab(); }
  else if (ctrl && key === 'w') { event.preventDefault(); if (activeTabId) stw.closeTab(activeTabId); }
  else if (ctrl && key === 'l') { event.preventDefault(); address.focus(); address.select(); }
  else if (ctrl && key === 'r') { event.preventDefault(); stw.reload(); }
  else if (ctrl && key === 'h') { event.preventDefault(); togglePanel('history'); }
  else if (ctrl && key === 'j') { event.preventDefault(); togglePanel('downloads'); }
  else if (ctrl && key === 'd') { event.preventDefault(); toggleBookmark(); }
  else if (ctrl && key === 'f') { event.preventDefault(); openPanel('find'); }
  else if (ctrl && key === ',') { event.preventDefault(); openPanel('settings'); }
  else if (event.altKey && key === 'arrowleft') { event.preventDefault(); stw.back(); }
  else if (event.altKey && key === 'arrowright') { event.preventDefault(); stw.forward(); }
  else if (ctrl && key === 'tab') {
    event.preventDefault();
    if (tabs.length) {
      const index = tabs.findIndex((tab) => tab.id === activeTabId);
      stw.activateTab(tabs[(index + (event.shiftKey ? -1 : 1) + tabs.length) % tabs.length].id);
    }
  } else if (ctrl && /^[1-9]$/.test(key)) {
    const tab = tabs[Number(key) - 1]; if (tab) stw.activateTab(tab.id);
  } else if (event.key === 'Escape') {
    if (!suggestions.hidden) hideSuggestions();
    else if (!menu.hidden) toggleMenu(false);
    else if (panelMode) closePanel();
  } else if (!inInput && !$('#startpage').hidden && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
    event.preventDefault();
    const direction = event.key === 'ArrowDown' ? 1 : -1;
    selectedHomeIndex = (selectedHomeIndex + direction + HOME_COMMANDS.length) % HOME_COMMANDS.length;
    $$('.home-command').forEach((button, index) => button.classList.toggle('selected', index === selectedHomeIndex));
  } else if (!inInput && !$('#startpage').hidden && event.key === 'Enter') {
    const action = HOME_COMMANDS[selectedHomeIndex]?.action;
    if (action) dispatchHomeAction(action);
  }
});
window.addEventListener('resize', syncViewLayout);

/* ── Events from Electron's main process ──────────────────────────── */
stw.onTabsUpdated((data) => {
  tabs = data.tabs;
  activeTabId = data.activeTabId;
  splitView = Boolean(data.splitView);
  splitTabIds = data.splitTabIds || [];
  renderTabs();
  if (!$('#command-palette').hidden) renderCommandResults();
});
stw.onDownloadsUpdated(updateDownloads);
stw.onSettingsUpdated((data) => {
  const previous = settings;
  settings = data;
  applyTheme(data.theme);
  const visibleSettingChanged = ['theme', 'searchEngine', 'downloadPath', 'askDownloadLocation', 'restoreSession', 'doNotTrack', 'reduceMotion', 'tabPosition', 'autoHideSideTabs', 'adBlockEnabled', 'zapretEnabled', 'zapretPreset', 'zapretPath']
    .some((key) => previous[key] !== data[key]);
  syncTabPosition();
  syncViewLayout();
  if (!$('#command-palette').hidden) renderCommandResults();
  if (panelMode === 'settings' && visibleSettingChanged) renderPanel();
});
stw.onZapretStatus((data) => {
  zapretStatus = data || zapretStatus;
  const status = $('#zapret-status');
  if (status) { status.dataset.state = zapretStatus.state || 'stopped'; status.textContent = zapretStatus.detail || 'Нет статуса.'; }
});
stw.onWindowState(updateWindowState);
stw.onFocusAddress(() => { address.focus(); address.select(); });
stw.onOpenPanel((mode) => openPanel(mode));
stw.onOpenFind(() => openPanel('find'));
stw.onOpenCommandPalette(openCommandPalette);
stw.onToggleBookmark(toggleBookmark);
stw.onFindResult((result) => {
  const counter = $('#find-count');
  if (counter) counter.textContent = result.matches
    ? `Совпадение ${result.activeMatchOrdinal} из ${result.matches}`
    : 'Совпадений не найдено.';
});

/* ── Start ───────────────────────────────────────────────────────── */
(async function init() {
  settings = await stw.getSettings();
  applyTheme(settings.theme);
  renderHomeMenu();
  renderThemePips();
  await stw.setLayout(HEADER_HEIGHT);
  zapretStatus = await stw.getZapretStatus();
  downloads = await stw.getDownloads();
  bookmarks = await stw.getBookmarks();
  renderQuickLinks();
  renderTabs();
  syncTabPosition();
  syncViewLayout();
  updateWindowState(await stw.isMaximized());
})();
