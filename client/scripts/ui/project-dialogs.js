import * as projectsApi from '../api/projects.js';
import * as teamsApi from '../api/teams.js';
import { DialogBuilder } from './dialog-builder.js';
import { applyProjectEvent } from './project-sync.js';
import { isAccountExport } from '/shared/account-export.js';

function importErrorMessage(err) {
  if (err.status === 413)
    return err.body?.error ? `Project file is too large. ${err.body.error}.` : 'Project file is too large to import.';

  if (err.status) return `Import failed: ${err.message}`;
  return 'Import failed. Check your connection and try again.';
}

async function importAccountExport(payload, teamId) {
  const failed = [];
  for (const project of payload.projects)
    try {
      const imported = await projectsApi.importProject(project, teamId);
      applyProjectEvent({ op: 'project.sync', projectId: imported.id });
    } catch (err) {
      console.error('Failed to import project', project?.name, err);
      failed.push(`${project?.name || 'Unnamed project'}: ${importErrorMessage(err)}`);
    }

  return failed;
}

function showImportFailures(total, failed) {
  new DialogBuilder()
    .title('Some projects were not imported')
    .description(`Imported ${total - failed.length} of ${total} projects. These failed:`)
    .list(failed)
    .width(480)
    .button('OK', { close: true })
    .show();
}

export async function showAddProjectDialog() {
  let teamList = [];
  try {
    teamList = await teamsApi.getTeams();
  } catch (err) {
    console.error('Failed to load teams', err);
  }

  const builder = new DialogBuilder()
    .title('Add project')
    .input({ id: 'name', label: 'Project name', placeholder: 'My project', maxLength: 120 })
    .file({
      id: 'importFile',
      label: 'Or import a project or account export',
      accept: 'application/json',
    });

  if (teamList.length)
    builder.select({
      id: 'teamId',
      label: 'Create for',
      value: '',
      options: [{ value: '', text: 'Personal' }, ...teamList.map(t => ({ value: t.id, text: t.name }))],
    });

  builder
    .button('Cancel', { close: true })
    .button('Create', {
      submit: true,
      onClick: async instance => {
        const { name, importFile, teamId } = instance.values();
        const file = importFile?.[0];

        instance.setError('');
        if (file) {
          let project;
          try {
            project = JSON.parse(await file.text());
          } catch {
            instance.setError('This file is not a valid project export.');
            return;
          }
          if (isAccountExport(project)) {
            const failed = await importAccountExport(project, teamId || undefined);
            instance.close();
            if (failed.length) showImportFailures(project.projects.length, failed);
            return;
          }
          try {
            const imported = await projectsApi.importProject(project, teamId || undefined);
            applyProjectEvent({ op: 'project.sync', projectId: imported.id });
          } catch (err) {
            console.error('Failed to import project', err);
            instance.setError(importErrorMessage(err));
            return;
          }
        } else {
          const trimmed = name?.trim();
          if (!trimmed) return;
          const created = await projectsApi.createProject(trimmed, teamId || undefined);
          applyProjectEvent({ op: 'project.upsert', project: created });
        }

        instance.close();
      },
    })
    .show();
}

export function showRenameProjectDialog(project) {
  new DialogBuilder()
    .title('Rename project')
    .input({ id: 'name', label: 'Project name', value: project.name, maxLength: 120 })
    .button('Cancel', { close: true })
    .button('Save', {
      submit: true,
      onClick: async instance => {
        const name = instance.values().name?.trim();
        if (!name) return;
        const updated = await projectsApi.updateProject(project.id, { name });
        applyProjectEvent({ op: 'project.upsert', project: updated });
        instance.close();
      },
    })
    .show();
}

export function showAddGroupDialog(project) {
  new DialogBuilder()
    .title('Add group')
    .input({ id: 'name', label: 'Group name', placeholder: 'New group', maxLength: 120 })
    .button('Cancel', { close: true })
    .button('Add', {
      submit: true,
      onClick: async instance => {
        const name = instance.values().name?.trim();
        if (!name) return;
        const { group } = await projectsApi.createGroup(project.id, name);
        applyProjectEvent({ op: 'group.upsert', projectId: project.id, group });
        instance.close();
      },
    })
    .show();
}

export function showRenameGroupDialog(project, group) {
  new DialogBuilder()
    .title('Rename group')
    .input({ id: 'name', label: 'Group name', value: group.name, maxLength: 120 })
    .button('Cancel', { close: true })
    .button('Save', {
      submit: true,
      onClick: async instance => {
        const name = instance.values().name?.trim();
        if (!name) return;
        const { group: renamed } = await projectsApi.renameGroup(project.id, group.id, name);
        applyProjectEvent({ op: 'group.upsert', projectId: project.id, group: renamed });
        instance.close();
      },
    })
    .show();
}

