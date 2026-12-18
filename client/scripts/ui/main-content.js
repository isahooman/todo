import * as projectsApi from '../api/projects.js';
import { isGone } from '../api/http.js';
import { render as renderMarkdown } from '../markdown/gfm.js';
import { setNavTitle } from './top-nav.js';
import { showContextMenu } from './menu.js';
import { DialogBuilder } from './dialog-builder.js';
import { showAddGroupDialog } from './project-dialogs.js';
import { createAddButton } from './side-nav.js';
import { PROGRESS_LABELS, PROGRESS_ORDER } from './progress.js';

const PRIORITY_ORDER = ['high', 'standard', 'low'];
const PRIORITY_LABELS = { high: 'High', standard: 'Standard', low: 'Low' };

let main = null;
let loadToken = 0;
let onFocusGroup = null;
let currentProjectId = null;
let focusedGroupId = null;
let focusFrame = 0;
let currentFullProject = null;
let activeStatusFilter = null;

function filterTodos(todos) {
  if (!activeStatusFilter) return todos;
  return todos.filter(todo => activeStatusFilter.has(todo.progress));
}

function clear() {
  main.textContent = '';
  focusedGroupId = null;
}

function renderMessage(text) {
  clear();
  const message = document.createElement('div');
  message.className = 'main-message';
  message.textContent = text;
  main.appendChild(message);
}

