import { withAuth, requireProjectAccess, getProjectAccess, accessForRole } from '../core/permissions.js';
import {
  loadProjects,
  loadProject,
  withGroups,
  updateProjectContent,
  setProjectTeam,
  insertProject,
  insertGroup,
  renameGroupById,
  deleteGroupById,
  findTodo,
  insertTodo,
  updateTodoFields,
  deleteTodoById,
  loadTrash,
  hydratePayloadWithUserNames,
  normalizePayloadActorIds,
} from '../services/storage.js';
import {
  sanitizeInput,
  sanitizeProject,
  sanitizeTodoFields,
  validateProjectName,
  validateProjectStructure,
  validateGroupName,
  validateTodoInput,
} from '../../shared/validation.js';
import { notifyProjectsChanged, notifyTrashChanged } from '../core/websocket.js';
import {
  ensureUserTeam,
  isTeamWriter,
  getTeamAudienceUserIds,
  getTeamsByIds,
  getUserTeams,
} from '../services/teams.js';
import { moveProjectToTrash, restoreProjectFromTrash, trashCutoff } from '../services/trash.js';
import { jsonError, readJsonBody, teamGoneResponse } from '../core/http-utils.js';

async function projectAudienceIds(project) {
  return [...new Set((await getTeamAudienceUserIds(project.teamId)).filter(Boolean))];
}

function withAccess(project, access) {
  return {
    ...project,
    accessRole: access.role,
    canRead: access.canRead,
    canEdit: access.canWrite,
  };
}

async function attachProjectAccess(auth, project, roleCache = null) {
  if (!project) return project;
  return withAccess(project, await getProjectAccess(auth, project, roleCache));
}

const teamDisplayName = team => (team?.scope === 'user' ? null : (team?.name ?? null));

async function withTeamName(project) {
  const team = (await getTeamsByIds([project.teamId])).get(project.teamId);
  return { ...project, teamName: teamDisplayName(team) };
}

function projectEvent(auth, project, event) {
  return { ...event, projectId: project.id, origin: auth.clientId ?? null };
}

async function notifyProject(auth, project, event, audience) {
  const [ids, payload] = await Promise.all([
    audience ?? projectAudienceIds(project),
    hydratePayloadWithUserNames(projectEvent(auth, project, event)),
  ]);
  notifyProjectsChanged(ids, payload);
}

const groupSummary = group => ({ id: group.id, name: group.name });

async function respondWithChange(auth, target, updatedAt, extra, event, status = 200) {
  const { project, access, audience } = target;
  const [eventPayload, body] = await hydratePayloadWithUserNames([
    projectEvent(auth, project, event),
    { ...extra, project: withAccess(project, access) },
  ]);

  notifyProjectsChanged(audience, eventPayload);
  body.project.updatedAt = updatedAt;
  return Response.json(body, { status });
}

export const getAllProjects = withAuth(async (req, auth) => {
  const [teams, accessible] = await Promise.all([
    getUserTeams(auth.user),
    loadProjects({ memberId: auth.user, groups: 'summary' }),
  ]);

  const teamsById = new Map(teams.map(team => [team.id, team]));
  const withAccessList = accessible.map(p => {
    const team = teamsById.get(p.teamId);
    return { ...withAccess(p, accessForRole(team?.role ?? null)), teamName: teamDisplayName(team) };
  });
  return Response.json(await hydratePayloadWithUserNames(withAccessList));
});

export const getProject = withAuth(async (req, auth, projectId) => {
  const target = await requireProjectAccess(auth, projectId, { groups: true });
  if (target.error) return target.error;

  return Response.json(
    await hydratePayloadWithUserNames({ ...withAccess(target.project, target.access), teamName: target.teamName })
  );
}, 'id');

