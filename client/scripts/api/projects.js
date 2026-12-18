import { get, post, put, patch, del, download } from './http.js';
import { isGuest } from '../mode.js';
import * as local from '../local/projects.js';

export function getProjects() {
  if (isGuest()) return local.getProjects();
  return get('/api/projects');
}

export function getProject(id) {
  if (isGuest()) return local.getProject(id);
  return get(`/api/projects/${id}`);
}

export function createProject(name, teamId) {
  if (isGuest()) return local.createProject(name, teamId);
  const body = { name };
  if (teamId) body.teamId = teamId;
  return post('/api/projects', body);
}

export function updateProject(id, data) {
  if (isGuest()) return local.updateProject(id, data);
  return put(`/api/projects/${id}`, data);
}

export function reassignProjectTeam(id, teamId) {
  if (isGuest()) return local.reassignProjectTeam(id, teamId);
  return patch(`/api/projects/${id}/team`, { teamId: teamId || null });
}

export function moveToTrash(id) {
  if (isGuest()) return local.moveToTrash(id);
  return del(`/api/projects/${id}`);
}

export function createTodo(projectId, groupId, todo) {
  if (isGuest()) return local.createTodo(projectId, groupId, todo);
  return post(`/api/projects/${projectId}/groups/${groupId}/todos`, todo);
}

export function updateTodo(projectId, groupId, todoId, changes) {
  if (isGuest()) return local.updateTodo(projectId, groupId, todoId, changes);
  return patch(`/api/projects/${projectId}/groups/${groupId}/todos/${todoId}`, changes);
}

export function deleteTodo(projectId, groupId, todoId) {
  if (isGuest()) return local.deleteTodo(projectId, groupId, todoId);
  return del(`/api/projects/${projectId}/groups/${groupId}/todos/${todoId}`);
}

export function createGroup(projectId, name) {
  if (isGuest()) return local.createGroup(projectId, name);
  return post(`/api/projects/${projectId}/groups`, { name });
}

export function renameGroup(projectId, groupId, name) {
  if (isGuest()) return local.renameGroup(projectId, groupId, name);
  return patch(`/api/projects/${projectId}/groups/${groupId}`, { name });
}

export function deleteGroup(projectId, groupId) {
  if (isGuest()) return local.deleteGroup(projectId, groupId);
  return del(`/api/projects/${projectId}/groups/${groupId}`);
}

export function getTrash() {
  if (isGuest()) return local.getTrash();
  return get('/api/projects/trash');
}

export function getTrashItem(id) {
  if (isGuest()) return local.getTrashItem(id);
  return get(`/api/projects/trash/${id}`);
}

export function restoreFromTrash(id) {
  if (isGuest()) return local.restoreFromTrash(id);
  return post(`/api/projects/trash/${id}/restore`);
}

export function exportProject(id) {
  if (isGuest()) return local.exportProject(id);
  return get(`/api/projects/${id}/export`);
}

export function exportAccount() {
  if (isGuest()) return local.exportAccount();
  return download('/api/export');
}

export function importProject(project, teamId, { migrate = false } = {}) {
  if (isGuest()) return local.importProject(project, teamId);
  const body = { project };
  if (teamId) body.teamId = teamId;
  if (migrate) body.migrate = true;
  return post('/api/projects/import', body);
}

export function createViewLink(projectId) {
  if (isGuest()) return local.createViewLink(projectId);
  return post('/api/view-links', { projectId });
}

export function getProjectView(token) {
  return get(`/api/view/${token}`);
}
