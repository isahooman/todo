import { checkConnection } from './services/db.js';
import { runMigrations } from './migrate.js';
import { offerLegacyImport } from './legacy-import.js';
import { startClusterEvents } from './core/cluster.js';
import { scheduleCleanupJobs } from './services/trash.js';
import { handleWebSocketConnection, handleWebSocketUpgrade, gracefulShutdown, setServer } from './core/websocket.js';
import { ensureClientBuilt, handleClientVersion } from './build.js';
import {
  withRoute,
  applyCachePolicy,
  jsonError,
  methodNotAllowedResponse,
  pathnameOf,
  serveStaticFile,
  applySecurityHeaders,
} from './core/http-utils.js';
import { exportAccount, exportProject, importProject } from './routes/export.js';
import { createViewLink, getProjectView } from './routes/views.js';
import { handleLogin, handleCallback, handleAuthMe, handleLogout, handleProviderLogout } from './routes/auth.js';
import {
  MAX_PAYLOAD_SIZE,
  MAX_IMPORT_BODY_SIZE,
  HOST,
  PORT,
  WEBSOCKET_BACKPRESSURE_LIMIT,
  WEBSOCKET_IDLE_TIMEOUT,
} from './config.js';
import {
  getAllProjects,
  getProject,
  createProject,
  updateProject,
  reassignProjectTeam,
  createGroup,
  renameGroup,
  deleteGroup,
  createTodo,
  updateTodo,
  deleteTodo,
  getTrash,
  getTrashItem,
  moveToTrash,
  restoreFromTrash,
  blockPermanentDelete,
} from './routes/projects.js';
import {
  getTeams,
  createTeamRoute,
  getTeamRoute,
  updateTeamRoute,
  deleteTeamRoute,
  inviteMember,
  listInvites,
  cancelInvite,
  getMyInvites,
  acceptInvite,
  declineInvite,
  removeMemberRoute,
} from './routes/teams.js';

const r = withRoute;

/**
 * API routes by path and method.
 * @type {object}
 * @author isahooman
 */
const apiRoutes = {
  '/api/client-version': { GET: r(handleClientVersion) },

  '/api/auth/login': { GET: r(handleLogin) },
  '/api/auth/callback': { GET: r(handleCallback) },
  '/api/auth/me': { GET: r(handleAuthMe) },
  '/api/auth/logout': { POST: r(handleLogout) },
  '/api/auth/provider-logout': { GET: r(handleProviderLogout) },

  '/api/export': { GET: r(exportAccount) },

  '/api/projects': { GET: r(getAllProjects), POST: r(createProject) },
  '/api/projects/trash': { GET: r(getTrash) },

  '/api/projects/:id': { GET: r(getProject), PUT: r(updateProject), DELETE: r(moveToTrash) },
  '/api/projects/:id/team': { PATCH: r(reassignProjectTeam) },
  '/api/projects/:id/trash': { POST: r(moveToTrash) },
  '/api/projects/:id/export': { GET: r(exportProject) },
  '/api/projects/import': { POST: r(importProject) },
  '/api/projects/:id/groups': { POST: r(createGroup) },
  '/api/projects/:id/groups/:groupId': { PATCH: r(renameGroup), DELETE: r(deleteGroup) },
  '/api/projects/trash/:id': { GET: r(getTrashItem), DELETE: r(blockPermanentDelete) },
  '/api/projects/trash/:id/restore': { POST: r(restoreFromTrash) },
  '/api/projects/:projectId/groups/:groupId/todos': { POST: r(createTodo) },
  '/api/projects/:projectId/groups/:groupId/todos/:todoId': {
    PATCH: r(updateTodo),
    DELETE: r(deleteTodo),
  },

  '/api/view-links': { POST: r(createViewLink) },
  '/api/view/:token': { GET: r(getProjectView) },

  '/api/teams/invites': { GET: r(getMyInvites) },
  '/api/teams/invites/:token/accept': { POST: r(acceptInvite) },
  '/api/teams/invites/:token': { DELETE: r(declineInvite) },
  '/api/teams': { GET: r(getTeams), POST: r(createTeamRoute) },
  '/api/teams/:id': { GET: r(getTeamRoute), PUT: r(updateTeamRoute), DELETE: r(deleteTeamRoute) },
  '/api/teams/:id/invites': { GET: r(listInvites), POST: r(inviteMember) },
  '/api/teams/:id/invites/:inviteId': { DELETE: r(cancelInvite) },
  '/api/teams/:id/members/me': { DELETE: r(removeMemberRoute) },
  '/api/teams/:id/members/:userId': { DELETE: r(removeMemberRoute) },
};

