import * as projectsApi from '../api/projects.js';
import { isGuest } from '../mode.js';
import { showContextMenu } from './menu.js';
import {
  downloadProjectExport,
  formatTimeUntilDeletion,
  restoreProject,
  showAddGroupDialog,
  showAddProjectDialog,
  showRemoveGroupDialog,
  showRenameGroupDialog,
  showRenameProjectDialog,
  showShareDialog,
  showMoveProjectDialog,
  showTrashProjectDialog,
} from './project-dialogs.js';

const SIDE_NAV_WIDTH_KEY = 'pond-side-nav-width';
const SIDE_NAV_MIN_WIDTH = 160;
const SIDE_NAV_MAX_WIDTH = 480;

const MOBILE_NAV_QUERY = '(max-width: 768px)';
const EDGE_SWIPE_ZONE_FRACTION = 0.4;
const SWIPE_OPEN_FRACTION = 0.55;
const SWIPE_VELOCITY_THRESHOLD = 0.65;

function showTrashContextMenu(x, y, trashItem) {
  const items = [];

  if (trashItem.canEdit)
    items.push(
      { label: 'Restore Project', onClick: () => restoreProject(trashItem), className: 'success' },
      { divider: true }
    );

  if (trashItem.deletedByName) items.push({ text: `Trashed by ${trashItem.deletedByName}` });
  items.push({ text: formatTimeUntilDeletion(trashItem.deletedAt) });

  showContextMenu(x, y, items);
}

function showBackgroundContextMenu(x, y) {
  showContextMenu(x, y, [{ label: 'Add project', onClick: showAddProjectDialog }]);
}

function showProjectContextMenu(x, y, project) {
  const items = [
    { label: 'Rename', onClick: () => showRenameProjectDialog(project) },
    { label: 'Add group', onClick: () => showAddGroupDialog(project) },
    ...(isGuest()
      ? []
      : [
          { label: 'Share', onClick: () => showShareDialog(project) },
          { label: 'Move', onClick: () => showMoveProjectDialog(project) },
        ]),
    { label: 'Export', onClick: () => downloadProjectExport(project) },
  ];

  if (project.canEdit)
    items.push({ label: 'Trash project', onClick: () => showTrashProjectDialog(project), danger: true });

  items.push({ divider: true }, { label: 'Add project', onClick: showAddProjectDialog });

  showContextMenu(x, y, items);
}

function showGroupContextMenu(x, y, project, group) {
  showContextMenu(x, y, [
    { label: 'Rename group', onClick: () => showRenameGroupDialog(project, group) },
    { label: 'Remove group', onClick: () => showRemoveGroupDialog(project, group), danger: true },
    { divider: true },
    { label: 'Add project', onClick: showAddProjectDialog },
  ]);
}

export function createAddButton(label, onClick) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'add-btn';
  btn.title = label;
  btn.setAttribute('aria-label', label);
  btn.addEventListener('click', e => {
    e.preventDefault();
    e.stopPropagation();
    onClick();
  });
  return btn;
}

function createNavSection(title, { onAdd, addLabel } = {}) {
  const section = document.createElement('div');
  section.className = 'side-nav-section';

  const heading = document.createElement('div');
  heading.className = 'side-nav-section-title';
  const headingText = document.createElement('span');
  headingText.textContent = title;
  heading.appendChild(headingText);
  if (onAdd) heading.appendChild(createAddButton(addLabel, onAdd));

  const list = document.createElement('ul');
  list.className = 'side-nav-list';

  section.append(heading, list);
  return { section, list };
}

function createNavItem(name, { onClick } = {}) {
  const item = document.createElement('li');
  item.className = 'side-nav-item';
  item.textContent = name;
  if (onClick)
    item.addEventListener('click', () => {
      setActiveNavItem(item);
      onClick();
    });

  return item;
}

function createTrashItem(trashItem) {
  const item = createNavItem(trashItem.name);
  item.classList.add('side-nav-trash-item');
  item.dataset.trashId = trashItem.id;
  item.__trash = trashItem;
  return item;
}

function setActiveNavItem(item) {
  document.querySelectorAll('.app-side-nav .side-nav-item.active').forEach(el => el.classList.remove('active'));
  item.classList.add('active');
}

