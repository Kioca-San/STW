'use strict';
/* STW Browser — renderer */

const $ = (sel) => document.querySelector(sel);
const HEADER_HEIGHT = 126; // titlebar 38 + tabstrip 42 + toolbar 46

const THEMES = {
  p3: { name: 'Persona 3 Reload', desc: 'Глубокий синий · море сердца', sub: 'SEA OF THE HEART', colors: ['#04091a', '#35c4ff', '#ff5a5a'] },
  p4: { name: 'Persona 4 Revival', desc: 'Жёлтый · ретро-ТВ Midnight Channel', sub: 'MIDNIGHT CHANNEL', colors: ['#171204', '#ffd21f', '#ff7a1a', '#3ddc84'] },
  p5: { name: 'Persona 5 Royal', desc: 'Красный/чёрный · дерзкий панк', sub: 'TAKE YOUR HEART', colors: ['#0a0a0a', '#e60012', '#ffffff'] },
};
const ENGINES = { google: 'Google', duckduckgo: 'DuckDuckGo', bing: 'Bing', yandex: 'Яндекс' };
const QUICK_LINKS = [
  { name: 'YouTube', url: 'https://www.youtube.com', letter: '▶' },
  { name: 'GitHub', url: 'https://github.com', letter: 'G' },
  { name: 'Wikipedia', url: 'https://ru.wikipedia.org', letter: 'W' },
  { name: 'Twitch', url: 'https://www.twitch.tv', letter: 'T' },
  { name: 'Steam', url: 'https://store.steampowered.com', letter: 'S' },
  { name: 'Яндекс', url: 'https://yandex.ru', letter: 'Я' },
];

let tabs = [];
let activeTabId = null;
let settings = { theme: 'p3', searchEngine: 'google' };
let panelMode = null; // 'history' | 'downloads' | 'bookmarks' | 'settings' | null
let downloads = [];
let bookmarks = [];
let suggIndex = -1;
let suggItems = [];
let progressTimer = null;
let themeWipeActive = false;

const activeTab = () => tabs.find((t) => t.id === activeTabId) || null;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hostOf = (url) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url || ''; } };
const letterOf = (t) => (t.title && t.title.trim() ? t.title.trim()[0].toUpperCase() : (hostOf(t.url)[0] || 'S').toUpperCase());

function faviconHTML(t, cls = 'favicon') {
  if (t.favicon) return `<span class="${cls}"><img src="${esc(t.favicon)}" alt=""></span>`;
  return `<span class="${cls}">${esc(letterOf(t))}</span>`;
}

/* ---------------------------------------------------------------- */
/* Tabs                                                              */
/* ---------------------------------------------------------------- */
function renderTabs() {
  const wrap = $('#tabs');
  wrap.innerHTML = tabs.map((t) => `
    <div class="tab ${t.id === activeTabId ? 'active' : ''}" data-id="${t.id}" title="${esc(t.title)}">
      ${t.loading ? '<span class="spinner"></span>' : faviconHTML(t)}
      <span class="tab-title">${esc(t.title || 'Новая вкладка')}</span>
      <button class="tab-close" data-close="${t.id}" title="Закрыть вкладку">
        <svg viewBox="0 0 12 12"><path d="M1.5 1.5 L10.5 10.5 M10.5 1.5 L1.5 10.5"/></svg>
      </button>
    </div>`).join('');

  wrap.querySelectorAll('.tab').forEach((el) => {
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-close]')) return;
      stw.activateTab(Number(el.dataset.id));
    });
  });
  wrap.querySelectorAll('[data-close]').forEach((btn) => {
    btn.addEventListener('click', () => stw.closeTab(Number(btn.dataset.close)));
  });

  const t = activeTab();
  $('#nav-back').disabled = !(t && t.canGoBack);
  $('#nav-forward').disabled = !(t && t.canGoForward);
  $('#nav-reload').disabled = !t || t.isNewTab;

  // address bar
  const addr = $('#address');
  if (document.activeElement !== addr) {
    addr.value = t && !t.isNewTab ? t.url : '';
  }
  // lock icon
  const lock = $('#lock-icon');
  lock.classList.toggle('insecure', !!(t && t.url && !t.url.startsWith('https://')));
  lock.title = t && t.url ? (t.url.startsWith('https://') ? 'Защищённое соединение' : 'Незащищённое соединение') : 'STW';

  // Keep native page content behind any renderer overlays.
  $('#startpage').hidden = !(t && t.isNewTab);
  syncViewVisibility();

  updateBookmarkBtn();
  updateProgress(t);
}

