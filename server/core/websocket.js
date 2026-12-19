import {
  WS_LOG_ENABLED,
  WS_DEBUG_ENABLED,
  SHUTDOWN_WS_CLOSE_TIMEOUT,
  SHUTDOWN_CLIENT_MESSAGE_DELAY,
  SHUTDOWN_FORCE_EXIT_TIMEOUT,
  SHUTDOWN_VALIDATE_TIMEOUT,
} from '../config.js';
import { countProjects } from '../services/storage.js';
import { getSessionFromCookie, getSessionByToken } from '../services/auth.js';
import { closeDb } from '../services/db.js';
import { broadcast, onClusterEvent, stopClusterEvents } from './cluster.js';
import { pathnameOf } from './http-utils.js';
const TOPIC_BROWSERS = 'browsers';
const userTopic = userId => `user:${userId}`;

const allClients = new Set();
let _drainResolve = null;
let _shuttingDown = false;

function forget(ws) {
  allClients.delete(ws);
  if (allClients.size === 0 && _drainResolve) {
    _drainResolve();
    _drainResolve = null;
  }
}

let _server = null;

export function setServer(server) {
  _server = server;
}

const wsInfo = WS_LOG_ENABLED ? (...args) => console.log('[WS]', ...args) : () => undefined;
const wsDebug = WS_DEBUG_ENABLED ? (...args) => console.log('[WS][DBG]', ...args) : () => undefined;

function upgradeOrFail(server, req, data) {
  return server.upgrade(req, { data }) ? undefined : new Response('WebSocket upgrade failed', { status: 400 });
}

// Browsers always send Origin on WebSocket handshakes; reject cross-site ones (defense-in-depth on top of SameSite).
function isSameOrigin(req) {
  const origin = req.headers.get('origin');
  if (!origin) return true;
  const host = req.headers.get('host');
  return !!host && URL.canParse(origin) && new URL(origin).host === host;
}

export async function handleWebSocketUpgrade(req, server) {
  if (pathnameOf(req) !== '/ws') return new Response('WebSocket endpoint not found', { status: 404 });

  if (!isSameOrigin(req)) return new Response('Forbidden origin', { status: 403 });

  if (_shuttingDown) return new Response('Server shutting down', { status: 503, headers: { Connection: 'close' } });

  const session = await getSessionByToken(getSessionFromCookie(req));

  if (session?.userId)
    return upgradeOrFail(server, req, {
      userId: String(session.userId),
      authenticated: true,
      role: 'user',
      channelType: 'user',
    });

  return new Response('Authentication required', { status: 401 });
}

export const handleWebSocketConnection = {
  open(ws) {
    ws.data ??= {};

    allClients.add(ws);

    ws.subscribe(TOPIC_BROWSERS);

    if (ws.data.userId) ws.subscribe(userTopic(ws.data.userId));

    wsInfo(`Client connected${ws.data.userId ? ` user=${ws.data.userId}` : ' (no user)'}. Total:`, allClients.size);
  },

  message(ws, message) {
    if (typeof message !== 'string') return;
    wsDebug('←', message.length > 100 ? message.slice(0, 100) + '...' : message);
  },

  close(ws, code) {
    forget(ws);
    wsInfo('Client disconnected (code=' + code + '). Total:', allClients.size);
  },

  error(ws, error) {
    console.error('[WS] Error:', error);
    forget(ws);
    wsInfo('Client removed. Total:', allClients.size);
  },
};

function publish(topic, type, data) {
  if (!_server) return { successCount: 0, errorCount: 0 };
  const sent = _server.publish(topic, JSON.stringify({ type, data }));
  wsInfo(`Publish '${type}' to topic='${topic}' sent=${sent}`);
  return { successCount: sent, errorCount: 0 };
}

export function emitToBrowserClients(type, data = null) {
  return publish(TOPIC_BROWSERS, type, data);
}

export function emitToUser(userId, type, data = null) {
  return emitToUsers(userId ? [userId] : [], type, data);
}

function publishToUsers(ids, type, data) {
  if (!_server) return 0;
  const payload = JSON.stringify({ type, data });
  let successCount = 0;
  for (const id of ids) successCount += _server.publish(userTopic(id), payload);
  wsInfo(`Publish '${type}' to ${ids.length} user(s) sent=${successCount}`);
  return successCount;
}

