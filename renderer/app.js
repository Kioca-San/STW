'use strict';

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const HEADER_HEIGHT = 66;

const THEMES = {
  p3: {
    name: 'Persona 3 Reload', short: 'P3 / BLUE HOUR',
    kicker: 'THE SEA OF THE HEART', tagline: 'Погрузись в море открытий',
    preview: '../assets/persona-menu-p3.jpg',
    description: 'Синий океан · циан · лунный свет',
  },
  p4: {
    name: 'Persona 4 Revival', short: 'P4 / MIDNIGHT CHANNEL',
    kicker: 'MIDNIGHT CHANNEL', tagline: 'Найди свой следующий канал',
    preview: '../assets/persona-menu-p4.jpg',
    description: 'Золото · телевизионный шум · ретро-поп',
  },
  p5: {
    name: 'Persona 5 Royal', short: 'P5 / TAKE YOUR HEART',
    kicker: 'TAKE YOUR HEART', tagline: 'Вырвись за пределы привычного',
    preview: '../assets/persona-menu-p5.jpg',
    description: 'Алый · графика · дерзкий контраст',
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
let settings = { theme: 'p3', searchEngine: 'yandex', zoomFactor: 1 };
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

const activeTab = () => tabs.find((tab) => tab.id === activeTabId) || null;

/* ── Native WebContentsView layout / browser chrome ──────────────── */
function syncViewLayout() {
  const panelVisible = Boolean(panelMode && !$('#panel').hidden);
  const panelWidth = panelVisible ? Math.min(440, Math.max(0, window.innerWidth - 320)) : 0;
  const popoverVisible = !$('#menu').hidden || !$('#suggestions').hidden || themeWipeActive;
  stw.setViewLayout(!popoverVisible, panelWidth);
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
  $('#theme-footer').textContent = THEMES[theme].short;
  renderThemePips();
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
  panelMode = mode;
  $('#menu').hidden = true;
  $('#panel').hidden = false;
  const [title, subtitle, eyebrow] = PANEL_COPY[mode];
  $('#panel-title').textContent = title;
  $('#panel-subtitle').textContent = subtitle;
  $('#panel-eyebrow').textContent = eyebrow;
  $$('.panel-nav button').forEach((button) => button.classList.toggle('active', button.dataset.panel === mode));
  syncViewLayout();
  renderPanel();
}
function closePanel() {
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
    <div class="list-item ${tab.id === activeTabId ? 'active' : ''}" data-tab-id="${tab.id}" style="animation-delay:${Math.min(index * 22, 260)}ms">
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
    <section class="set-group"><h3>ЗАПУСК И ЗАГРУЗКИ</h3>
      <div class="settings-row"><span class="settings-copy"><span class="settings-label">Восстанавливать вкладки</span><span class="settings-help">Открывать сайты из предыдущего сеанса.</span></span><button class="settings-toggle ${settings.restoreSession ? 'on' : ''}" data-setting="restoreSession" aria-label="Восстанавливать вкладки"></button></div>
      <div class="settings-row"><span class="settings-copy"><span class="settings-label">Спрашивать место сохранения</span><span class="settings-help">Показывать диалог для каждого файла.</span></span><button class="settings-toggle ${settings.askDownloadLocation ? 'on' : ''}" data-setting="askDownloadLocation" aria-label="Спрашивать место сохранения"></button></div>
      <div class="settings-row"><span class="settings-copy"><span class="settings-label">Папка загрузок</span><span class="settings-help path-field" title="${escapeHTML(downloadFolder)}">${escapeHTML(downloadFolder)}</span></span><button id="choose-download-path" class="path-button">ИЗМЕНИТЬ</button></div>
    </section>
    <section class="set-group"><h3>ПРИВАТНОСТЬ И УДОБСТВО</h3>
      <div class="settings-row"><span class="settings-copy"><span class="settings-label">Отправлять Do Not Track</span><span class="settings-help">Просьба сайтам не отслеживать тебя.</span></span><button class="settings-toggle ${settings.doNotTrack ? 'on' : ''}" data-setting="doNotTrack" aria-label="Отправлять Do Not Track"></button></div>
      <div class="settings-row"><span class="settings-copy"><span class="settings-label">Уменьшить анимации</span><span class="settings-help">Отключить переходы для более спокойного интерфейса.</span></span><button class="settings-toggle ${settings.reduceMotion ? 'on' : ''}" data-setting="reduceMotion" aria-label="Уменьшить анимации"></button></div>
      <div class="panel-actions"><button class="panel-btn danger" id="clear-all-data">Очистить историю, cookies и кэш</button><button class="panel-btn" id="reset-settings">Сбросить настройки</button></div>
    </section>
    <section class="set-group"><h3>О STW</h3><span class="settings-help">STW Browser · Chromium · Персональные данные хранятся на этом устройстве.</span></section>`;

  $$('.theme-opt', body).forEach((button) => button.addEventListener('click', () => switchTheme(button.dataset.theme)));
  $('#engine-select', body).addEventListener('change', async (event) => {
    settings = await stw.setSettings({ searchEngine: event.target.value });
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
$('#menu-btn').addEventListener('click', (event) => { event.stopPropagation(); toggleMenu(); });
$('#panel-close').addEventListener('click', closePanel);
$$('#panel-nav button').forEach((button) => button.addEventListener('click', () => openPanel(button.dataset.panel)));
$('#win-min').addEventListener('click', () => stw.minimize());
$('#win-max').addEventListener('click', () => stw.toggleMaximize());
$('#win-close').addEventListener('click', () => stw.close());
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
  const ctrl = event.ctrlKey || event.metaKey;
  const key = event.key.toLowerCase();
  const inInput = [address, $('#sp-search-input')].includes(document.activeElement) || document.activeElement?.tagName === 'SELECT';
  if (ctrl && key === 't') { event.preventDefault(); stw.newTab(); }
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
  renderTabs();
});
stw.onDownloadsUpdated(updateDownloads);
stw.onSettingsUpdated((data) => {
  const previous = settings;
  settings = data;
  applyTheme(data.theme);
  const visibleSettingChanged = ['theme', 'searchEngine', 'downloadPath', 'askDownloadLocation', 'restoreSession', 'doNotTrack', 'reduceMotion']
    .some((key) => previous[key] !== data[key]);
  if (panelMode === 'settings' && visibleSettingChanged) renderPanel();
});
stw.onWindowState(updateWindowState);
stw.onFocusAddress(() => { address.focus(); address.select(); });
stw.onOpenPanel((mode) => openPanel(mode));
stw.onOpenFind(() => openPanel('find'));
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
  downloads = await stw.getDownloads();
  bookmarks = await stw.getBookmarks();
  renderQuickLinks();
  renderTabs();
  updateWindowState(await stw.isMaximized());
})();