export function setActiveGroup(projectId, groupId) {
  if (!sideNavEl) return;
  const projectItem = sideNavEl.querySelector(
    `.side-nav-project-item[data-project-id="${CSS.escape(String(projectId))}"]`
  );
  if (!projectItem) return;

  const groupItem = groupId
    ? projectItem.querySelector(`.side-nav-group-item[data-group-id="${CSS.escape(String(groupId))}"]`)
    : null;

  if ((groupItem ?? projectItem).classList.contains('active')) return;

  setActiveNavItem(groupItem ?? projectItem);
  projectItem.classList.add('active');
}

function createGroupList(project, item, groups, onSelectGroup) {
  const groupList = document.createElement('ul');
  groupList.className = 'side-nav-group-list';

  groups.forEach((group, index) => {
    const groupItem = document.createElement('li');
    groupItem.className = 'side-nav-item side-nav-group-item';
    groupItem.dataset.groupId = group.id;
    groupItem.__group = group;

    const connector = document.createElement('span');
    connector.className = 'side-nav-group-connector';
    connector.textContent = index === groups.length - 1 ? '└─' : '├─';
    connector.setAttribute('aria-hidden', 'true');

    const name = document.createElement('span');
    name.className = 'side-nav-group-name';
    name.textContent = group.name;

    groupItem.append(connector, name);
    groupItem.addEventListener('click', e => {
      e.stopPropagation();
      setActiveNavItem(groupItem);
      item.classList.add('active');
      onSelectGroup?.(project, group);
    });
    groupList.appendChild(groupItem);
  });

  return groupList;
}

function createProjectTreeItem(project, { onSelectProject, onSelectGroup } = {}) {
  const groups = Array.isArray(project.groups) ? project.groups : [];
  const hasGroups = groups.length > 0;

  const item = document.createElement('li');
  item.className = 'side-nav-item side-nav-project-item';
  item.dataset.projectId = project.id;
  item.__project = project;

  const label = document.createElement('span');
  label.className = 'side-nav-project-label';
  label.textContent = project.name;

  if (hasGroups) {
    const details = document.createElement('details');
    details.className = 'side-nav-toggle-details';

    const summary = document.createElement('summary');
    summary.className = 'side-nav-project-row';

    const toggle = document.createElement('span');
    toggle.className = 'side-nav-toggle';
    toggle.setAttribute('aria-label', 'Toggle groups');

    const caret = document.createElement('span');
    caret.className = 'side-nav-toggle-caret';
    caret.setAttribute('aria-hidden', 'true');

    toggle.appendChild(caret);
    summary.append(
      toggle,
      label,
      createAddButton('Add group', () => showAddGroupDialog(project))
    );

    summary.addEventListener('click', e => {
      if (e.target.closest('.side-nav-toggle')) return;
      e.preventDefault();
      setActiveNavItem(item);
      onSelectProject?.(project);
    });

    details.append(summary, createGroupList(project, item, groups, onSelectGroup));
    item.appendChild(details);
  } else {
    const row = document.createElement('div');
    row.className = 'side-nav-project-row';

    const spacer = document.createElement('span');
    spacer.className = 'side-nav-toggle-spacer';
    row.append(
      spacer,
      label,
      createAddButton('Add group', () => showAddGroupDialog(project))
    );

    row.addEventListener('click', () => {
      setActiveNavItem(item);
      onSelectProject?.(project);
    });

    item.appendChild(row);
  }

  return item;
}

function groupProjectsByTeam(projects) {
  const personal = [];
  const teams = new Map();
  for (const project of projects) {
    if (!project.teamName) {
      personal.push(project);
      continue;
    }
    if (!teams.has(project.teamName)) teams.set(project.teamName, []);
    teams.get(project.teamName).push(project);
  }
  return { personal, teams };
}

