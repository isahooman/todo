import path from 'node:path';

export const PORT = Number(process.env.PORT) || 17000;
export const HOST = process.env.HOST || undefined;

export const AUTO_BUILD = process.env.NODE_ENV !== 'development';
export const DATABASE_URL = process.env.DATABASE_URL || '';
export const DB_POOL_MAX = Number(process.env.DB_POOL_MAX) || 10;
export const LEGACY_SQLITE_FILE = './server/data/todo.sqlite';
export const SQLITE_PATH = './server/data/todo.db';

export const DB_TYPE = /^postgres(ql)?:\/\//i.test(DATABASE_URL) ? 'postgres' : 'sqlite';
if (DATABASE_URL && DB_TYPE === 'sqlite') console.warn('[CONFIG] DATABASE_URL is not a postgres:// link; using SQLite');

const CLUSTER_EVENTS_ENV = process.env.CLUSTER_EVENTS === 'true';
export const CLUSTER_EVENTS = CLUSTER_EVENTS_ENV && DB_TYPE === 'postgres';
if (CLUSTER_EVENTS_ENV && !CLUSTER_EVENTS) console.warn('[CONFIG] CLUSTER_EVENTS needs Postgres; ignored');
export const OUT_DIR = path.resolve(process.env.OUT_DIR || '.');
export const CLIENT_DIR = process.env.CLIENT_DIR || (process.env.NODE_ENV === 'production' ? path.join(OUT_DIR, 'dist') : './client');

export const TRASH_CLEANUP_INTERVAL = 30 * 60 * 1000;

export const MAX_PAYLOAD_SIZE = 16 * 1024 * 1024;
export const MAX_REQUEST_BODY_SIZE = 10 * 1024 * 1024;
export const MAX_IMPORT_BODY_SIZE = 64 * 1024 * 1024;
export const WEBSOCKET_IDLE_TIMEOUT = 120;
export const WEBSOCKET_BACKPRESSURE_LIMIT = 1024 * 1024;

export const TRASH_RETENTION_DAYS = 7;
export const SESSION_CACHE_TTL_MS = 30 * 1000;
export const SESSION_CACHE_MAX = 10000;
export const RATE_LIMIT_WINDOW_MS = 60 * 1000;
export const RATE_LIMIT_READS = Number(process.env.RATE_LIMIT_READS) || 300;
export const RATE_LIMIT_WRITES = Number(process.env.RATE_LIMIT_WRITES) || 120;
export const VIEW_LINK_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const VIEW_LINK_MAX_USES = 1000;
export const SHUTDOWN_FORCE_EXIT_TIMEOUT = 5000;
export const SHUTDOWN_WS_CLOSE_TIMEOUT = 2000;
export const SHUTDOWN_CLIENT_MESSAGE_DELAY = 600;
export const SHUTDOWN_VALIDATE_TIMEOUT = 3000;

export const WS_LOG_ENABLED = false;
export const WS_DEBUG_ENABLED = false;

export const OIDC_ISSUER = process.env.OIDC_ISSUER || '';
export const OIDC_CLIENT_ID = process.env.OIDC_CLIENT_ID || '';
export const OIDC_CLIENT_SECRET = process.env.OIDC_CLIENT_SECRET || '';
export const OIDC_REDIRECT_URI = process.env.OIDC_REDIRECT_URI || '';
export const OIDC_POST_LOGOUT_REDIRECT_URI = process.env.OIDC_POST_LOGOUT_REDIRECT_URI || '';
export const OIDC_ACCOUNT_URL = process.env.OIDC_ACCOUNT_URL || '';

export const OAUTH_SCOPE = 'openid email profile';