function updateProgress(t) {
  const bar = $('#progress-bar');
  clearTimeout(progressTimer);
  if (t && t.loading) {
    bar.className = 'loading';
  } else {
    if (bar.classList.contains('loading')) {
      bar.className = 'done';
      progressTimer = setTimeout(() => { bar.className = ''; }, 700);
    } else {
      bar.className = '';
    }
  }
}

/* ---------------------------------------------------------------- */
/* Address bar + suggestions                                         */
/* ---------------------------------------------------------------- */
const addrInput = $('#address');
const suggBox = $('#suggestions');
let suggTimer = null;

function syncViewVisibility() {
  const overlayOpen = !!panelMode || !$('#menu').hidden || !suggBox.hidden || themeWipeActive;
  stw.setViewVisible(!overlayOpen);
}

function setViewVisible(v) {
  if (!v) stw.setViewVisible(false);
  else syncViewVisibility();
}

function hideSuggestions() {
  suggBox.hidden = true;
  suggItems = [];
  suggIndex = -1;
  syncViewVisibility();
}

async function showSuggestions(q) {
  if (!q.trim()) { hideSuggestions(); return; }
  const items = await stw.searchHistory(q);
  suggItems = items;
  suggIndex = -1;
  if (!items.length) { hideSuggestions(); return; }
  suggBox.innerHTML = items.map((e, i) => `
    <div class="sugg-item" data-i="${i}">
      <span class="sugg-ico">${esc((e.title || e.url)[0]?.toUpperCase() || 'S')}</span>
      <span class="sugg-title">${esc(e.title || e.url)}</span>
      <span class="sugg-url">${esc(hostOf(e.url))}</span>
    </div>`).join('');
  suggBox.hidden = false;
  syncViewVisibility(); // dropdown overlays the native view area
  suggBox.querySelectorAll('.sugg-item').forEach((el) => {
    el.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const item = suggItems[Number(el.dataset.i)];
      hideSuggestions();
      stw.go(item.url);
    });
  });
}

addrInput.addEventListener('focus', () => addrInput.select());
addrInput.addEventListener('input', () => {
  clearTimeout(suggTimer);
  suggTimer = setTimeout(() => showSuggestions(addrInput.value), 120);
});
addrInput.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    if (suggBox.hidden || !suggItems.length) return;
    e.preventDefault();
    suggIndex = e.key === 'ArrowDown'
      ? Math.min(suggIndex + 1, suggItems.length - 1)
      : Math.max(suggIndex - 1, -1);
    suggBox.querySelectorAll('.sugg-item').forEach((el, i) => el.classList.toggle('sel', i === suggIndex));
    if (suggIndex >= 0) addrInput.value = suggItems[suggIndex].url;
  } else if (e.key === 'Enter') {
    e.preventDefault();
    const val = addrInput.value;
    hideSuggestions();
    if (val.trim()) stw.go(val);
    addrInput.blur();
  } else if (e.key === 'Escape') {
    hideSuggestions();
    addrInput.blur();
  }
});
addrInput.addEventListener('blur', () => setTimeout(hideSuggestions, 120));

/* ---------------------------------------------------------------- */
/* Start page                                                        */
/* ---------------------------------------------------------------- */
function tickClock() {
  const now = new Date();
  $('#sp-clock').textContent = now.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  $('#sp-date').textContent = now.toLocaleDateString('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' });
}
setInterval(tickClock, 1000);
tickClock();

$('#sp-search').addEventListener('submit', (e) => {
  e.preventDefault();
  const v = $('#sp-search-input').value;
  if (v.trim()) stw.go(v);
});

