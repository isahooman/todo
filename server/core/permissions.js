import { getRequestSession } from '../services/auth.js';
import { getMemberRole } from '../services/teams.js';
import { loadProjectForUser, withGroups } from '../services/storage.js';
import { jsonError } from './http-utils.js';
import { checkRateLimit } from './rate-limit.js';

const WRITABLE_ROLES = new Set(['member', 'lead']);
const READABLE_ROLES = new Set([...WRITABLE_ROLES, 'viewer']);

const NO_ACCESS = { role: null, canRead: false, canWrite: false };

export async function requireAuth(req) {
  try {
    const session = await getRequestSession(req);
    if (session) return { authenticated: true, user: session.userId, role: 'user', error: null };
  } catch (e) {
    console.error('[AUTH] session validation failed:', e);
  }

  return { authenticated: false, error: jsonError('Authentication required', 401) };
}

export function accessForRole(role) {
  if (!role) return NO_ACCESS;
  return { role, canRead: READABLE_ROLES.has(role), canWrite: WRITABLE_ROLES.has(role) };
}

export async function getProjectAccess(authResult, project, roleCache = null) {
  if (!authResult?.authenticated || !project?.teamId) return NO_ACCESS;

  const { user } = authResult;
  const { teamId } = project;

  let role = null;
  if (roleCache) {
    if (!roleCache.has(teamId)) roleCache.set(teamId, await getMemberRole(teamId, user));

    role = roleCache.get(teamId);
  } else {
    role = await getMemberRole(teamId, user);
  }

  return accessForRole(role);
}

export function withAuth(handler, ...paramNames) {
  return async req => {
    const auth = await requireAuth(req);
    if (auth.error) return auth.error;

    const retryAfter = checkRateLimit(auth.user, req.method);
    if (retryAfter) {
      const response = jsonError('Too many requests', 429);
      response.headers.set('Retry-After', String(retryAfter));
      return response;
    }

    auth.clientId = req.headers.get('x-client-id');
    return handler(req, auth, ...paramNames.map(name => req.params?.[name]));
  };
}

export async function requireProjectAccess(auth, projectId, { write = false, groups = false, deleted = false } = {}) {
  const found = auth?.authenticated ? await loadProjectForUser(projectId, auth.user, { deleted }) : null;
  if (!found) return { error: jsonError(deleted ? 'Project not found in trash' : 'Project not found', 404) };

  const access = found.project.teamId ? accessForRole(found.role) : NO_ACCESS;
  if (!(write ? access.canWrite : access.canRead)) return { error: jsonError('Access denied', 403) };

  const project = groups ? await withGroups(found.project) : found.project;
  return { error: null, project, access, teamName: found.teamName, audience: found.audience };
}