async function buildSideNavContent({ onSelectProject, onSelectGroup } = {}) {
  const content = document.createElement('div');
  content.className = 'side-nav-content';

  const projectsScroll = document.createElement('div');
  projectsScroll.className = 'side-nav-projects-scroll';
  content.appendChild(projectsScroll);

  const { section: personalSection, list: personalList } = createNavSection('Personal Projects', {
    onAdd: showAddProjectDialog,
    addLabel: 'Add project',
  });
  projectsScroll.appendChild(personalSection);

  const teamSectionsContainer = document.createElement('div');
  teamSectionsContainer.className = 'side-nav-team-sections';
  projectsScroll.appendChild(teamSectionsContainer);

  const { section: trashSection, list: trashList } = createNavSection('Trash');
  trashSection.classList.add('side-nav-section-trash');
  content.appendChild(trashSection);

  const [projectsResult, trashResult] = await Promise.allSettled([projectsApi.getProjects(), projectsApi.getTrash()]);

  if (projectsResult.status === 'fulfilled') {
    const { personal, teams } = groupProjectsByTeam(projectsResult.value);

    for (const project of personal)
      personalList.appendChild(createProjectTreeItem(project, { onSelectProject, onSelectGroup }));

    for (const [teamName, teamProjects] of teams) {
      const { section: teamSection, list: teamList } = createNavSection(teamName);
      for (const project of teamProjects)
        teamList.appendChild(createProjectTreeItem(project, { onSelectProject, onSelectGroup }));

      teamSectionsContainer.appendChild(teamSection);
    }
  } else {
    console.error('Failed to load projects', projectsResult.reason);
  }

  if (trashResult.status === 'fulfilled')
    for (const project of trashResult.value) trashList.appendChild(createTrashItem(project));
  else console.error('Failed to load trash', trashResult.reason);

  return content;
}

let sideNavEl = null;
let backdropEl = null;
let hamburgerBtn = null;
let sideNavCallbacks = {};
let isMobileOpen = false;

function isMobileNav() {
  return window.matchMedia(MOBILE_NAV_QUERY).matches;
}

function setMobileNavOpen(open) {
  isMobileOpen = open;
  sideNavEl.classList.toggle('open', open);
  document.body.classList.toggle('side-nav-open', open);
  if (backdropEl) {
    backdropEl.hidden = !open;
    backdropEl.classList.toggle('visible', open);
  }
  hamburgerBtn?.setAttribute('aria-expanded', String(open));
}

export function openSideNav() {
  if (!isMobileNav() || isMobileOpen) return;
  setMobileNavOpen(true);
}

export function closeSideNav() {
  if (!isMobileOpen) return;
  setMobileNavOpen(false);
}

export function toggleSideNav() {
  if (isMobileOpen) closeSideNav();
  else openSideNav();
}

let touchStartX = null;
let touchStartY = null;
let touchStartTime = 0;
let dragging = false;
let dragWidth = 0;

function onTouchStart(e) {
  if (!isMobileNav() || e.touches.length !== 1) return;
  const touch = e.touches[0];
  if (!isMobileOpen && touch.clientX > window.innerWidth * EDGE_SWIPE_ZONE_FRACTION) return;

  touchStartX = touch.clientX;
  touchStartY = touch.clientY;
  touchStartTime = performance.now();
  dragging = false;
  dragWidth = sideNavEl.getBoundingClientRect().width || window.innerWidth;
}

function onTouchMove(e) {
  if (touchStartX === null || !isMobileNav()) return;
  const touch = e.touches[0];
  const deltaX = touch.clientX - touchStartX;

  if (!dragging) {
    const deltaY = touch.clientY - touchStartY;
    if (Math.abs(deltaX) < 10 && Math.abs(deltaY) < 10) return;

    const requiredSign = isMobileOpen ? -1 : 1;
    if (Math.abs(deltaY) > Math.abs(deltaX) || Math.sign(deltaX) !== requiredSign) {
      touchStartX = null;
      return;
    }
    dragging = true;
    sideNavEl.classList.add('dragging');
    if (backdropEl) backdropEl.hidden = false;
  }

  e.preventDefault();
  const base = isMobileOpen ? 0 : -dragWidth;
  const clamped = Math.min(0, Math.max(-dragWidth, base + deltaX));
  sideNavEl.style.transform = `translateX(${clamped}px)`;
  if (backdropEl) backdropEl.style.opacity = String(1 - Math.abs(clamped) / dragWidth);
}

