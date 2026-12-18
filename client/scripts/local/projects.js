import {
  sanitizeInput,
  sanitizeProject,
  sanitizeTodoFields,
  validateGroupName,
  validateProjectName,
  validateProjectStructure,
  validateTodoInput,
} from '/shared/validation.js';
import { extractImportableProject, toTimestamp } from '/shared/import.js';
import { collectActorIds, hydrateActorNames, normalizePayloadActorIds } from '/shared/actors.js';
import { accountExportFilename, buildAccountExport, serializeAccountExport } from '/shared/account-export.js';
import { uuidv7 } from '../uuid.js';
import { localEvents } from './events.js';
import {
  META,
  PROJECTS,
  deleteRecord,
  getAllRecords,
  getRecord,
  localError,
  onOpen,
  putRecord,
  transact,
} from './db.js';

export const GUEST_ID = 'guest';
export const GUEST_NAME = 'Guest';
export const LOCAL_TEAM_ID = 'local';
const TRASH_RETENTION_DAYS = 7;
const USER_NAMES_KEY = 'userNames';

const nowIso = () => new Date().toISOString();
const trashCutoff = () => new Date(Date.now() - TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();
const present = value => value !== null && value !== undefined;

function todoRecord(todo) {
  return {
    id: todo.id,
    text: todo.text,
    ...(present(todo.notes) && { notes: todo.notes }),
    ...(present(todo.priority) && { priority: todo.priority }),
    progress: todo.progress ?? 'todo',
    createdBy: todo.createdBy ?? null,
    createdAt: todo.createdAt ?? null,
    ...(present(todo.statusChangedAt) && { statusChangedAt: todo.statusChangedAt }),
    ...(present(todo.updatedBy) && { updatedBy: todo.updatedBy }),
    ...(present(todo.updatedAt) && { updatedAt: todo.updatedAt }),
  };
}

function groupRecord(group, todos = []) {
  return {
    id: group.id,
    name: group.name,
    createdBy: group.createdBy ?? null,
    createdAt: group.createdAt ?? null,
    ...(todos !== null && { todos }),
  };
}

function projectMeta(project) {
  return {
    id: project.id,
    name: project.name,
    createdBy: project.createdBy,
    createdAt: project.createdAt,
    ...(present(project.teamId) && { teamId: project.teamId }),
    ...(present(project.updatedAt) && { updatedAt: project.updatedAt }),
    ...(present(project.restoredAt) && { restoredAt: project.restoredAt }),
    ...(present(project.deletedAt) && { deletedAt: project.deletedAt }),
    ...(present(project.deletedBy) && { deletedBy: project.deletedBy }),
  };
}

const fullProject = project => ({
  ...projectMeta(project),
  groups: project.groups.map(group => groupRecord(group, group.todos)),
});

const summaryProject = project => ({
  ...projectMeta(project),
  groups: project.groups.map(group => groupRecord(group, null)),
});

const withAccess = project => ({ ...project, accessRole: 'lead', canRead: true, canEdit: true });

function buildGroups(groups, existingGroups = []) {
  const oldGroups = new Map(existingGroups.map(g => [String(g.id), g]));
  const oldTodos = new Map(existingGroups.flatMap(g => g.todos.map(t => [String(t.id), t])));

  const placed = new Map();
  for (const group of groups)
    (group.todos ?? []).forEach((todo, index) =>
      placed.set(String(todo.id), { groupId: String(group.id), index, todo })
    );

  return groups.map(group => {
    const old = oldGroups.get(String(group.id));
    const todos = [...placed.values()]
      .filter(entry => entry.groupId === String(group.id))
      .sort((a, b) => a.index - b.index || (String(a.todo.id) < String(b.todo.id) ? -1 : 1))
      .map(({ todo }) => {
        const previous = oldTodos.get(String(todo.id));
        return todoRecord({
          ...todo,
          id: String(todo.id),
          createdBy: previous ? previous.createdBy : todo.createdBy,
          createdAt: previous ? previous.createdAt : toTimestamp(todo.createdAt),
          statusChangedAt: toTimestamp(todo.statusChangedAt),
          updatedAt: toTimestamp(todo.updatedAt),
        });
      });
    return groupRecord(
      {
        id: String(group.id),
        name: group.name,
        createdBy: old ? old.createdBy : group.createdBy,
        createdAt: old ? old.createdAt : toTimestamp(group.createdAt),
      },
      todos
    );
  });
}

async function hydrate(payload) {
  const stored = await transact([META], 'readonly', tx => getRecord(tx, META, USER_NAMES_KEY));
  const ids = new Set();
  collectActorIds(payload, ids);
  const names = new Map([...ids].map(id => [id, stored?.[id] || id]));
  names.set(GUEST_ID, GUEST_NAME);
  return JSON.parse(JSON.stringify(hydrateActorNames(payload, names)));
}

function collectImportedNames(value, found = {}) {
  if (!value || typeof value !== 'object') return found;
  if (Array.isArray(value)) {
    value.forEach(item => collectImportedNames(item, found));
    return found;
  }
  for (const [key, entry] of Object.entries(value)) {
    if (key.endsWith('ById') && typeof entry === 'string' && entry.trim()) {
      const name = value[`${key.slice(0, -2)}Name`];
      if (typeof name === 'string' && name.trim() && name !== entry) found[entry.trim()] = name.trim();
    }
    if (entry && typeof entry === 'object') collectImportedNames(entry, found);
  }
  return found;
}

const notFound = message => localError(404, message);
const badRequest = message => localError(400, message);
const invalid = result => localError(422, result.error);
const needsAccount = () => localError(403, 'This needs an account. Sign in to use it.');

async function readProject(projectId, { deleted = false } = {}) {
  const project = await transact([PROJECTS], 'readonly', tx => getRecord(tx, PROJECTS, String(projectId)));
  if (!project || Boolean(project.deletedAt) !== deleted)
    throw notFound(deleted ? 'Project not found in trash' : 'Project not found');

  return project;
}

const previousMeta = new WeakMap();

function changeProject(projectId, change, { deleted = false } = {}) {
  return transact([PROJECTS], 'readwrite', async tx => {
    const project = await getRecord(tx, PROJECTS, String(projectId));
    if (!project || Boolean(project.deletedAt) !== deleted)
      throw notFound(deleted ? 'Project not found in trash' : 'Project not found');

    previousMeta.set(project, projectMeta(project));
    const result = change(project);
    await putRecord(tx, PROJECTS, project);
    return result;
  });
}

const findGroup = (project, groupId) => {
  const group = project.groups.find(g => String(g.id) === String(groupId));
  if (!group) throw notFound('Group not found');
  return group;
};

async function changeResponse(project, extra) {
  const body = { ...extra, project: withAccess(previousMeta.get(project) ?? projectMeta(project)) };
  body.project.updatedAt = project.updatedAt;
  return hydrate(body);
}

async function publishProjectEvent(projectId, event, type = 'projects:changed') {
  localEvents.publish(type, await hydrate({ ...event, projectId }));
}

onOpen(async db => {
  const cutoff = trashCutoff();
  const expired = await transact(
    [PROJECTS],
    'readwrite',
    async tx => {
      const all = await getAllRecords(tx, PROJECTS);
      const old = all.filter(p => p.deletedAt && p.deletedAt < cutoff);
      for (const project of old) await deleteRecord(tx, PROJECTS, project.id);
      return old;
    },
    { db }
  );
  for (const project of expired) localEvents.publish('trash:changed', { op: 'trash.remove', projectId: project.id });
});

const byCreated = (a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : 1);

export async function getProjects() {
  const all = await transact([PROJECTS], 'readonly', tx => getAllRecords(tx, PROJECTS));
  const projects = all.filter(p => !p.deletedAt).sort(byCreated);
  return hydrate(projects.map(p => ({ ...withAccess(summaryProject(p)), teamName: null })));
}

export async function getProject(id) {
  const project = await readProject(id);
  return hydrate({ ...withAccess(fullProject(project)), teamName: null });
}

export async function createProject(name, teamId) {
  const sanitizedName = sanitizeInput(name);
  const validation = validateProjectName(sanitizedName);
  if (!validation.valid) throw badRequest(validation.error);
  if (teamId && teamId !== LOCAL_TEAM_ID) throw localError(403, 'Not a team member');

  const newProject = {
    name: sanitizedName.trim(),
    createdAt: nowIso(),
    createdBy: GUEST_ID,
    teamId: LOCAL_TEAM_ID,
    groups: [],
  };
  const projectValidation = validateProjectStructure(newProject);
  if (!projectValidation.valid) throw invalid(projectValidation);

  const saved = { ...newProject, id: uuidv7() };
  await transact([PROJECTS], 'readwrite', tx => putRecord(tx, PROJECTS, fullProject(saved)));

  await publishProjectEvent(saved.id, { op: 'project.sync' });
  return hydrate({ ...withAccess(saved), teamName: null });
}

export async function updateProject(id, data) {
  const updateData = sanitizeProject(normalizePayloadActorIds(data ?? {}));
  if (updateData.name) {
    const validation = validateProjectName(updateData.name);
    if (!validation.valid) throw badRequest(validation.error);
  }
  const includesGroups = Array.isArray(updateData.groups);

  const saved = await changeProject(id, project => {
    const { id: _id, createdBy: _createdBy, createdAt: _createdAt, teamId: _teamId, ...safeUpdateData } = updateData;
    const updated = {
      ...projectMeta(project),
      groups: includesGroups ? safeUpdateData.groups : [],
      ...safeUpdateData,
      id: project.id,
      createdBy: project.createdBy,
      createdAt: project.createdAt,
      teamId: project.teamId,
      name: safeUpdateData.name?.trim() || project.name,
      updatedAt: nowIso(),
    };
    const validation = validateProjectStructure(updated);
    if (!validation.valid) throw invalid(validation);

    project.name = updated.name;
    project.updatedAt = updated.updatedAt;
    if (includesGroups) project.groups = buildGroups(updated.groups, project.groups);
    return project;
  });

  await publishProjectEvent(saved.id, { op: 'project.sync' });
  const fresh = includesGroups ? fullProject(saved) : summaryProject(saved);
  return hydrate({ ...withAccess(fresh), teamName: null });
}

export async function reassignProjectTeam() {
  throw needsAccount();
}

export async function moveToTrash(id) {
  const project = await changeProject(id, p => {
    p.deletedAt = nowIso();
    p.deletedBy = GUEST_ID;
    return projectMeta(p);
  });

  await publishProjectEvent(project.id, { op: 'project.remove' });
  await publishProjectEvent(project.id, { op: 'trash.sync' }, 'trash:changed');
  return { message: 'Project moved to trash', project };
}

export async function createTodo(projectId, groupId, data) {
  let created;
  const project = await changeProject(projectId, p => {
    const now = nowIso();
    const fields = sanitizeTodoFields(normalizePayloadActorIds(data ?? {}));
    const todo = {
      id: uuidv7(),
      text: fields.text ?? '',
      ...(fields.notes !== undefined && { notes: fields.notes }),
      ...(fields.priority !== undefined && { priority: fields.priority }),
      progress: fields.progress ?? 'todo',
      createdBy: GUEST_ID,
      createdAt: now,
      statusChangedAt: now,
    };
    const validation = validateTodoInput(todo);
    if (!validation.valid) throw invalid(validation);

    created = todoRecord(todo);
    findGroup(p, groupId).todos.push(created);
    p.updatedAt = now;
    return p;
  });

  await publishProjectEvent(project.id, { op: 'todo.upsert', groupId: String(groupId), todo: created });
  return changeResponse(project, { todo: created });
}

const EDITABLE_TODO_FIELDS = ['text', 'notes', 'priority', 'progress', 'statusChangedAt', 'updatedBy', 'updatedAt'];

export async function updateTodo(projectId, groupId, todoId, changes) {
  let updated;
  const project = await changeProject(projectId, p => {
    const group = findGroup(p, groupId);
    const index = group.todos.findIndex(t => String(t.id) === String(todoId));
    if (index === -1) throw notFound('Todo not found');
    const existing = group.todos[index];

    const fields = sanitizeTodoFields(normalizePayloadActorIds(changes ?? {}));
    if (Object.keys(fields).length === 0) throw badRequest('No editable todo fields provided');

    const now = nowIso();
    if (fields.progress !== undefined && fields.progress !== existing.progress) fields.statusChangedAt = now;
    fields.updatedBy = GUEST_ID;
    fields.updatedAt = now;

    const validation = validateTodoInput({ ...existing, ...fields });
    if (!validation.valid) throw invalid(validation);

    const next = { ...existing };
    for (const key of EDITABLE_TODO_FIELDS)
      if (key in fields) next[key] = fields[key] === undefined ? null : fields[key];

    updated = todoRecord(next);
    group.todos[index] = updated;
    p.updatedAt = now;
    return p;
  });

  await publishProjectEvent(project.id, { op: 'todo.upsert', groupId: String(groupId), todo: updated });
  return changeResponse(project, { todo: updated });
}

export async function deleteTodo(projectId, groupId, todoId) {
  let deletedTodo;
  const project = await changeProject(projectId, p => {
    const group = findGroup(p, groupId);
    const index = group.todos.findIndex(t => String(t.id) === String(todoId));
    if (index === -1) throw notFound('Todo not found');
    [deletedTodo] = group.todos.splice(index, 1);
    p.updatedAt = nowIso();
    return p;
  });

  await publishProjectEvent(project.id, { op: 'todo.remove', groupId: String(groupId), todoId });
  return changeResponse(project, { success: true, deletedTodo });
}

export async function createGroup(projectId, name) {
  const sanitized = sanitizeInput(name);
  const validation = validateGroupName(sanitized);
  if (!validation.valid) throw badRequest(validation.error);

  let group;
  const project = await changeProject(projectId, p => {
    const now = nowIso();
    group = groupRecord({ id: uuidv7(), name: sanitized.trim(), createdBy: GUEST_ID, createdAt: now }, []);
    p.groups.push(group);
    p.updatedAt = now;
    return p;
  });

  await publishProjectEvent(project.id, { op: 'group.upsert', group: { id: group.id, name: group.name } });
  return changeResponse(project, { group });
}

export async function renameGroup(projectId, groupId, name) {
  const sanitized = sanitizeInput(name);
  const validation = validateGroupName(sanitized);
  if (!validation.valid) throw badRequest(validation.error);

  let group;
  const project = await changeProject(projectId, p => {
    const found = findGroup(p, groupId);
    found.name = sanitized.trim();
    p.updatedAt = nowIso();
    group = groupRecord(found, []);
    return p;
  });

  await publishProjectEvent(project.id, { op: 'group.upsert', group: { id: group.id, name: group.name } });
  return changeResponse(project, { group });
}

export async function deleteGroup(projectId, groupId) {
  let deletedGroup;
  const project = await changeProject(projectId, p => {
    const group = findGroup(p, groupId);
    p.groups = p.groups.filter(g => g !== group);
    p.updatedAt = nowIso();
    deletedGroup = groupRecord(group, []);
    return p;
  });

  await publishProjectEvent(project.id, { op: 'group.remove', groupId: deletedGroup.id });
  return changeResponse(project, { success: true, deletedGroup });
}

export async function getTrash() {
  const cutoff = trashCutoff();
  const all = await transact([PROJECTS], 'readonly', tx => getAllRecords(tx, PROJECTS));
  const trash = all
    .filter(p => p.deletedAt && p.deletedAt >= cutoff)
    .sort((a, b) => (a.deletedAt < b.deletedAt ? 1 : a.deletedAt > b.deletedAt ? -1 : 0));
  return hydrate(trash.map(p => withAccess(projectMeta(p))));
}

export async function getTrashItem(id) {
  return hydrate(withAccess(projectMeta(await readProject(id, { deleted: true }))));
}

export async function restoreFromTrash(id) {
  const project = await changeProject(
    id,
    p => {
      delete p.deletedAt;
      delete p.deletedBy;
      p.restoredAt = nowIso();
      return projectMeta(p);
    },
    { deleted: true }
  );

  await publishProjectEvent(project.id, { op: 'project.sync' });
  await publishProjectEvent(project.id, { op: 'trash.remove' }, 'trash:changed');
  return { message: 'Project restored', project };
}

export async function exportProject(id) {
  return hydrate(fullProject(await readProject(id)));
}

export async function importProject(raw, teamId) {
  if (!raw || typeof raw !== 'object') throw badRequest('Project data is required');
  const sanitized = sanitizeProject(normalizePayloadActorIds(extractImportableProject(raw, uuidv7)));

  const nameValid = validateProjectName(sanitized.name || '');
  if (!nameValid.valid) throw badRequest(nameValid.error);
  if (teamId && teamId !== LOCAL_TEAM_ID) throw localError(403, 'Not a team member');

  const newProject = {
    ...sanitized,
    id: uuidv7(),
    name: sanitized.name.trim(),
    createdBy: GUEST_ID,
    createdAt: nowIso(),
    teamId: LOCAL_TEAM_ID,
    groups: Array.isArray(sanitized.groups) ? sanitized.groups : [],
    updatedAt: null,
    deletedAt: null,
    deletedBy: null,
    restoredAt: null,
  };
  const validation = validateProjectStructure(newProject);
  if (!validation.valid) throw invalid(validation);

  const names = collectImportedNames(raw);
  await transact([PROJECTS, META], 'readwrite', async tx => {
    await putRecord(tx, PROJECTS, { ...projectMeta(newProject), groups: buildGroups(newProject.groups) });
    if (Object.keys(names).length) {
      const stored = (await getRecord(tx, META, USER_NAMES_KEY)) ?? {};
      await putRecord(tx, META, { ...stored, ...names }, USER_NAMES_KEY);
    }
  });

  await publishProjectEvent(newProject.id, { op: 'project.sync' });
  return hydrate(newProject);
}

export async function exportAccount() {
  const all = await transact([PROJECTS], 'readonly', tx => getAllRecords(tx, PROJECTS));
  const active = all.filter(p => !p.deletedAt).sort(byCreated);
  const payload = buildAccountExport(await hydrate(active.map(fullProject)));
  const blob = new Blob([serializeAccountExport(payload)], { type: 'application/json' });
  return { blob, filename: accountExportFilename(payload.exportedAt) };
}

export async function exportAllLocal() {
  const all = await transact([PROJECTS], 'readonly', tx => getAllRecords(tx, PROJECTS));
  return hydrate(all.sort(byCreated).map(fullProject));
}

export async function deleteLocal(id) {
  const project = await transact([PROJECTS], 'readwrite', async tx => {
    const found = await getRecord(tx, PROJECTS, String(id));
    if (found) await deleteRecord(tx, PROJECTS, found.id);
    return found;
  });
  if (!project) return;
  if (project.deletedAt) localEvents.publish('trash:changed', { op: 'trash.remove', projectId: project.id });
  else localEvents.publish('projects:changed', { op: 'project.remove', projectId: project.id });
}

export async function deleteAllLocal() {
  const all = await transact([PROJECTS, META], 'readwrite', async tx => {
    const projects = await getAllRecords(tx, PROJECTS);
    tx.objectStore(PROJECTS).clear();
    tx.objectStore(META).clear();
    return projects;
  });
  for (const project of all)
    if (project.deletedAt) localEvents.publish('trash:changed', { op: 'trash.remove', projectId: project.id });
    else localEvents.publish('projects:changed', { op: 'project.remove', projectId: project.id });
}

export async function createViewLink() {
  throw needsAccount();
}
