import { withAuth, requireProjectAccess } from '../core/permissions.js';
import {
  insertProject,
  loadProjects,
  hydratePayloadWithUserNames,
  normalizePayloadActorIds,
} from '../services/storage.js';
import { isTeamWriter, ensureUserTeam, getTeamAudienceUserIds } from '../services/teams.js';
import {
  sanitizeInput,
  sanitizeProject,
  validateProjectName,
  validateProjectStructure,
} from '../../shared/validation.js';
import { extractImportableProject, toTimestamp } from '../../shared/import.js';
import { replaceActorId } from '../../shared/actors.js';
import { accountExportFilename, buildAccountExport, serializeAccountExport } from '../../shared/account-export.js';
import { notifyProjectsChanged } from '../core/websocket.js';
import { jsonError, readJsonBody, teamGoneResponse } from '../core/http-utils.js';
import { MAX_IMPORT_BODY_SIZE } from '../config.js';

export const exportProject = withAuth(async (req, auth, projectId) => {
  const target = await requireProjectAccess(auth, projectId, { groups: true });
  if (target.error) return target.error;

  return Response.json(await hydratePayloadWithUserNames(target.project));
}, 'id');

export const exportAccount = withAuth(async (req, auth) => {
  const projects = await loadProjects({ memberId: auth.user });
  const payload = buildAccountExport(await hydratePayloadWithUserNames(projects));
  console.log(`[PROJECTS] account export by=${auth.user} projects=${projects.length}`);

  return new Response(serializeAccountExport(payload), {
    headers: {
      'Content-Type': 'application/json',
      'Content-Disposition': `attachment; filename="${accountExportFilename(payload.exportedAt)}"`,
    },
  });
});

const GUEST_ID = 'guest';

export const importProject = withAuth(async (req, auth) => {
  const { error: bodyError, data: payload } = await readJsonBody(req, { maxBytes: MAX_IMPORT_BODY_SIZE });
  if (bodyError) return bodyError;

  if (!payload?.project || typeof payload.project !== 'object') return jsonError('Project data is required');
  const migrate = payload.migrate === true;
  let extracted = normalizePayloadActorIds(extractImportableProject(payload.project, () => Bun.randomUUIDv7()));
  if (migrate) extracted = replaceActorId(extracted, GUEST_ID, auth.user);
  const sanitized = sanitizeProject(extracted);

  const nameValid = validateProjectName(sanitized.name || '');
  if (!nameValid.valid) return jsonError(nameValid.error, 422);

  let teamId = payload?.teamId ? sanitizeInput(payload.teamId).trim() : null;
  if (teamId) {
    if (!(await isTeamWriter(teamId, auth.user))) return jsonError('Not a team member', 403);
  } else {
    teamId = await ensureUserTeam(auth.user);
  }

  const newProject = {
    ...sanitized,
    id: Bun.randomUUIDv7(),
    name: sanitized.name.trim(),
    createdBy: auth.user,
    createdAt: (migrate && toTimestamp(payload.project.createdAt)) || new Date().toISOString(),
    teamId,
    groups: Array.isArray(sanitized.groups) ? sanitized.groups : [],
    updatedAt: migrate ? toTimestamp(payload.project.updatedAt) : null,
    deletedAt: null,
    deletedBy: null,
    restoredAt: null,
  };

  const structureValidation = validateProjectStructure(newProject);
  if (!structureValidation.valid) return jsonError(structureValidation.error, 422);

  const inserted = await insertProject(newProject).catch(teamGoneResponse);
  if (inserted instanceof Response) return inserted;

  console.log(`[PROJECTS] ${migrate ? 'migrated' : 'imported'} id=${newProject.id} by=${auth.user} teamId=${teamId}`);
  notifyProjectsChanged(await getTeamAudienceUserIds(teamId), {
    op: 'project.sync',
    projectId: newProject.id,
    origin: auth.clientId ?? null,
  });

  return Response.json(await hydratePayloadWithUserNames(newProject), { status: 201 });
});