export function showRemoveGroupDialog(project, group) {
  new DialogBuilder()
    .title('Remove group')
    .description(`Remove "${group.name}" and all of its todos? This cannot be undone.`)
    .button('Cancel', { close: true })
    .button('Remove', {
      style: 'danger',
      onClick: async instance => {
        await projectsApi.deleteGroup(project.id, group.id);
        applyProjectEvent({ op: 'group.remove', projectId: project.id, groupId: group.id });
        instance.close();
      },
    })
    .show();
}

export function showShareDialog(project) {
  let link = '';

  new DialogBuilder()
    .title('Share project')
    .description('Anyone with this link can view this project (read-only).')
    .input({ id: 'link', label: 'Share link', placeholder: 'Press generate to create a link', readOnly: true })
    .button('Close', { close: true })
    .button('Generate', {
      id: 'generate',
      onClick: async instance => {
        try {
          const { token } = await projectsApi.createViewLink(project.id);
          link = `${window.location.origin}/view/${token}`;
        } catch (err) {
          console.error('Failed to create share link', err);
          return;
        }
        instance.setValue('link', link);
        instance.setButtonHidden('generate', true);
        instance.setButtonHidden('copy', false);
      },
    })
    .button('Copy link', {
      id: 'copy',
      hidden: true,
      onClick: () => navigator.clipboard.writeText(link),
    })
    .show();
}

export async function showMoveProjectDialog(project) {
  let teamList = [];
  try {
    teamList = await teamsApi.getTeams();
  } catch (err) {
    console.error('Failed to load teams', err);
  }

  const currentTeamId = teamList.some(t => t.id === project.teamId) ? project.teamId : '';

  new DialogBuilder()
    .title('Move project')
    .description(`Choose where "${project.name}" should live.`)
    .select({
      id: 'teamId',
      label: 'Move to team',
      value: currentTeamId,
      options: [{ value: '', text: 'Personal' }, ...teamList.map(t => ({ value: t.id, text: t.name }))],
    })
    .button('Close', { close: true })
    .button('Move', {
      submit: true,
      onClick: async instance => {
        const { teamId } = instance.values();
        if (teamId === currentTeamId) return;
        const moved = await projectsApi.reassignProjectTeam(project.id, teamId);
        applyProjectEvent({ op: 'project.upsert', project: moved });
        instance.close();
      },
    })
    .show();
}

function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export async function downloadProjectExport(project) {
  try {
    const full = await projectsApi.exportProject(project.id);
    saveBlob(new Blob([JSON.stringify(full, null, 2)], { type: 'application/json' }), `${full.name || 'project'}.json`);
  } catch (err) {
    console.error('Failed to export project', err);
  }
}

export async function downloadAccountExport() {
  try {
    const { blob, filename } = await projectsApi.exportAccount();
    saveBlob(blob, filename);
  } catch (err) {
    console.error('Failed to export account', err);
    new DialogBuilder()
      .title('Export failed')
      .description(err.status ? err.message : 'Check your connection and try again.')
      .button('OK', { close: true })
      .show();
  }
}

export function showTrashProjectDialog(project) {
  new DialogBuilder()
    .title('Trash project')
    .description(`Move "${project.name}" to trash? You can restore it within the retention window.`)
    .button('Cancel', { close: true })
    .button('Trash', {
      style: 'danger',
      onClick: async instance => {
        await projectsApi.moveToTrash(project.id);
        applyProjectEvent({ op: 'project.remove', projectId: project.id });
        applyProjectEvent({ op: 'trash.sync', projectId: project.id });
        instance.close();
      },
    })
    .show();
}

const TRASH_RETENTION_DAYS = 7;
const trashCountdownFormat = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });

export function formatTimeUntilDeletion(deletedAt) {
  const deletedMs = new Date(deletedAt).getTime();
  if (!Number.isFinite(deletedMs)) return 'Deletion time unknown';

  const remainingMs = deletedMs + TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000 - Date.now();
  if (remainingMs <= 0) return 'Deletes soon';

  const days = Math.round(remainingMs / 86400000);
  if (days >= 1) return `Deletes ${trashCountdownFormat.format(days, 'day')}`;

  const hours = Math.max(1, Math.round(remainingMs / 3600000));
  return `Deletes ${trashCountdownFormat.format(hours, 'hour')}`;
}

export async function restoreProject(trashItem) {
  try {
    await projectsApi.restoreFromTrash(trashItem.id);
    applyProjectEvent({ op: 'trash.remove', projectId: trashItem.id });
    applyProjectEvent({ op: 'project.sync', projectId: trashItem.id });
  } catch (err) {
    console.error('Failed to restore project', err);
  }
}