/**
 * Matches API routes to incoming requests and collects allowed methods for 405 responses.
 * @type {object[]}
 * @author isahooman
 */
const routePatterns = Object.entries(apiRoutes).map(([route, handlers]) => ({
  pattern: new RegExp(`^${route.replace(/:[^/]+/g, '[^/]+')}$`),
  methods: Object.keys(handlers),
}));

/**
 * Serves client files, and answers 404 or 405 for unmatched API requests.
 * @param {Request} req Incoming request.
 * @returns {Promise<Response>} The file or error response.
 * @author isahooman
 */
async function serveStatic(req) {
  const pathname = pathnameOf(req);
  const headers = new Headers();
  applySecurityHeaders(headers);
  const secured = response => {
    applySecurityHeaders(response.headers);
    return response;
  };

  try {
    if (pathname.startsWith('/api/')) {
      // Collect the methods that exist for this path so the 405 can list them.
      const allowed = [
        ...new Set(routePatterns.filter(({ pattern }) => pattern.test(pathname)).flatMap(({ methods }) => methods)),
      ];
      if (allowed.length === 0) return secured(jsonError('Not found', 404));
      const response = secured(jsonError('Method not allowed', 405));
      response.headers.set('Allow', allowed.join(', '));
      return response;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return secured(methodNotAllowedResponse('GET, HEAD'));

    const result = await serveStaticFile(pathname, {
      method: req.method,
      accept: req.headers.get('accept'),
      acceptEncoding: req.headers.get('accept-encoding'),
    });
    if (!result) {
      applyCachePolicy(pathname, headers, 404);
      return new Response('Not Found', { status: 404, headers });
    }

    if (result.type) headers.set('Content-Type', result.type);
    if (result.encoding) {
      headers.set('Content-Encoding', result.encoding);
      headers.append('Vary', 'Accept-Encoding');
    }
    applyCachePolicy(pathname, headers, 200);

    return new Response(result.body, { headers });
  } catch (error) {
    if (error instanceof URIError) return new Response('Bad Request', { status: 400 });
    console.error('[HTTP] static error:', error);
    return new Response('Internal server error', { status: 500 });
  }
}

/**
 * Starts the server and registers shutdown handlers.
 * @returns {Promise<void>} Resolves when the server is listening.
 * @author isahooman
 */
async function startServer() {
  let shuttingDown = false;

  try {
    await checkConnection().catch(error => {
      console.error(`[STORAGE] database unavailable: ${error.message}`);
      process.exit(1);
    });

    // Offer legacy import if the database is empty.
    await offerLegacyImport();
    await Promise.all([runMigrations(), ensureClientBuilt()]);
    await startClusterEvents();

    const server = Bun.serve({
      port: PORT,
      hostname: HOST,
      idleTimeout: 30,
      development: process.env.NODE_ENV !== 'production',
      error(error) {
        console.error('[HTTP] unhandled error:', error);
        return Response.json({ error: 'Internal server error' }, { status: 500 });
      },
      routes: apiRoutes,
      fetch: (req, bunServer) =>
        req.headers.get('upgrade') === 'websocket' ? handleWebSocketUpgrade(req, bunServer) : serveStatic(req),
      websocket: {
        ...handleWebSocketConnection,
        perMessageDeflate: false,
        maxPayloadLength: MAX_PAYLOAD_SIZE,
        idleTimeout: WEBSOCKET_IDLE_TIMEOUT,
        backpressureLimit: WEBSOCKET_BACKPRESSURE_LIMIT,
        closeOnBackpressureLimit: false,
        sendPings: true,
        publishToSelf: false,
      },
      maxRequestBodySize: MAX_IMPORT_BODY_SIZE,
    });

    setServer(server);
    console.log(`[SERVER] started ${server.url}`);

    scheduleCleanupJobs().catch(error => console.error('[CLEANUP] scheduler failed:', error));

    // Graceful shutdown
    const safeShutdown = async reason => {
      if (shuttingDown) return;
      shuttingDown = true;
      await gracefulShutdown(reason, server);
    };

    const signals = ['SIGTERM', 'SIGINT', process.platform === 'win32' ? 'SIGBREAK' : 'SIGHUP'];
    for (const signal of signals) process.once(signal, () => safeShutdown(signal));

    process.on('unhandledRejection', reason => {
      console.error('[SERVER] unhandled rejection:', reason);
    });
    process.once('uncaughtException', error => {
      console.error('[SERVER] uncaught exception:', error);
      safeShutdown('UNCAUGHT_EXCEPTION');
    });
  } catch (error) {
    console.error('[SERVER] failed to start:', error);
    process.exit(1);
  }
}

startServer();