function formatDate(iso) {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function createDetailRow(label, value) {
  const dt = document.createElement('dt');
  dt.className = 'main-todo-detail-label';
  dt.textContent = label;

  const dd = document.createElement('dd');
  dd.className = 'main-todo-detail-value';
  dd.textContent = value;

  return [dt, dd];
}

function createTodoDetails(todo) {
  const details = document.createElement('div');
  details.className = 'main-todo-details';

  const meta = document.createElement('dl');
  meta.className = 'main-todo-detail-rows';
  meta.append(...createDetailRow('Progress', PROGRESS_LABELS[todo.progress] || todo.progress || 'Unknown'));

  const created = formatDate(todo.createdAt);
  if (created)
    meta.append(...createDetailRow('Created', todo.createdByName ? `by ${todo.createdByName} · ${created}` : created));

  const updated = formatDate(todo.updatedAt);
  if (updated)
    meta.append(...createDetailRow('Updated', todo.updatedByName ? `by ${todo.updatedByName} · ${updated}` : updated));

  details.appendChild(meta);

  const notes = document.createElement('div');
  notes.className = 'main-todo-notes';
  if (todo.notes && todo.notes.trim()) {
    notes.innerHTML = renderMarkdown(todo.notes);
  } else {
    notes.classList.add('main-todo-notes-empty');
    notes.textContent = 'No description';
  }
  details.appendChild(notes);

  return details;
}

async function changeTodo(groupId, todo, changes) {
  try {
    const { todo: updated } = await projectsApi.updateTodo(currentProjectId, groupId, todo.id, changes);
    upsertTodo(groupId, updated);
  } catch (err) {
    console.error('Failed to update todo', err);
  }
}

function findCachedGroup(groupId) {
  return currentFullProject?.groups?.find(g => String(g.id) === String(groupId)) ?? null;
}

function findGroupElement(groupId) {
  return main.querySelector(`.main-group[data-group-id="${CSS.escape(String(groupId))}"]`);
}

function rerenderGroup(group) {
  const current = findGroupElement(group.id);
  if (!current) return;
  const openTodoIds = new Set([...current.querySelectorAll('.main-todo-item[open]')].map(item => item.__todo.id));
  const replacement = createGroup(group);
  for (const item of replacement.querySelectorAll('.main-todo-item'))
    if (openTodoIds.has(item.__todo.id)) item.open = true;

  if (current.classList.contains('main-group-active')) replacement.classList.add('main-group-active');
  current.replaceWith(replacement);
  syncClippedGroups();
}

function upsertTodo(groupId, todo) {
  const group = findCachedGroup(groupId);
  if (!group || !todo) return;
  const todos = Array.isArray(group.todos) ? group.todos : (group.todos = []);
  const index = todos.findIndex(t => t.id === todo.id);
  if (index === -1) todos.push(todo);
  else todos[index] = todo;
  rerenderGroup(group);
}

function removeTodo(groupId, todoId) {
  const group = findCachedGroup(groupId);
  if (!group || !Array.isArray(group.todos)) return;
  const index = group.todos.findIndex(t => t.id === todoId);
  if (index === -1) return;
  group.todos.splice(index, 1);
  rerenderGroup(group);
}

function upsertGroup(group) {
  const groups = currentFullProject.groups ?? (currentFullProject.groups = []);
  const existing = groups.find(g => String(g.id) === String(group.id));
  if (existing) {
    existing.name = group.name;
    const title = findGroupElement(existing.id)?.querySelector('.main-group-title');
    if (title) title.textContent = existing.name;
    return;
  }

  groups.push({ todos: [], ...group });
  const container = main.querySelector('.main-groups');
  if (!container) {
    renderProject(currentFullProject);
    return;
  }
  container.appendChild(createGroup(groups[groups.length - 1]));
  syncClippedGroups();
}

function removeGroup(groupId) {
  const groups = currentFullProject.groups ?? [];
  const index = groups.findIndex(g => String(g.id) === String(groupId));
  if (index === -1) return;
  groups.splice(index, 1);

  if (groups.length === 0) {
    renderProject(currentFullProject);
    return;
  }
  findGroupElement(groupId)?.remove();
  syncFocusedGroup();
  syncClippedGroups();
}

export function applyProjectChange(event) {
  if (!currentFullProject || String(event.projectId) !== String(currentProjectId)) return;

  switch (event.op) {
    case 'todo.upsert':
      upsertTodo(event.groupId, event.todo);
      break;
    case 'todo.remove':
      removeTodo(event.groupId, event.todoId);
      break;
    case 'group.upsert':
      upsertGroup(event.group);
      break;
    case 'group.remove':
      removeGroup(event.groupId);
      break;
    case 'project.update':
      if (event.project.name !== currentFullProject.name) {
        currentFullProject.name = event.project.name;
        setNavTitle(event.project.name);
      }
      break;
    case 'project.remove':
      currentProjectId = null;
      currentFullProject = null;
      renderMessage('This project is no longer available');
      setNavTitle('');
      break;
  }
}

function showTodoDialog(groupId, todo = null) {
  new DialogBuilder()
    .title(todo ? 'Edit todo' : 'Add todo')
    .width(560)
    .input({ id: 'text', label: 'Title', value: todo?.text ?? '', maxLength: 500 })
    .select({
      id: 'priority',
      label: 'Priority',
      value: todo?.priority || 'standard',
      options: PRIORITY_ORDER.map(p => ({ value: p, text: PRIORITY_LABELS[p] })),
    })
    .select({
      id: 'progress',
      label: 'Status',
      value: todo?.progress || 'todo',
      options: Object.entries(PROGRESS_LABELS).map(([value, text]) => ({ value, text })),
    })
    .textarea({ id: 'notes', label: 'Description', value: todo?.notes || '' })
    .button('Cancel', { close: true })
    .button(todo ? 'Save' : 'Add', {
      submit: true,
      onClick: async instance => {
        const { text, notes, priority, progress } = instance.values();
        if (!text.trim()) return;
        const data = { text: text.trim(), notes, priority, progress };
        if (todo) await changeTodo(groupId, todo, data);
        else
          try {
            const { todo: created } = await projectsApi.createTodo(currentProjectId, groupId, data);
            upsertTodo(groupId, created);
          } catch (err) {
            console.error('Failed to add todo', err);
          }

        instance.close();
      },
    })
    .show();
}

function showDeleteTodoDialog(groupId, todo) {
  new DialogBuilder()
    .title('Delete todo')
    .description(`Delete "${todo.text}"? This cannot be undone.`)
    .button('Cancel', { close: true })
    .button('Delete', {
      style: 'danger',
      onClick: async instance => {
        try {
          await projectsApi.deleteTodo(currentProjectId, groupId, todo.id);
          removeTodo(groupId, todo.id);
        } catch (err) {
          console.error('Failed to delete todo', err);
        }
        instance.close();
      },
    })
    .show();
}

function showTodoMenu(x, y, groupId, todo) {
  const choices = (labels, current, key) =>
    Object.entries(labels).map(([value, label]) => ({
      label,
      active: value === current,
      onClick: () => value !== current && changeTodo(groupId, todo, { [key]: value }),
    }));

  showContextMenu(x, y, [
    { label: 'Priority', submenu: choices(PRIORITY_LABELS, todo.priority || 'standard', 'priority') },
    { label: 'Status', submenu: choices(PROGRESS_LABELS, todo.progress, 'progress') },
    { label: 'Edit', onClick: () => showTodoDialog(groupId, todo) },
    { divider: true },
    { label: 'Delete', onClick: () => showDeleteTodoDialog(groupId, todo), danger: true },
    { divider: true },
    { label: 'Add todo', onClick: () => showTodoDialog(groupId) },
  ]);
}

function showGroupMenu(x, y, groupId) {
  showContextMenu(x, y, [{ label: 'Add todo', onClick: () => showTodoDialog(groupId) }]);
}

function createTodoItem(todo, groupId) {
  const item = document.createElement('details');
  item.className = 'main-todo-item';
  item.__todo = todo;
  item.__groupId = groupId;
  if (todo.progress) item.dataset.progress = todo.progress;

  const summary = document.createElement('summary');
  summary.className = 'main-todo-summary';

  const chevron = document.createElement('span');
  chevron.className = 'main-todo-chevron';
  chevron.setAttribute('aria-hidden', 'true');

  const text = document.createElement('span');
  text.className = 'main-todo-text';
  text.textContent = todo.text;
  if (todo.progress) text.dataset.progress = todo.progress;

  summary.append(chevron, text);

  const details = createTodoDetails(todo);

  item.append(summary, details);
  return item;
}

function groupByPriority(todos) {
  const groups = new Map();
  for (const todo of todos) {
    const priority = PRIORITY_ORDER.includes(todo.priority) ? todo.priority : 'standard';
    if (!groups.has(priority)) groups.set(priority, []);
    groups.get(priority).push(todo);
  }
  return PRIORITY_ORDER.filter(p => groups.has(p)).map(p => ({ priority: p, todos: groups.get(p) }));
}

function createTodoList(todos, groupId) {
  const list = document.createElement('ul');
  list.className = 'main-todo-list';
  for (const todo of todos) list.appendChild(createTodoItem(todo, groupId));

  return list;
}

function createPriorityGroup(priority, todos, groupId) {
  const groupEl = document.createElement('div');
  groupEl.className = 'main-priority-group';

  const heading = document.createElement('h3');
  heading.className = 'main-priority-title';
  heading.textContent = PRIORITY_LABELS[priority] || priority;
  groupEl.appendChild(heading);

  groupEl.appendChild(createTodoList(todos, groupId));
  return groupEl;
}

function createGroupProgress(todos) {
  const counts = Object.fromEntries(PROGRESS_ORDER.map(status => [status, 0]));
  for (const todo of todos)
    if (todo.progress in counts) counts[todo.progress] += 1;
    else counts.todo += 1;

  const total = counts.todo + counts['in-progress'] + counts.completed;

  const wrap = document.createElement('div');
  wrap.className = 'main-group-progress';

  const bar = document.createElement('div');
  bar.className = 'main-group-progress-bar';
  for (const status of ['completed', 'in-progress', 'todo']) {
    if (!counts[status] || !total) continue;
    const segment = document.createElement('span');
    segment.className = 'main-group-progress-segment';
    segment.dataset.progress = status;
    segment.style.width = `${(counts[status] / total) * 100}%`;
    bar.appendChild(segment);
  }
  const counter = document.createElement('span');
  counter.className = 'main-group-progress-counter';
  counter.textContent = `${counts.completed}/${total} completed`;
  bar.appendChild(counter);

  const stats = document.createElement('div');
  stats.className = 'main-group-progress-stats';
  for (const status of PROGRESS_ORDER) {
    const stat = document.createElement('div');
    stat.className = 'main-group-progress-stat';
    const label = document.createElement('span');
    label.textContent = PROGRESS_LABELS[status];
    const value = document.createElement('strong');
    value.textContent = String(counts[status]);
    stat.append(label, value);
    stats.appendChild(stat);
  }

  wrap.append(bar, stats);
  return wrap;
}

function createGroup(group) {
  const el = document.createElement('section');
  el.className = 'main-group';
  el.dataset.groupId = group.id;

  const header = document.createElement('header');
  header.className = 'main-group-header';

  const heading = document.createElement('h2');
  heading.className = 'main-group-title';
  heading.textContent = group.name;
  header.append(
    heading,
    createAddButton('Add todo', () => showTodoDialog(group.id))
  );

  el.appendChild(header);

  const body = document.createElement('div');
  body.className = 'main-group-body';

  const todos = Array.isArray(group.todos) ? group.todos : [];
  body.appendChild(createGroupProgress(todos));
  const filteredTodos = filterTodos(todos);
  if (filteredTodos.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'main-group-empty';
    empty.textContent = todos.length > 0 ? 'No todos match the filter' : 'No todos in this group';
    body.appendChild(empty);
  } else {
    const priorityGroups = groupByPriority(filteredTodos);
    const onlyStandard = priorityGroups.length === 1 && priorityGroups[0].priority === 'standard';
    if (onlyStandard) body.appendChild(createTodoList(priorityGroups[0].todos, group.id));
    else
      for (const { priority, todos: groupTodos } of priorityGroups)
        body.appendChild(createPriorityGroup(priority, groupTodos, group.id));
  }

  el.appendChild(body);
  return el;
}

function findFocusedGroup() {
  const groups = main.querySelectorAll('.main-group');
  if (groups.length === 0) return null;

  const atBottom = main.scrollTop + main.clientHeight >= main.scrollHeight - 2;
  if (atBottom) return groups[groups.length - 1];

  const mid = main.getBoundingClientRect().top + main.clientHeight / 2;
  let focused = groups[0];
  let bestDistance = Infinity;
  for (const group of groups) {
    const rect = group.getBoundingClientRect();
    if (rect.top <= mid && rect.bottom >= mid) return group;
    const distance = rect.top > mid ? rect.top - mid : mid - rect.bottom;
    if (distance < bestDistance) {
      bestDistance = distance;
      focused = group;
    }
  }
  return focused;
}

function setActiveGroupElement(groupId) {
  const prev = main.querySelector('.main-group.main-group-active');
  if (prev) prev.classList.remove('main-group-active');
  if (!groupId) return;
  const next = main.querySelector(`[data-group-id="${CSS.escape(String(groupId))}"]`);
  if (next) next.classList.add('main-group-active');
}

function syncFocusedGroup() {
  if (!onFocusGroup || !currentProjectId) return;
  const group = findFocusedGroup();
  const groupId = group?.dataset.groupId ?? null;
  if (groupId === focusedGroupId) return;
  focusedGroupId = groupId;
  setActiveGroupElement(groupId);
  if (groupId) onFocusGroup(currentProjectId, groupId);
}

function syncClippedGroups() {
  const top = main.getBoundingClientRect().top;
  for (const group of main.querySelectorAll('.main-group')) {
    const rect = group.getBoundingClientRect();
    group.classList.toggle('main-group-clipped', rect.top < top && rect.bottom > top);
  }
}

function queueFocusSync() {
  if (focusFrame) return;
  focusFrame = requestAnimationFrame(() => {
    focusFrame = 0;
    syncFocusedGroup();
  });
}

function createAddGroupButton() {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'main-add-group-btn';
  btn.textContent = 'Add group';
  btn.addEventListener('click', () => showAddGroupDialog({ id: currentProjectId }));
  return btn;
}

function renderProject(project, { focusGroupId } = {}) {
  clear();
  setNavTitle(project.name);

  const groups = Array.isArray(project.groups) ? project.groups : [];
  if (groups.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'main-message';
    empty.textContent = 'This project has no groups yet';
    empty.appendChild(createAddGroupButton());
    main.appendChild(empty);
    return;
  }

  const groupsContainer = document.createElement('div');
  groupsContainer.className = 'main-groups';
  for (const group of groups) groupsContainer.appendChild(createGroup(group));

  main.appendChild(groupsContainer);
  main.appendChild(createAddGroupButton());
  syncClippedGroups();

  if (!focusGroup(groupsContainer, focusGroupId)) syncFocusedGroup();
}

function focusGroup(groupsContainer, groupId) {
  const target = groupId ? groupsContainer.querySelector(`[data-group-id="${CSS.escape(String(groupId))}"]`) : null;
  if (!target) return false;

  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  focusedGroupId = target.dataset.groupId;
  setActiveGroupElement(focusedGroupId);
  target.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'center' });
  target.classList.remove('main-group-focused');
  target.getBoundingClientRect();
  target.classList.add('main-group-focused');
  target.addEventListener('animationend', () => target.classList.remove('main-group-focused'), { once: true });
  return true;
}

