import * as projectsApi from '../api/projects.js';
import { isGone } from '../api/http.js';
import { applyProjectChange, syncCurrentProject } from './main-content.js';
import {
  refreshSideNav,
  removeGroup,
  removeProject,
  removeTrashItem,
  upsertGroup,
  upsertProject,
  upsertTrashItem,
} from './side-nav.js';

async function syncProject(projectId) {
  try {
    const project = await projectsApi.getProject(projectId);
    applyProjectEvent({ op: 'project.upsert', project });
  } catch (err) {
    if (!isGone(err)) return console.error('Failed to sync project', err);
    applyProjectEvent({ op: 'project.remove', projectId });
  }
}

async function syncTrashItem(projectId) {
  try {
    upsertTrashItem(await projectsApi.getTrashItem(projectId));
  } catch (err) {
    if (!isGone(err)) return console.error('Failed to sync trash item', err);
    removeTrashItem(projectId);
  }
}

export function applyProjectEvent(event) {
  switch (event.op) {
    case 'todo.upsert':
    case 'todo.remove':
      applyProjectChange(event);
      break;
    case 'group.upsert':
      upsertGroup(event.projectId, event.group);
      applyProjectChange(event);
      break;
    case 'group.remove':
      removeGroup(event.projectId, event.groupId);
      applyProjectChange(event);
      break;
    case 'project.upsert':
      upsertProject(event.project);
      applyProjectChange({ op: 'project.update', projectId: event.project.id, project: event.project });
      break;
    case 'project.remove':
      removeProject(event.projectId);
      applyProjectChange(event);
      break;
    case 'project.sync':
      return syncProject(event.projectId);
    case 'trash.sync':
      return syncTrashItem(event.projectId);
    case 'trash.remove':
      removeTrashItem(event.projectId);
      break;
    case 'reset':
      return refreshSideNav();
  }
}

let resyncing = null;

export function resyncAll() {
  resyncing ??= Promise.all([refreshSideNav(), syncCurrentProject()])
    .catch(err => console.error('Resync failed', err))
    .finally(() => {
      resyncing = null;
    });
  return resyncing;
}
