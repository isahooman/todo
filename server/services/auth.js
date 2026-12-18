import { db } from './db.js';
import { OIDC_ISSUER, OAUTH_SCOPE, SESSION_CACHE_TTL_MS, SESSION_CACHE_MAX } from '../config.js';
import { broadcast, onClusterEvent } from '../core/cluster.js';

export const SESSION_COOKIE_NAME = 'todo_session';
export const OAUTH_STATE_COOKIE_NAME = 'todo_oauth_state';
export const OAUTH_PKCE_COOKIE_NAME = 'todo_oauth_pkce';
export const OAUTH_MODE_COOKIE_NAME = 'todo_oauth_mode';
export const OAUTH_RETURN_TO_COOKIE_NAME = 'todo_oauth_return_to';

export function isSecureRequest(req, url) {
  const forwardedProto = req.headers.get('x-forwarded-proto');
  return forwardedProto === 'https' || url.protocol === 'https:';
}

export function getSessionFromCookie(req) {
  if (req.cookies) return req.cookies.get(SESSION_COOKIE_NAME) ?? null;
  const cookieHeader = req.headers.get('cookie') ?? '';
  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    if (part.slice(0, eqIdx).trim() === SESSION_COOKIE_NAME) return part.slice(eqIdx + 1).trim() || null;
  }
  return null;
}

export async function getRequestSession(req) {
  return getSessionByToken(getSessionFromCookie(req));
}

export const DEFAULT_SESSION_MAX_AGE_SECONDS = 24 * 60 * 60;

const SESSION_COLS = 'token, user_id AS "userId", expires_at AS "expiresAt"';

const sessionCache = new Map();

function cacheSession(row) {
  if (sessionCache.size >= SESSION_CACHE_MAX) sessionCache.delete(sessionCache.keys().next().value);
  sessionCache.set(row.token, { row, cachedUntil: Date.now() + SESSION_CACHE_TTL_MS });
}

const evictSession = token => sessionCache.delete(token);
onClusterEvent('session.revoke', evictSession);

export async function getSessionByToken(token) {
  if (!token) return null;
  const now = Date.now();

  const cached = sessionCache.get(token);
  if (cached) {
    if (cached.cachedUntil > now && !(cached.row.expiresAt && now > cached.row.expiresAt)) return cached.row;
    evictSession(token);
  }

  const d = db();
  const row = await d.get(`SELECT ${SESSION_COLS} FROM sessions WHERE token = ?`, token);
  if (!row) return null;
  row.expiresAt = row.expiresAt === null ? null : Date.parse(row.expiresAt);
  if (row.expiresAt && now > row.expiresAt) {
    await d.run('DELETE FROM sessions WHERE token = ?', token);
    return null;
  }
  cacheSession(row);
  return row;
}

export async function createSession({ userId, ttlSeconds = DEFAULT_SESSION_MAX_AGE_SECONDS }) {
  if (!userId) throw new Error('userId is required to create session');
  const token = crypto.randomUUID();
  const ttl = Math.max(1, Number(ttlSeconds) || DEFAULT_SESSION_MAX_AGE_SECONDS);
  const expiresAt = Date.now() + ttl * 1000;
  await db().run(
    'INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)',
    token,
    userId,
    new Date(expiresAt).toISOString()
  );
  return { token, userId, expiresAt };
}

export async function deleteSession(token) {
  if (!token) return false;
  evictSession(token);
  const result = await db().run('DELETE FROM sessions WHERE token = ?', token);
  broadcast('session.revoke', token);
  return result.changes > 0;
}

export async function cleanupExpiredSessions() {
  const result = await db().run(
    'DELETE FROM sessions WHERE expires_at IS NOT NULL AND expires_at < ?',
    new Date().toISOString()
  );
  return result.changes;
}

const EMPTY_PROFILE = {
  id: null,
  email: null,
  name: null,
  givenName: null,
  preferredUsername: null,
  picture: null,
  metadata: null,
};