export async function showProject(project, { focusGroupId } = {}) {
  if (currentFullProject?.id === project.id) {
    if (!focusGroupId) {
      const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      main.scrollTo({ top: 0, behavior: reducedMotion ? 'auto' : 'smooth' });
      return;
    }
    const groupsContainer = main.querySelector('.main-groups');
    if (groupsContainer && focusGroup(groupsContainer, focusGroupId)) return;
  }
  const token = ++loadToken;
  currentProjectId = project.id;
  currentFullProject = null;
  renderMessage('Loading…');
  setNavTitle(project.name);

  try {
    const full = await projectsApi.getProject(project.id);
    if (token !== loadToken) return;
    currentFullProject = full;
    renderProject(full, { focusGroupId });
  } catch (err) {
    if (token !== loadToken) return;
    console.error('Failed to load project', err);
    renderMessage('Failed to load project');
  }
}

export async function syncCurrentProject() {
  const projectId = currentProjectId;
  if (!projectId || !currentFullProject) return;

  const token = loadToken;
  let full;
  try {
    full = await projectsApi.getProject(projectId);
  } catch (err) {
    if (token !== loadToken) return;
    if (isGone(err)) applyProjectChange({ op: 'project.remove', projectId });
    else console.error('Failed to sync project', err);
    return;
  }
  if (token !== loadToken || projectId !== currentProjectId || !currentFullProject) return;

  const previous = currentFullProject;
  currentFullProject = full;
  if (full.name !== previous.name) setNavTitle(full.name);

  const oldGroups = previous.groups ?? [];
  const newGroups = full.groups ?? [];
  const newIds = newGroups.map(g => String(g.id));
  const keptIds = oldGroups.map(g => String(g.id)).filter(id => newIds.includes(id));
  const reordered = keptIds.some((id, i) => id !== newIds.filter(n => keptIds.includes(n))[i]);

  if (reordered || oldGroups.length === 0 || newGroups.length === 0) {
    const scrollTop = main.scrollTop;
    renderProject(full);
    main.scrollTop = scrollTop;
    return;
  }

  for (const group of oldGroups) if (!newIds.includes(String(group.id))) findGroupElement(group.id)?.remove();

  const container = main.querySelector('.main-groups');
  const oldById = new Map(oldGroups.map(g => [String(g.id), g]));
  newGroups.forEach((group, index) => {
    const old = oldById.get(String(group.id));
    if (!old) {
      const next = newGroups
        .slice(index + 1)
        .map(g => findGroupElement(g.id))
        .find(Boolean);
      container.insertBefore(createGroup(group), next ?? null);
    } else if (JSON.stringify(old) !== JSON.stringify(group)) {
      rerenderGroup(group);
    }
  });
  syncFocusedGroup();
  syncClippedGroups();
}

