import * as auth from '../api/auth.js';
import { isGuest } from '../mode.js';
import { createMenuItem, createSubmenu, createSubmenuTrigger, showMenuAt } from './menu.js';
import { PROGRESS_LABELS, PROGRESS_ORDER } from './progress.js';
import { refreshSideNav } from './side-nav.js';
import { showSettingsDialog } from './settings-dialog.js';
import { downloadAccountExport } from './project-dialogs.js';
import { showTeamsDialog } from './teams-dialog.js';

const THEME_KEY = 'pond-theme';
const STATUS_FILTER_KEY = 'pond-status-filter';

function getTheme() {
  return localStorage.getItem(THEME_KEY) || 'system';
}

function applyTheme(theme) {
  const root = document.documentElement;
  if (theme === 'system') {
    root.removeAttribute('data-theme');
    localStorage.removeItem(THEME_KEY);
  } else {
    root.dataset.theme = theme;
    localStorage.setItem(THEME_KEY, theme);
  }
}

const THEMES = ['system', 'dark', 'light'];

function themeOptions(currentTheme) {
  return THEMES.map(value => ({
    label: value[0].toUpperCase() + value.slice(1),
    onClick: () => applyTheme(value),
    active: currentTheme === value,
  }));
}

let currentFilterSet = null;

function loadStoredFilter() {
  try {
    const raw = localStorage.getItem(STATUS_FILTER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const valid = parsed.filter(status => PROGRESS_ORDER.includes(status));
    return valid.length && valid.length < PROGRESS_ORDER.length ? new Set(valid) : null;
  } catch {
    return null;
  }
}

function persistFilter(activeSet) {
  if (!activeSet) localStorage.removeItem(STATUS_FILTER_KEY);
  else localStorage.setItem(STATUS_FILTER_KEY, JSON.stringify([...activeSet]));
}

function createFilterItem(status, activeSet, onChange) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'popover-btn' + (activeSet.has(status) ? ' active' : '');
  btn.textContent = PROGRESS_LABELS[status];
  btn.addEventListener('click', () => {
    if (activeSet.has(status)) activeSet.delete(status);
    else activeSet.add(status);
    btn.classList.toggle('active', activeSet.has(status));
    onChange();
  });
  return btn;
}

function showFilterMenu(filterBtn, onFilterChange) {
  const menu = document.createElement('menu');
  menu.setAttribute('popover', 'auto');
  menu.className = 'popover';

  const activeSet = new Set(currentFilterSet ?? PROGRESS_ORDER);

  const notify = () => {
    currentFilterSet = activeSet.size === PROGRESS_ORDER.length ? null : new Set(activeSet);
    persistFilter(currentFilterSet);
    filterBtn.classList.toggle('active', currentFilterSet !== null);
    onFilterChange?.(currentFilterSet);
  };

  for (const status of PROGRESS_ORDER) menu.appendChild(createFilterItem(status, activeSet, notify));

  const divider = document.createElement('hr');
  divider.className = 'popover-divider';
  menu.appendChild(divider);

  menu.appendChild(
    createMenuItem(
      'Show all',
      () => {
        currentFilterSet = null;
        persistFilter(null);
        filterBtn.classList.remove('active');
        onFilterChange?.(null);
      },
      menu
    )
  );

  document.body.appendChild(menu);

  const rect = filterBtn.getBoundingClientRect();
  menu.style.top = `${rect.bottom + 4}px`;
  menu.style.left = 'auto';
  menu.style.right = `${window.innerWidth - rect.right}px`;

  menu.addEventListener('toggle', e => {
    if (e.newState === 'closed') menu.remove();
  });

  menu.showPopover();
}

const NARROW_QUERY = '(max-width: 640px)';