export const createProject = withAuth(async (req, auth) => {
  const { error: bodyError, data } = await readJsonBody(req);
  if (bodyError) return bodyError;

  const sanitizedName = sanitizeInput(data.name);
  const validation = validateProjectName(sanitizedName);
  if (!validation.valid) return jsonError(validation.error, 422);

  let teamId = data.teamId ? sanitizeInput(data.teamId).trim() : null;
  if (teamId) {
    if (!(await isTeamWriter(teamId, auth.user))) return jsonError('Not a team member', 403);
  } else {
    teamId = await ensureUserTeam(auth.user);
  }

  const now = new Date().toISOString();
  const newProject = {
    name: sanitizedName.trim(),
    createdAt: now,
    createdBy: auth.user,
    teamId,
    groups: [],
  };

  const projectValidation = validateProjectStructure(newProject);
  if (!projectValidation.valid) return jsonError(projectValidation.error, 422);

  const id = await insertProject(newProject).catch(teamGoneResponse);
  if (id instanceof Response) return id;
  const savedProject = { ...newProject, id };

  console.log(`[PROJECTS] created id=${id} by=${auth.user} teamId=${teamId}`);
  const [, response] = await Promise.all([
    notifyProject(auth, savedProject, { op: 'project.sync' }),
    attachProjectAccess(auth, savedProject).then(withTeamName).then(hydratePayloadWithUserNames),
  ]);

  return Response.json(response, { status: 201 });
});

export const updateProject = withAuth(async (req, auth, projectId) => {
  const { error: bodyError, data } = await readJsonBody(req);
  if (bodyError) return bodyError;

  const updateData = sanitizeProject(normalizePayloadActorIds(data));

  if (updateData.name) {
    const validation = validateProjectName(updateData.name);
    if (!validation.valid) return jsonError(validation.error, 422);
  }

  const includesGroups = Array.isArray(updateData.groups);
  const target = await requireProjectAccess(auth, projectId, { write: true, groups: includesGroups });
  if (target.error) return target.error;
  const { project: oldProject } = target;

  const { id: _id, createdBy: _createdBy, createdAt: _createdAt, teamId: _teamId, ...safeUpdateData } = updateData;
  const updatedProject = {
    ...oldProject,
    ...safeUpdateData,
    id: oldProject.id,
    createdBy: oldProject.createdBy,
    createdAt: oldProject.createdAt,
    teamId: oldProject.teamId,
    name: safeUpdateData.name?.trim() || oldProject.name,
    updatedAt: new Date().toISOString(),
  };

  const projectValidation = validateProjectStructure(updatedProject);
  if (!projectValidation.valid) return jsonError(projectValidation.error, 422);

  const saved = await updateProjectContent(projectId, {
    name: updatedProject.name,
    updatedAt: updatedProject.updatedAt,
    groups: includesGroups ? updatedProject.groups : undefined,
  });
  if (!saved) return jsonError('Project not found', 404);
  const { groups: _groups, ...oldFields } = oldProject;
  const savedProject = { ...oldFields, name: updatedProject.name, updatedAt: updatedProject.updatedAt };

  const [, fresh] = await Promise.all([
    notifyProject(auth, savedProject, { op: 'project.sync' }, target.audience),
    includesGroups ? loadProject(projectId) : withGroups(savedProject, { groups: 'summary' }),
  ]);
  return Response.json(
    await hydratePayloadWithUserNames({
      ...withAccess(fresh ?? savedProject, target.access),
      teamName: target.teamName,
    })
  );
}, 'id');

export const reassignProjectTeam = withAuth(async (req, auth, projectId) => {
  const { error: bodyError, data } = await readJsonBody(req, { allowEmpty: true });
  if (bodyError) return bodyError;

  const target = await requireProjectAccess(auth, projectId, { write: true });
  if (target.error) return target.error;
  const { project: oldProject } = target;

  const requestedTeamId = data.teamId ? sanitizeInput(String(data.teamId)).trim() : null;
  if (requestedTeamId && !(await isTeamWriter(requestedTeamId, auth.user))) return jsonError('Not a team member', 403);

  const newTeamId = requestedTeamId || (await ensureUserTeam(auth.user));

  if (newTeamId === oldProject.teamId)
    return Response.json(await hydratePayloadWithUserNames(withAccess(oldProject, target.access)));

  const updatedProject = await setProjectTeam(projectId, newTeamId, new Date().toISOString()).catch(teamGoneResponse);
  if (updatedProject instanceof Response) return updatedProject;
  if (!updatedProject) return jsonError('Project not found', 404);

  console.log(`[PROJECTS] reassigned id=${projectId} team=${oldProject.teamId}->${newTeamId} by=${auth.user}`);

  const newAudience = await projectAudienceIds(updatedProject);
  const [, fresh] = await Promise.all([
    notifyProject(auth, updatedProject, { op: 'project.sync' }, [...new Set([...target.audience, ...newAudience])]),
    loadProject(projectId),
  ]);

  return Response.json(
    await hydratePayloadWithUserNames(await withTeamName(await attachProjectAccess(auth, fresh ?? updatedProject)))
  );
}, 'id');