function renderQuickLinks() {
  $('#sp-links').innerHTML = QUICK_LINKS.map((l) => `
    <button class="sp-link" data-url="${l.url}">
      <span class="tile">${esc(l.letter)}</span>${esc(l.name)}
    </button>`).join('');
  $('#sp-links').querySelectorAll('.sp-link').forEach((el) => {
    el.addEventListener('click', () => stw.go(el.dataset.url));
  });
}

function renderThemeCards() {
  $('#sp-themes').innerHTML = Object.entries(THEMES).map(([key, th]) => `
    <button class="theme-card ${settings.theme === key ? 'current' : ''}" data-theme="${key}">
      <span class="dots">${th.colors.map((c) => `<i style="background:${c}"></i>`).join('')}</span>
      ${esc(th.name)}
    </button>`).join('');
  $('#sp-themes').querySelectorAll('.theme-card').forEach((el) => {
    el.addEventListener('click', () => switchTheme(el.dataset.theme));
  });
}

/* ---------------------------------------------------------------- */
/* Theme switching                                                   */
/* ---------------------------------------------------------------- */
function applyTheme(key) {
  document.body.dataset.theme = key;
  $('#brand-sub').textContent = THEMES[key].sub;
  $('#sp-logo-sub').textContent = THEMES[key].sub;
  renderThemeCards();
}

function switchTheme(key) {
  if (settings.theme === key || themeWipeActive || !THEMES[key]) return;
  themeWipeActive = true;
  syncViewVisibility();
  const wipe = $('#wipe');
  wipe.hidden = false;
  // restart CSS animation
  void wipe.offsetWidth;
  wipe.style.animation = 'none';
  void wipe.offsetWidth;
  wipe.style.animation = '';
  setTimeout(() => {
    applyTheme(key);
    settings = { ...settings, theme: key };
    stw.setSettings({ theme: key });
  }, 320);
  setTimeout(() => {
    wipe.hidden = true;
    themeWipeActive = false;
    syncViewVisibility();
  }, 720);
}

/* ---------------------------------------------------------------- */
/* Panels                                                            */
/* ---------------------------------------------------------------- */
const PANEL_TITLES = { history: 'История', downloads: 'Загрузки', bookmarks: 'Закладки', settings: 'Настройки' };

function openPanel(mode) {
  panelMode = mode;
  $('#panel-title').textContent = PANEL_TITLES[mode];
  $('#panel').hidden = false;
  setViewVisible(false);
  $('#history-btn').classList.toggle('active', mode === 'history');
  $('#downloads-btn').classList.toggle('active', mode === 'downloads');
  renderPanel();
}
function closePanel() {
  panelMode = null;
  $('#panel').hidden = true;
  $('#history-btn').classList.remove('active');
  $('#downloads-btn').classList.remove('active');
  setViewVisible(true);
}
function togglePanel(mode) { panelMode === mode ? closePanel() : openPanel(mode); }

const fmtSize = (b) => {
  if (!b && b !== 0) return '';
  if (b < 1024) return b + ' Б';
  if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' КБ';
  return (b / 1024 / 1024).toFixed(1) + ' МБ';
};
const fmtTime = (ts) => new Date(ts).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

