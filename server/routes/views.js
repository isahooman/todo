import { withAuth, requireProjectAccess } from '../core/permissions.js';
import { createViewToken, getProjectIdByViewToken } from '../services/views.js';
import { loadProject, hydratePayloadWithUserNames } from '../services/storage.js';
import { jsonError, readJsonBody } from '../core/http-utils.js';

export const createViewLink = withAuth(async (req, auth) => {
  const { error: bodyError, data } = await readJsonBody(req);
  if (bodyError) return bodyError;

  const pid = String(data.projectId || '');
  if (!pid) return jsonError('Project ID is required');

  const target = await requireProjectAccess(auth, pid, { write: true });
  if (target.error) return target.error;

  const token = await createViewToken(pid, auth.user);
  return Response.json({ token, projectId: pid }, { status: 201 });
});

export async function getProjectView(req) {
  const projectId = await getProjectIdByViewToken(req.params.token);
  if (!projectId) return jsonError('View link not found', 404);

  const project = await loadProject(projectId);
  if (!project) return jsonError('Project not found', 404);

  return Response.json(await hydratePayloadWithUserNames({ ...project, accessRole: 'viewer' }, { allowEmail: false }));
}