function createThemeSubmenuNarrow(currentTheme, menu, mainItems) {
  const trigger = createSubmenuTrigger('Theme');

  const backBtn = document.createElement('button');
  backBtn.type = 'button';
  backBtn.className = 'popover-btn popover-back';

  const backArrow = document.createElement('span');
  backArrow.className = 'submenu-arrow submenu-arrow-back';
  backArrow.setAttribute('aria-hidden', 'true');

  const backLabel = document.createElement('span');
  backLabel.textContent = 'Back';

  backBtn.append(backArrow, backLabel);

  const innerDivider = document.createElement('hr');
  innerDivider.className = 'popover-divider';

  const themeItems = [backBtn, innerDivider];
  for (const item of themeOptions(currentTheme))
    themeItems.push(createMenuItem(item.label, item.onClick, menu, { className: item.active ? 'active' : '' }));

  trigger.addEventListener('click', () => {
    for (const el of mainItems) el.hidden = true;
    for (const el of themeItems) el.hidden = false;
  });
  backBtn.addEventListener('click', () => {
    for (const el of themeItems) el.hidden = true;
    for (const el of mainItems) el.hidden = false;
  });

  for (const el of themeItems) el.hidden = true;

  return { trigger, themeItems };
}

function showUserMenu(x, y, user) {
  const current = getTheme();
  const narrow = window.matchMedia(NARROW_QUERY).matches;

  const menu = document.createElement('menu');
  menu.setAttribute('popover', 'auto');
  menu.className = 'popover popover-context-menu' + (narrow ? ' popover-user-menu' : '');

  const guest = isGuest();
  const accountItem = guest
    ? createMenuItem('Migrate', () => auth.startSignIn(), menu)
    : createMenuItem(
        'My account',
        () => {
          window.location.href = user.oidcAccountUrl;
        },
        menu
      );
  const teamsItem = guest
    ? null
    : createMenuItem(
        'Teams',
        () => {
          showTeamsDialog(user, { onChange: refreshSideNav });
        },
        menu
      );
  const exportItem = createMenuItem('Export all projects', () => downloadAccountExport(), menu);
  const settingsItem = createMenuItem('Settings', () => showSettingsDialog(), menu);
  const topItems = [accountItem, teamsItem, exportItem, settingsItem].filter(Boolean);
  menu.append(...topItems);

  const divider = document.createElement('hr');
  divider.className = 'popover-divider';

  const signOutItem = guest
    ? createMenuItem('Sign in', () => auth.startSignIn(), menu)
    : createMenuItem(
        'Sign out',
        async () => {
          await auth.logout();
          window.location.href = auth.getProviderLogoutUrl();
        },
        menu,
        { danger: true }
      );

  if (narrow) {
    const mainItems = [...topItems, divider, signOutItem];
    const { trigger, themeItems } = createThemeSubmenuNarrow(current, menu, mainItems);
    mainItems.splice(topItems.length, 0, trigger);
    menu.append(trigger, ...themeItems, divider, signOutItem);
  } else {
    menu.append(...createSubmenu('Theme', themeOptions(current), menu), divider, signOutItem);
  }

  document.body.appendChild(menu);

  menu.addEventListener('toggle', e => {
    if (e.newState === 'closed') menu.remove();
  });

  showMenuAt(menu, x, y);
}

let navTitleEl = null;

export function setNavTitle(text) {
  if (navTitleEl) navTitleEl.textContent = text || '';
  const filterBtn = document.getElementById('navFilterBtn');
  if (filterBtn) filterBtn.hidden = !text;
}

export function initNav(user, { onFilterChange } = {}) {
  applyTheme(getTheme());
  currentFilterSet = loadStoredFilter();

  const nav = document.getElementById('topNav');
  navTitleEl = document.getElementById('navTitle');

  const userBtn = document.getElementById('navUserBtn');
  userBtn.setAttribute('aria-label', `Account: ${user.name || user.preferred_username}`);
  userBtn.addEventListener('click', e => showUserMenu(e.clientX, e.clientY, user));
  userBtn.addEventListener('contextmenu', e => {
    e.preventDefault();
    showUserMenu(e.clientX, e.clientY, user);
  });

  const picture = typeof user.picture === 'string' ? user.picture.trim() : '';
  if (picture) {
    const probe = new Image();
    probe.addEventListener('load', () => {
      document.getElementById('navUserAvatar').src = picture;
    });
    probe.src = picture;
  }
  document.getElementById('navUserName').textContent = user.name || user.preferred_username;

  const filterBtn = document.getElementById('navFilterBtn');
  filterBtn.hidden = !navTitleEl.textContent;
  filterBtn.classList.toggle('active', currentFilterSet !== null);
  filterBtn.addEventListener('click', () => showFilterMenu(filterBtn, onFilterChange));
  onFilterChange?.(currentFilterSet);

  nav.hidden = false;
}