function onTouchEnd(e) {
  if (!dragging) {
    touchStartX = null;
    return;
  }

  const elapsed = performance.now() - touchStartTime;
  const touch = e.changedTouches[0];
  const deltaX = touch.clientX - touchStartX;
  const velocity = deltaX / Math.max(elapsed, 1);

  sideNavEl.classList.remove('dragging');
  sideNavEl.style.transform = '';
  if (backdropEl) backdropEl.style.opacity = '';

  const shouldOpen = isMobileOpen
    ? !(-deltaX > dragWidth * SWIPE_OPEN_FRACTION || -velocity > SWIPE_VELOCITY_THRESHOLD)
    : deltaX > dragWidth * SWIPE_OPEN_FRACTION || velocity > SWIPE_VELOCITY_THRESHOLD;

  setMobileNavOpen(shouldOpen);
  touchStartX = null;
  dragging = false;
}

function navContent() {
  return sideNavEl?.querySelector('.side-nav-content') ?? null;
}

function findProjectItem(projectId) {
  return (
    navContent()?.querySelector(`.side-nav-project-item[data-project-id="${CSS.escape(String(projectId))}"]`) ?? null
  );
}

function findProjectList(teamName) {
  const content = navContent();
  if (!teamName) return content.querySelector('.side-nav-projects-scroll > .side-nav-section .side-nav-list');

  const container = content.querySelector('.side-nav-team-sections');
  let section = [...container.children].find(
    child => child.querySelector('.side-nav-section-title > span')?.textContent === teamName
  );
  if (!section) {
    section = createNavSection(teamName).section;
    container.appendChild(section);
  }
  return section.querySelector('.side-nav-list');
}

function pruneEmptyTeamSection(list) {
  const section = list.closest('.side-nav-section');
  if (section?.parentElement?.classList.contains('side-nav-team-sections') && list.children.length === 0)
    section.remove();
}

function captureItemState(item) {
  return {
    open: item.querySelector(':scope > details')?.open ?? false,
    active: item.classList.contains('active'),
    activeGroupId: item.querySelector('.side-nav-group-item.active')?.dataset.groupId ?? null,
  };
}

function restoreItemState(item, { open, active, activeGroupId }) {
  const details = item.querySelector(':scope > details');
  if (open && details) details.open = true;
  if (!active) return;
  item.classList.add('active');
  if (activeGroupId)
    item.querySelector(`.side-nav-group-item[data-group-id="${CSS.escape(activeGroupId)}"]`)?.classList.add('active');
}

export function upsertProject(project) {
  if (!navContent()) return;
  const existing = findProjectItem(project.id);
  const item = createProjectTreeItem(project, sideNavCallbacks);
  if (existing) restoreItemState(item, captureItemState(existing));

  const list = findProjectList(project.teamName);
  if (existing?.parentElement === list) {
    existing.replaceWith(item);
    return;
  }

  const previousList = existing?.parentElement;
  existing?.remove();
  list.appendChild(item);
  if (previousList) pruneEmptyTeamSection(previousList);
}

export function removeProject(projectId) {
  const item = findProjectItem(projectId);
  if (!item) return;
  const list = item.parentElement;
  item.remove();
  pruneEmptyTeamSection(list);
}

export function upsertGroup(projectId, group) {
  const project = findProjectItem(projectId)?.__project;
  if (!project) return;
  const groups = Array.isArray(project.groups) ? project.groups : [];
  const exists = groups.some(g => g.id === group.id);
  upsertProject({
    ...project,
    groups: exists
      ? groups.map(g => (g.id === group.id ? { ...g, ...group } : g))
      : [...groups, { todos: [], ...group }],
  });
}

export function removeGroup(projectId, groupId) {
  const project = findProjectItem(projectId)?.__project;
  if (!project) return;
  upsertProject({ ...project, groups: (project.groups ?? []).filter(g => g.id !== groupId) });
}

function findTrashItem(projectId) {
  return navContent()?.querySelector(`.side-nav-trash-item[data-trash-id="${CSS.escape(String(projectId))}"]`) ?? null;
}

export function upsertTrashItem(trashItem) {
  const list = navContent()?.querySelector('.side-nav-section-trash .side-nav-list');
  if (!list) return;
  const item = createTrashItem(trashItem);
  const existing = findTrashItem(trashItem.id);
  if (existing) {
    if (existing.classList.contains('active')) item.classList.add('active');
    existing.replaceWith(item);
  } else {
    list.prepend(item);
  }
}

export function removeTrashItem(projectId) {
  findTrashItem(projectId)?.remove();
}

const navSignature = project =>
  JSON.stringify([
    project.name,
    project.teamName ?? null,
    project.canEdit,
    (project.groups ?? []).map(group => [group.id, group.name]),
  ]);