async function renderPanel() {
  const body = $('#panel-body');
  if (panelMode === 'history') {
    const items = await stw.getHistory();
    body.innerHTML = `
      <div class="panel-actions">
        <button class="panel-btn danger" id="hist-clear">Очистить историю</button>
      </div>
      ${items.length ? items.map((e) => `
        <div class="list-item" data-url="${esc(e.url)}" style="animation-delay:${Math.min(items.indexOf(e) * 18, 300)}ms">
          <span class="li-ico">${esc((e.title || e.url)[0]?.toUpperCase() || 'S')}</span>
          <span class="li-main">
            <span class="li-title">${esc(e.title || e.url)}</span>
            <span class="li-sub">${esc(e.url)} · ${fmtTime(e.time)}${e.visits > 1 ? ` · ×${e.visits}` : ''}</span>
          </span>
          <button class="li-act" data-del="${esc(e.url)}" title="Удалить">
            <svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V5h6v2m-8 0l1 13h8l1-13" stroke-width="1.8"/></svg>
          </button>
        </div>`).join('')
      : '<div class="panel-empty">История пуста.<br>Посетите пару сайтов — и они появятся здесь.</div>'}`;
    body.querySelectorAll('.list-item').forEach((el) => {
      el.addEventListener('click', (e) => {
        if (e.target.closest('[data-del]')) return;
        stw.go(el.dataset.url);
      });
    });
    body.querySelectorAll('[data-del]').forEach((btn) => {
      btn.addEventListener('click', async () => { await stw.removeHistory(btn.dataset.del); renderPanel(); });
    });
    const clearBtn = $('#hist-clear');
    if (clearBtn) clearBtn.addEventListener('click', async () => { await stw.clearHistory(); renderPanel(); });
  }

  if (panelMode === 'downloads') {
    const items = downloads;
    body.innerHTML = `
      <div class="panel-actions">
        <button class="panel-btn danger" id="dl-clear">Очистить список</button>
      </div>
      ${items.length ? items.map((d) => {
        const pct = d.total ? Math.round((d.received / d.total) * 100) : 0;
        const stateTxt = d.state === 'completed' ? 'Готово'
          : d.state === 'cancelled' ? 'Отменено'
          : d.state === 'interrupted' ? 'Прервано'
          : `Загрузка… ${pct}%`;
        return `
        <div class="list-item" data-id="${d.id}">
          <span class="li-ico">↓</span>
          <span class="li-main">
            <span class="li-title">${esc(d.filename)}</span>
            ${d.state === 'progressing' ? `<span class="dl-progress"><i style="width:${pct}%"></i></span>` : ''}
            <span class="dl-state ${d.state === 'completed' ? 'done' : d.state !== 'progressing' ? 'err' : ''}">
              ${stateTxt} · ${fmtSize(d.received)}${d.total ? ' / ' + fmtSize(d.total) : ''}
            </span>
          </span>
          ${d.state === 'completed' ? `<button class="li-act" data-folder="${d.id}" title="Показать в папке" style="opacity:1">
            <svg viewBox="0 0 24 24"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" stroke-width="1.8"/></svg>
          </button>` : ''}
        </div>`;
      }).join('')
      : '<div class="panel-empty">Загрузок пока нет.<br>Файлы, скачанные из интернета, появятся здесь.</div>'}`;
    body.querySelectorAll('.list-item').forEach((el) => {
      el.addEventListener('click', (e) => {
        if (e.target.closest('[data-folder]')) return;
        stw.openDownload(el.dataset.id);
      });
    });
    body.querySelectorAll('[data-folder]').forEach((btn) => {
      btn.addEventListener('click', () => stw.showDownloadInFolder(btn.dataset.folder));
    });
    const clearBtn = $('#dl-clear');
    if (clearBtn) clearBtn.addEventListener('click', async () => { await stw.clearDownloads(); });
  }

  if (panelMode === 'bookmarks') {
    const items = bookmarks;
    body.innerHTML = items.length ? items.map((b) => `
      <div class="list-item" data-url="${esc(b.url)}">
        <span class="li-ico">★</span>
        <span class="li-main">
          <span class="li-title">${esc(b.title || b.url)}</span>
          <span class="li-sub">${esc(b.url)}</span>
        </span>
        <button class="li-act" data-del="${esc(b.url)}" title="Удалить">
          <svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V5h6v2m-8 0l1 13h8l1-13" stroke-width="1.8"/></svg>
        </button>
      </div>`).join('')
    : '<div class="panel-empty">Закладок пока нет.<br>Нажмите на звёздочку в адресной строке (Ctrl+D), чтобы добавить страницу.</div>';
    body.querySelectorAll('.list-item').forEach((el) => {
      el.addEventListener('click', (e) => {
        if (e.target.closest('[data-del]')) return;
        stw.go(el.dataset.url);
      });
    });
    body.querySelectorAll('[data-del]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        bookmarks = await stw.removeBookmark(btn.dataset.del);
        updateBookmarkBtn();
        renderPanel();
      });
    });
  }

  if (panelMode === 'settings') {
    body.innerHTML = `
      <div class="set-group">
        <h3>ТЕМА ОФОРМЛЕНИЯ</h3>
        <div class="theme-pick">
          ${Object.entries(THEMES).map(([key, th]) => `
            <div class="theme-opt ${settings.theme === key ? 'current' : ''}" data-theme="${key}">
              <span class="swatches">${th.colors.map((c) => `<i style="background:${c}"></i>`).join('')}</span>
              <span>
                <span class="to-name">${esc(th.name)}</span>
                <span class="to-desc">${esc(th.desc)}</span>
              </span>
              <span class="to-check"><svg viewBox="0 0 24 24"><path d="M4 12.5l5 5L20 6.5"/></svg></span>
            </div>`).join('')}
        </div>
      </div>
      <div class="set-group">
        <h3>ПОИСКОВАЯ СИСТЕМА</h3>
        <select class="set-select" id="engine-select">
          ${Object.entries(ENGINES).map(([k, v]) => `<option value="${k}" ${settings.searchEngine === k ? 'selected' : ''}>${v}</option>`).join('')}
        </select>
      </div>
      <div class="set-group">
        <h3>О ПРОГРАММЕ</h3>
        <div class="panel-empty" style="text-align:left;padding:6px 4px">
          STW Browser 1.0<br>Движок: Chromium (Electron)<br>Темы: Persona 3 Reload · Persona 4 Revival · Persona 5 Royal
        </div>
      </div>`;
    body.querySelectorAll('.theme-opt').forEach((el) => {
      el.addEventListener('click', () => { switchTheme(el.dataset.theme); setTimeout(renderPanel, 760); });
    });
    $('#engine-select').addEventListener('change', async (e) => {
      settings = { ...settings, searchEngine: e.target.value };
      await stw.setSettings({ searchEngine: e.target.value });
    });
  }
}