export const createGroup = withAuth(async (req, auth, projectId) => {
  const { error: bodyError, data } = await readJsonBody(req);
  if (bodyError) return bodyError;

  const name = sanitizeInput(data.name);
  const validation = validateGroupName(name);
  if (!validation.valid) return jsonError(validation.error, 422);

  const target = await requireProjectAccess(auth, projectId, { write: true });
  if (target.error) return target.error;

  const now = new Date().toISOString();
  const newGroup = await insertGroup(
    target.project.id,
    { id: Bun.randomUUIDv7(), name: name.trim(), createdBy: auth.user, createdAt: now, todos: [] },
    now
  );
  if (!newGroup) return jsonError('Project not found', 404);

  return respondWithChange(
    auth,
    target,
    now,
    { group: newGroup },
    { op: 'group.upsert', group: groupSummary(newGroup) },
    201
  );
}, 'id');

export const renameGroup = withAuth(
  async (req, auth, projectId, groupId) => {
    const { error: bodyError, data } = await readJsonBody(req);
    if (bodyError) return bodyError;

    const name = sanitizeInput(data.name);
    const validation = validateGroupName(name);
    if (!validation.valid) return jsonError(validation.error, 422);

    const target = await requireProjectAccess(auth, projectId, { write: true });
    if (target.error) return target.error;

    const now = new Date().toISOString();
    const group = await renameGroupById(target.project.id, groupId, name.trim(), now);
    if (!group) return jsonError('Group not found', 404);

    return respondWithChange(auth, target, now, { group }, { op: 'group.upsert', group: groupSummary(group) });
  },
  'id',
  'groupId'
);

export const deleteGroup = withAuth(
  async (req, auth, projectId, groupId) => {
    const target = await requireProjectAccess(auth, projectId, { write: true });
    if (target.error) return target.error;

    const now = new Date().toISOString();
    const deletedGroup = await deleteGroupById(target.project.id, groupId, now);
    if (!deletedGroup) return jsonError('Group not found', 404);

    return respondWithChange(
      auth,
      target,
      now,
      { success: true, deletedGroup },
      { op: 'group.remove', groupId: deletedGroup.id ?? groupId }
    );
  },
  'id',
  'groupId'
);

export const createTodo = withAuth(
  async (req, auth, projectId, groupId) => {
    const { error: bodyError, data } = await readJsonBody(req);
    if (bodyError) return bodyError;

    const target = await requireProjectAccess(auth, projectId, { write: true });
    if (target.error) return target.error;

    const now = new Date().toISOString();
    const fields = sanitizeTodoFields(normalizePayloadActorIds(data));
    const todo = {
      id: Bun.randomUUIDv7(),
      text: fields.text ?? '',
      ...(fields.notes !== undefined && { notes: fields.notes }),
      ...(fields.priority !== undefined && { priority: fields.priority }),
      progress: fields.progress ?? 'todo',
      createdBy: auth.user,
      createdAt: now,
      statusChangedAt: now,
    };

    const validation = validateTodoInput(todo);
    if (!validation.valid) return jsonError(validation.error, 422);

    const created = await insertTodo(target.project.id, groupId, todo, now);
    if (!created) return jsonError('Group not found', 404);

    return respondWithChange(
      auth,
      target,
      now,
      { todo: created },
      { op: 'todo.upsert', groupId: String(groupId), todo: created },
      201
    );
  },
  'projectId',
  'groupId'
);