function resyncHint(data) {
  return data?.projectId
    ? { op: 'project.sync', projectId: data.projectId, origin: data.origin ?? null }
    : { op: 'reset' };
}

onClusterEvent('ws.users', ({ userIds, type, data }) => publishToUsers(userIds, type, data));

export function emitToUsers(userIds, type, data = null) {
  const ids = [...new Set((Array.isArray(userIds) ? userIds : []).map(id => String(id)).filter(Boolean))];
  if (!ids.length) return { successCount: 0, errorCount: 0 };
  const successCount = publishToUsers(ids, type, data);
  if (!broadcast('ws.users', { userIds: ids, type, data }))
    if (!broadcast('ws.users', { userIds: ids, type, data: resyncHint(data) }))
      console.warn(`[CLUSTER] dropped '${type}' for ${ids.length} user(s): too large to broadcast`);

  return { successCount, errorCount: 0 };
}

export const notifyProjectsChanged = (userIds, data) => emitToUsers(userIds, 'projects:changed', data);
export const notifyTrashChanged = (userIds, data) => emitToUsers(userIds, 'trash:changed', data);
export const notifyTeamsChanged = userIds => emitToUsers(userIds, 'teams:changed');

const SHUTDOWN_MESSAGES = {
  initiated: { status: 'initiated', message: 'Server is shutting down. Validating data state...' },
  sync: { status: 'sync' },
  saved: { status: 'saved', message: 'Data state validated. Server will shut down now.' },
  error: { status: 'error', message: 'Server encountered an error while validating data. It will still shut down.' },
};

async function validateData() {
  console.log('[SHUTDOWN] validating data state');
  const { projects, trash } = await countProjects();
  console.log(`[SHUTDOWN] data state valid projects=${projects} trash=${trash}`);
}

async function closeWebSocketConnections() {
  const snapshot = [...allClients];
  if (snapshot.length === 0) {
    console.log('[SHUTDOWN] no websocket connections to close');
    return;
  }

  console.log(`[SHUTDOWN] closing ${snapshot.length} websocket connection(s)`);
  const drained = new Promise(resolve => {
    _drainResolve = resolve;
  });
  for (const ws of snapshot)
    try {
      ws.close(1001, 'Server shutting down');
    } catch {}

  await Promise.race([drained, Bun.sleep(SHUTDOWN_WS_CLOSE_TIMEOUT)]);
  _drainResolve = null;

  const remaining = allClients.size;
  console.log(
    remaining > 0
      ? `[SHUTDOWN] websocket close complete forceClosed=${remaining}`
      : '[SHUTDOWN] websocket close complete'
  );
}

export async function gracefulShutdown(signal, server) {
  console.log(`[SHUTDOWN] signal=${signal}`);
  _shuttingDown = true;

  const forceExit = setTimeout(() => {
    console.error('[SHUTDOWN] force exit timeout');
    process.exit(1);
  }, SHUTDOWN_FORCE_EXIT_TIMEOUT);

  const notify = async (msg, delay = 0) => {
    emitToBrowserClients('server_shutdown', msg);
    if (delay) await Bun.sleep(delay);
  };

  try {
    if (allClients.size > 0) {
      await notify(SHUTDOWN_MESSAGES.initiated);

      try {
        const validation = validateData();
        validation.catch(err => console.error('[SHUTDOWN] validation failed after timeout:', err));
        await Promise.race([
          validation,
          Bun.sleep(SHUTDOWN_VALIDATE_TIMEOUT).then(() => {
            throw new Error('validateData timeout');
          }),
        ]);

        await notify(SHUTDOWN_MESSAGES.sync);
        await notify(SHUTDOWN_MESSAGES.saved, SHUTDOWN_CLIENT_MESSAGE_DELAY);
      } catch (err) {
        console.error('[SHUTDOWN] validation failed:', err);
        await notify(SHUTDOWN_MESSAGES.error, SHUTDOWN_CLIENT_MESSAGE_DELAY);
      }
    }

    try {
      await closeWebSocketConnections();
    } catch (err) {
      console.error('[SHUTDOWN] ws close failed:', err);
    }

    server.stop?.(true);
    await stopClusterEvents().catch(err => console.error('[SHUTDOWN] cluster stop failed:', err));
    await closeDb().catch(err => console.error('[SHUTDOWN] db close failed:', err));
  } finally {
    clearTimeout(forceExit);
    console.log('[SHUTDOWN] complete');
    process.exit(0);
  }
}