function updateDownloadsUI() {
  const active = downloads.filter((d) => d.state === 'progressing').length;
  const badge = $('#dl-badge');
  badge.hidden = active === 0;
  badge.textContent = active;
  if (panelMode === 'downloads') renderPanel();
}

async function refreshBookmarks() {
  bookmarks = await stw.getBookmarks();
  updateBookmarkBtn();
}
function updateBookmarkBtn() {
  const t = activeTab();
  const saved = !!(t && t.url && bookmarks.some((b) => b.url === t.url));
  $('#bookmark-btn').classList.toggle('saved', saved);
}
async function toggleBookmark() {
  const t = activeTab();
  if (!t || !t.url) return;
  if (bookmarks.some((b) => b.url === t.url)) {
    bookmarks = await stw.removeBookmark(t.url);
  } else {
    bookmarks = await stw.addBookmark(t.url, t.title);
  }
  updateBookmarkBtn();
  if (panelMode === 'bookmarks') renderPanel();
}

/* ---------------------------------------------------------------- */
/* Menu                                                              */
/* ---------------------------------------------------------------- */
const menu = $('#menu');
function toggleMenu(force) {
  const show = force !== undefined ? force : menu.hidden;
  menu.hidden = !show;
  if (show) setViewVisible(false);
  else if (!panelMode) setViewVisible(true);
}
$('#menu-btn').addEventListener('click', (e) => { e.stopPropagation(); toggleMenu(); });
document.addEventListener('click', (e) => {
  if (!menu.hidden && !e.target.closest('#menu')) toggleMenu(false);
});
menu.querySelectorAll('button[data-action]').forEach((btn) => {
  btn.addEventListener('click', () => {
    toggleMenu(false);
    const a = btn.dataset.action;
    if (a === 'history') openPanel('history');
    else if (a === 'downloads') openPanel('downloads');
    else if (a === 'bookmarks') openPanel('bookmarks');
    else if (a === 'settings') openPanel('settings');
    else if (a === 'newtab') stw.newTab();
    else if (a === 'reload') stw.reload();
  });
});