export async function refreshSideNav() {
  if (!navContent()) return;

  const [projectsResult, trashResult] = await Promise.allSettled([projectsApi.getProjects(), projectsApi.getTrash()]);

  if (projectsResult.status === 'fulfilled') {
    const projects = projectsResult.value;
    const liveIds = new Set(projects.map(project => String(project.id)));
    for (const item of navContent().querySelectorAll('.side-nav-project-item'))
      if (!liveIds.has(item.dataset.projectId)) removeProject(item.dataset.projectId);

    for (const project of projects) {
      const existing = findProjectItem(project.id);
      if (!existing || navSignature(existing.__project) !== navSignature(project)) upsertProject(project);
    }
  } else {
    console.error('Failed to refresh projects', projectsResult.reason);
  }

  if (trashResult.status === 'fulfilled') {
    const trash = trashResult.value;
    const trashIds = new Set(trash.map(item => String(item.id)));
    for (const item of navContent().querySelectorAll('.side-nav-trash-item'))
      if (!trashIds.has(item.dataset.trashId)) removeTrashItem(item.dataset.trashId);

    for (const item of trash) {
      const existing = findTrashItem(item.id);
      if (!existing || existing.__trash.deletedAt !== item.deletedAt || existing.__trash.canEdit !== item.canEdit)
        upsertTrashItem(item);
    }
  } else {
    console.error('Failed to refresh trash', trashResult.reason);
  }
}

export function initSideNav({ onSelectProject, onSelectGroup } = {}) {
  const sideNav = document.getElementById('sideNav');
  const handle = document.getElementById('sideNavResizeHandle');

  sideNavEl = sideNav;
  backdropEl = document.getElementById('sideNavBackdrop');
  hamburgerBtn = document.getElementById('navHamburgerBtn');
  sideNavCallbacks = {
    onSelectProject: project => {
      closeSideNav();
      onSelectProject?.(project);
    },
    onSelectGroup: (project, group) => {
      closeSideNav();
      onSelectGroup?.(project, group);
    },
  };

  hamburgerBtn?.addEventListener('click', () => toggleSideNav());
  backdropEl?.addEventListener('click', () => closeSideNav());

  document.addEventListener('touchstart', onTouchStart, { passive: true });
  document.addEventListener('touchmove', onTouchMove, { passive: false });
  document.addEventListener('touchend', onTouchEnd);
  document.addEventListener('touchcancel', onTouchEnd);

  const saved = localStorage.getItem(SIDE_NAV_WIDTH_KEY);
  if (saved) document.documentElement.style.setProperty('--side-nav-width', saved + 'px');

  buildSideNavContent(sideNavCallbacks).then(content => sideNav.appendChild(content));

  sideNav.addEventListener('contextmenu', e => {
    const trashItem = e.target.closest('.side-nav-trash-item');
    if (trashItem) {
      e.preventDefault();
      showTrashContextMenu(e.clientX, e.clientY, trashItem.__trash);
      return;
    }

    const projectItem = e.target.closest('.side-nav-project-item');
    if (!projectItem) {
      e.preventDefault();
      showBackgroundContextMenu(e.clientX, e.clientY);
      return;
    }

    e.preventDefault();
    const groupItem = e.target.closest('.side-nav-group-item');
    if (groupItem) showGroupContextMenu(e.clientX, e.clientY, projectItem.__project, groupItem.__group);
    else showProjectContextMenu(e.clientX, e.clientY, projectItem.__project);
  });

  handle.addEventListener('mousedown', e => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = sideNav.getBoundingClientRect().width;

    handle.classList.add('resizing');

    function onMouseMove(moveEvent) {
      const newWidth = Math.max(
        SIDE_NAV_MIN_WIDTH,
        Math.min(SIDE_NAV_MAX_WIDTH, startWidth + moveEvent.clientX - startX)
      );
      document.documentElement.style.setProperty('--side-nav-width', newWidth + 'px');
    }

    function onMouseUp() {
      handle.classList.remove('resizing');
      const currentWidth = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--side-nav-width'));
      localStorage.setItem(SIDE_NAV_WIDTH_KEY, currentWidth);
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
    }

    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
  });

  sideNav.hidden = false;
}