function parseMetadata(metadata) {
  if (!metadata) return null;
  if (typeof metadata === 'string')
    try {
      return JSON.parse(metadata);
    } catch {
      return null;
    }

  return metadata;
}

export async function getUserProfileById(userId) {
  if (!userId) return { ...EMPTY_PROFILE };
  const row = await db().get(
    'SELECT id, email, name, given_name AS "givenName", preferred_username AS "preferredUsername", picture, metadata FROM users WHERE id = ?',
    userId
  );
  if (!row) return { ...EMPTY_PROFILE, id: userId };
  return { ...row, metadata: parseMetadata(row.metadata) };
}

export function normalizeEmail(email) {
  return typeof email === 'string' && email.trim() ? email.trim().toLowerCase() : null;
}

export async function upsertUserFromOidcClaims({
  id,
  email = null,
  name = null,
  givenName = null,
  preferredUsername = null,
  picture = null,
  metadata = null,
}) {
  if (!id) throw new Error('id is required to upsert user');
  email = normalizeEmail(email);
  const serializedMetadata =
    metadata === null ? null : typeof metadata === 'string' ? metadata : JSON.stringify(metadata);
  await db().run(
    `
        INSERT INTO users (id, email, name, given_name, preferred_username, picture, metadata, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
            email = excluded.email,
            name = excluded.name,
            given_name = excluded.given_name,
            preferred_username = excluded.preferred_username,
            picture = excluded.picture,
            metadata = excluded.metadata
    `,
    id,
    email,
    name,
    givenName,
    preferredUsername,
    picture,
    serializedMetadata,
    new Date().toISOString()
  );
  return { id, email, name, givenName, preferredUsername, picture, metadata: parseMetadata(serializedMetadata) };
}

export function parseOidcUserInfo(userinfo) {
  return {
    id: userinfo.sub,
    email: userinfo.email || null,
    name: userinfo.name || userinfo.preferred_username || null,
    givenName: userinfo.given_name || null,
    preferredUsername: userinfo.preferred_username || null,
    picture: userinfo.picture || null,
    metadata: null,
  };
}

let cachedOidcConfig = null;

export async function getOidcConfig() {
  if (cachedOidcConfig) return cachedOidcConfig;
  const res = await fetch(`${OIDC_ISSUER}/.well-known/openid-configuration`, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`OIDC discovery failed: ${res.status}`);
  cachedOidcConfig = await res.json();
  return cachedOidcConfig;
}

export function generateOauthState() {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return Buffer.from(bytes).toString('hex');
}

export function generatePkceVerifier() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Buffer.from(bytes).toString('base64url');
}

export function createPkceChallenge(verifier) {
  return new Bun.CryptoHasher('sha256').update(verifier).digest('base64url');
}

export async function buildAuthorizeUrl({ clientId, redirectUri, state, codeChallenge, isSilent }) {
  const { authorization_endpoint } = await getOidcConfig();
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: OAUTH_SCOPE,
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
  });
  if (isSilent) params.set('prompt', 'none');
  return `${authorization_endpoint}?${params}`;
}

export async function exchangeCodeForToken({ code, redirectUri, clientId, clientSecret, codeVerifier }) {
  const { token_endpoint } = await getOidcConfig();
  const tokenResp = await fetch(token_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
      client_id: clientId,
      client_secret: clientSecret,
      code_verifier: codeVerifier,
    }),
  });
  const tokenData = await tokenResp.json();
  return { ok: tokenResp.ok, tokenData };
}

export async function fetchUserInfo({ accessToken }) {
  const { userinfo_endpoint } = await getOidcConfig();
  const uiResp = await fetch(userinfo_endpoint, {
    method: 'GET',
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!uiResp.ok) return { ok: false, status: uiResp.status, userinfo: null };
  return { ok: true, status: uiResp.status, userinfo: await uiResp.json() };
}