export const updateTodo = withAuth(
  async (req, auth, projectId, groupId, todoId) => {
    const { error: bodyError, data } = await readJsonBody(req);
    if (bodyError) return bodyError;

    const target = await requireProjectAccess(auth, projectId, { write: true });
    if (target.error) return target.error;

    const found = await findTodo(target.project.id, groupId, todoId);
    if (!found) return jsonError('Group not found', 404);
    const existing = found.todo;
    if (!existing) return jsonError('Todo not found', 404);

    const fields = sanitizeTodoFields(normalizePayloadActorIds(data));
    if (Object.keys(fields).length === 0) return jsonError('No editable todo fields provided');

    const now = new Date().toISOString();
    if (fields.progress !== undefined && fields.progress !== existing.progress) fields.statusChangedAt = now;

    fields.updatedBy = auth.user;
    fields.updatedAt = now;

    const validation = validateTodoInput({ ...existing, ...fields });
    if (!validation.valid) return jsonError(validation.error, 422);

    const updated = await updateTodoFields(target.project.id, groupId, todoId, fields, now);
    if (!updated) return jsonError('Todo not found', 404);

    return respondWithChange(
      auth,
      target,
      now,
      { todo: updated },
      { op: 'todo.upsert', groupId: String(groupId), todo: updated }
    );
  },
  'projectId',
  'groupId',
  'todoId'
);

export const deleteTodo = withAuth(
  async (req, auth, projectId, groupId, todoId) => {
    const target = await requireProjectAccess(auth, projectId, { write: true });
    if (target.error) return target.error;

    const now = new Date().toISOString();
    const result = await deleteTodoById(target.project.id, groupId, todoId, now);
    if (!result) return jsonError('Group not found', 404);
    if (!result.todo) return jsonError('Todo not found', 404);

    return respondWithChange(
      auth,
      target,
      now,
      { success: true, deletedTodo: result.todo },
      { op: 'todo.remove', groupId: String(groupId), todoId }
    );
  },
  'projectId',
  'groupId',
  'todoId'
);

export const moveToTrash = withAuth(async (req, auth, projectId) => {
  const target = await requireProjectAccess(auth, projectId, { write: true });
  if (target.error) return target.error;
  const { project } = target;

  const { audience } = target;
  const moved = await moveProjectToTrash(projectId, auth.user);
  if (!moved) return jsonError('Project not found', 404);

  console.log(`[TRASH] moved id=${projectId} by=${auth.user}`);
  await notifyProject(auth, project, { op: 'project.remove' }, audience);
  notifyTrashChanged(audience, await hydratePayloadWithUserNames(projectEvent(auth, project, { op: 'trash.sync' })));

  return Response.json({ message: 'Project moved to trash', project: moved.project });
}, 'id');

export const getTrashItem = withAuth(async (req, auth, projectId) => {
  const target = await requireProjectAccess(auth, projectId, { deleted: true });
  if (target.error) return target.error;

  return Response.json(await hydratePayloadWithUserNames(withAccess(target.project, target.access)));
}, 'id');

export const getTrash = withAuth(async (req, auth) => {
  const [teams, trash] = await Promise.all([
    getUserTeams(auth.user),
    loadTrash({ memberId: auth.user, since: trashCutoff() }),
  ]);

  const roles = new Map(teams.map(team => [team.id, team.role]));
  const withAccessList = trash.map(item => withAccess(item, accessForRole(roles.get(item.teamId) ?? null)));
  return Response.json(await hydratePayloadWithUserNames(withAccessList));
});

export const restoreFromTrash = withAuth(async (req, auth, projectId) => {
  const target = await requireProjectAccess(auth, projectId, { write: true, deleted: true });
  if (target.error) return target.error;
  const { project: trashedProject } = target;

  const { audience } = target;
  const restored = await restoreProjectFromTrash(projectId);
  if (!restored) return jsonError('Project not found in trash', 404);

  console.log(`[TRASH] restored id=${projectId} by=${auth.user}`);
  await notifyProject(auth, trashedProject, { op: 'project.sync' }, audience);
  notifyTrashChanged(
    audience,
    await hydratePayloadWithUserNames(projectEvent(auth, trashedProject, { op: 'trash.remove' }))
  );

  return Response.json({ message: 'Project restored', project: restored.project });
}, 'id');

export function blockPermanentDelete() {
  console.warn('[TRASH] blocked permanent-delete attempt via API');
  return jsonError('Permanent deletion is not allowed via API.', 403);
}