export function setStatusFilter(filter) {
  activeStatusFilter = filter;
  if (!currentFullProject) return;
  const scrollTop = main?.scrollTop ?? 0;
  renderProject(currentFullProject);
  if (main) main.scrollTop = scrollTop;
}

const LONG_PRESS_MS = 500;
const LONG_PRESS_MOVE_TOLERANCE = 10;
let longPressTimer = 0;
let longPressStart = null;
let lastLongPress = -Infinity;

function openMenuAt(target, x, y) {
  const todoEl = target.closest('.main-todo-item');
  if (todoEl) {
    showTodoMenu(x, y, todoEl.__groupId, todoEl.__todo);
    return true;
  }
  const groupEl = target.closest('.main-group');
  if (groupEl) {
    showGroupMenu(x, y, groupEl.dataset.groupId);
    return true;
  }
  return false;
}

function cancelLongPress(e) {
  if (longPressStart && e?.type === 'touchmove') {
    const touch = e.touches[0];
    if (
      Math.abs(touch.clientX - longPressStart.x) < LONG_PRESS_MOVE_TOLERANCE &&
      Math.abs(touch.clientY - longPressStart.y) < LONG_PRESS_MOVE_TOLERANCE
    )
      return;
  }
  clearTimeout(longPressTimer);
  longPressStart = null;
}