/* ---------------------------------------------------------------- */
/* Toolbar buttons                                                   */
/* ---------------------------------------------------------------- */
$('#nav-back').addEventListener('click', () => stw.back());
$('#nav-forward').addEventListener('click', () => stw.forward());
$('#nav-reload').addEventListener('click', () => stw.reload());
$('#nav-home').addEventListener('click', () => stw.home());
$('#new-tab-btn').addEventListener('click', () => stw.newTab());
$('#history-btn').addEventListener('click', () => togglePanel('history'));
$('#downloads-btn').addEventListener('click', () => togglePanel('downloads'));
$('#panel-close').addEventListener('click', closePanel);
$('#bookmark-btn').addEventListener('click', toggleBookmark);
$('#theme-btn').addEventListener('click', () => {
  const keys = Object.keys(THEMES);
  switchTheme(keys[(keys.indexOf(settings.theme) + 1) % keys.length]);
});

/* ---------------------------------------------------------------- */
/* Window controls                                                   */
/* ---------------------------------------------------------------- */
function updateWindowState(maximized) {
  const button = $('#win-max');
  button.title = maximized ? 'Восстановить' : 'Развернуть';
  button.setAttribute('aria-label', button.title);
  button.dataset.maximized = String(!!maximized);
}
stw.onWindowState(updateWindowState);
$('#win-min').addEventListener('click', () => stw.minimize());
$('#win-max').addEventListener('click', () => stw.toggleMaximize());
$('#win-close').addEventListener('click', () => stw.close());
$('#titlebar-drag').addEventListener('dblclick', () => stw.toggleMaximize());
$('#brand').addEventListener('dblclick', () => stw.toggleMaximize());

/* ---------------------------------------------------------------- */
/* Keyboard shortcuts (UI focused)                                   */
/* ---------------------------------------------------------------- */
document.addEventListener('keydown', (e) => {
  const ctrl = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();
  const inInput = document.activeElement === addrInput || document.activeElement === $('#sp-search-input');
  if (ctrl && key === 't') { e.preventDefault(); stw.newTab(); }
  else if (ctrl && key === 'w') { e.preventDefault(); if (activeTabId) stw.closeTab(activeTabId); }
  else if (ctrl && key === 'l') { e.preventDefault(); addrInput.focus(); }
  else if (ctrl && key === 'r') { e.preventDefault(); stw.reload(); }
  else if (ctrl && key === 'h') { e.preventDefault(); togglePanel('history'); }
  else if (ctrl && key === 'j') { e.preventDefault(); togglePanel('downloads'); }
  else if (ctrl && key === 'd') { e.preventDefault(); toggleBookmark(); }
  else if (e.altKey && key === 'arrowleft') { e.preventDefault(); stw.back(); }
  else if (e.altKey && key === 'arrowright') { e.preventDefault(); stw.forward(); }
  else if (ctrl && key === 'tab') {
    e.preventDefault();
    if (!tabs.length) return;
    const idx = tabs.findIndex((t) => t.id === activeTabId);
    const next = tabs[(idx + (e.shiftKey ? -1 : 1) + tabs.length) % tabs.length];
    stw.activateTab(next.id);
  } else if (ctrl && /^[1-9]$/.test(key)) {
    const t = tabs[Number(key) - 1];
    if (t) stw.activateTab(t.id);
  } else if (key === 'escape' && panelMode) {
    closePanel();
  }
  void inInput;
});

/* ---------------------------------------------------------------- */
/* Events from main process                                          */
/* ---------------------------------------------------------------- */
stw.onTabsUpdated((data) => {
  tabs = data.tabs;
  activeTabId = data.activeTabId;
  renderTabs();
});
stw.onDownloadsUpdated((data) => {
  downloads = data;
  updateDownloadsUI();
});
stw.onSettingsUpdated((data) => {
  settings = data;
  applyTheme(data.theme);
});
stw.onFocusAddress(() => { addrInput.focus(); addrInput.select(); });
stw.onOpenPanel((name) => openPanel(name));
stw.onToggleBookmark(() => toggleBookmark());

/* ---------------------------------------------------------------- */
/* Init                                                              */
/* ---------------------------------------------------------------- */
(async function init() {
  settings = await stw.getSettings();
  updateWindowState(await stw.isMaximized());
  applyTheme(settings.theme);
  renderQuickLinks();
  stw.setLayout(HEADER_HEIGHT);
  downloads = await stw.getDownloads();
  updateDownloadsUI();
  await refreshBookmarks();
})();