function onTouchStart(e) {
  if (e.touches.length !== 1) return cancelLongPress();
  const touch = e.touches[0];
  const target = e.target;
  longPressStart = { x: touch.clientX, y: touch.clientY };
  clearTimeout(longPressTimer);
  longPressTimer = setTimeout(() => {
    longPressStart = null;
    if (openMenuAt(target, touch.clientX, touch.clientY)) lastLongPress = performance.now();
  }, LONG_PRESS_MS);
}

export function initMainContent({ onFocusGroup: onFocus } = {}) {
  onFocusGroup = onFocus ?? null;
  main = document.createElement('main');
  main.className = 'app-main';
  main.addEventListener('contextmenu', e => {
    if (performance.now() - lastLongPress < 1000) {
      e.preventDefault();
      return;
    }
    if (openMenuAt(e.target, e.clientX, e.clientY)) e.preventDefault();
  });
  main.addEventListener('touchstart', onTouchStart, { passive: true });
  main.addEventListener('touchmove', cancelLongPress, { passive: true });
  main.addEventListener('touchend', cancelLongPress);
  main.addEventListener('touchcancel', cancelLongPress);
  main.addEventListener('scroll', queueFocusSync, { passive: true });
  main.addEventListener('scroll', syncClippedGroups, { passive: true });
  window.addEventListener('resize', queueFocusSync);
  renderMessage('Select a project to view its todos');
  setNavTitle('');
  document.body.appendChild(main);
}
