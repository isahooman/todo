import { CLIENT_DIR, MAX_REQUEST_BODY_SIZE, OIDC_ISSUER } from '../config.js';
import { isPgError, FOREIGN_KEY_VIOLATION } from '../services/db.js';
import path from 'node:path';
import { brotliCompressSync, constants as zlibConstants } from 'node:zlib';

const CLIENT_ROOT = path.resolve(CLIENT_DIR);
const UNHASHED_STATIC_RE = /\.(js|css|svg|png|jpg|jpeg|gif|webp|ico|woff2?|ttf|map)$/i;
const INDEX_FILE_PATH = path.resolve(CLIENT_ROOT, 'index.html');
const SHARED_ROOT = path.resolve('shared');
const SERVES_CLIENT_SOURCE = CLIENT_ROOT === path.resolve('client');

const NO_CACHE = Object.entries({
  'Cache-Control': 'no-store, no-cache, must-revalidate, private',
  Pragma: 'no-cache',
  Expires: '0',
});

function setNoCache(headers) {
  for (const [k, v] of NO_CACHE) headers.set(k, v);
}

function setPublicCache(headers, value) {
  headers.set('Cache-Control', value);
  headers.delete('Pragma');
  headers.delete('Expires');
}

export function applyCachePolicy(pathname, headers, status = 200) {
  if (status < 200 || status >= 300) {
    headers.set('Cache-Control', 'no-store');
    return;
  }

  const isApi = pathname.startsWith('/api');
  const isHtml = pathname === '/' || pathname.endsWith('.html');
  const isWorker = pathname === '/sw.js';
  const isSourceScript = /^\/(?:scripts|shared)\//.test(pathname) && pathname.endsWith('.js');
  if (isApi || isHtml || isSourceScript || isWorker) {
    setNoCache(headers);
    return;
  }

  if (pathname.startsWith('/assets/')) {
    setPublicCache(headers, 'public, max-age=31536000, immutable');
    return;
  }

  const isUnhashedStatic = UNHASHED_STATIC_RE.test(pathname) || pathname === '/manifest.json';
  if (isUnhashedStatic) {
    setPublicCache(headers, 'public, max-age=3600, must-revalidate');
    return;
  }

  setPublicCache(headers, 'public, max-age=300');
}

function resolveInside(root, relativePath) {
  const resolvedPath = path.resolve(root, relativePath);
  const isInsideRoot = resolvedPath === root || resolvedPath.startsWith(`${root}${path.sep}`);
  return isInsideRoot ? resolvedPath : null;
}

function resolveStaticPath(pathname) {
  const normalizedPath = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');

  if (SERVES_CLIENT_SOURCE && normalizedPath.startsWith('shared/'))
    return resolveInside(SHARED_ROOT, normalizedPath.slice('shared/'.length));

  return resolveInside(CLIENT_ROOT, normalizedPath);
}

function isRouteLikePath(pathname) {
  if (pathname === '/' || pathname === '/ws') return false;
  const decoded = decodeURIComponent(pathname);
  return !path.extname(decoded);
}

function shouldServeSpaFallback(pathname, options = {}) {
  const method = String(options.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') return false;

  if (!isRouteLikePath(pathname)) return false;

  const acceptHeader = String(options.accept || '').toLowerCase();
  return acceptHeader.includes('text/html') || acceptHeader.includes('*/*');
}

const ENCODING_VARIANTS = [{ encoding: 'br', ext: '.br' }];

function parseAcceptEncoding(header) {
  if (!header) return null;
  const accepted = new Set();
  for (const part of header.split(',')) {
    const token = part.split(';')[0].trim().toLowerCase();
    if (token) accepted.add(token);
  }
  return accepted.size > 0 ? accepted : null;
}

const CACHE_STATIC_RESOLUTION = process.env.NODE_ENV === 'production';
const STATIC_CACHE_LIMIT = 512;
const staticCache = new Map();

async function readStaticEntry(absPath) {
  const file = Bun.file(absPath);
  if (!(await file.exists())) return null;

  const variants = [];
  for (const { encoding, ext } of ENCODING_VARIANTS) {
    const compressed = Bun.file(`${absPath}${ext}`);
    if (await compressed.exists()) variants.push({ encoding, file: compressed });
  }
  return { file, type: file.type, variants };
}

function getStaticEntry(absPath) {
  if (!CACHE_STATIC_RESOLUTION) return readStaticEntry(absPath);

  const cached = staticCache.get(absPath);
  if (cached) return cached;

  const pending = readStaticEntry(absPath).then(entry => {
    if (entry === null) staticCache.delete(absPath);
    return entry;
  });
  if (staticCache.size >= STATIC_CACHE_LIMIT) staticCache.delete(staticCache.keys().next().value);

  staticCache.set(absPath, pending);
  return pending;
}

function pickEncoding(entry, acceptEncoding) {
  const accepted = parseAcceptEncoding(acceptEncoding);
  if (accepted)
    for (const variant of entry.variants)
      if (accepted.has(variant.encoding)) return { body: variant.file, type: entry.type, encoding: variant.encoding };

  return { body: entry.file, type: entry.type, encoding: null };
}

function hasHiddenSegment(pathname) {
  return decodeURIComponent(pathname)
    .split(/[\\/]/)
    .some(segment => segment.startsWith('.'));
}

export async function serveStaticFile(pathname, options = {}) {
  if (hasHiddenSegment(pathname)) return null;

  const safePath = resolveStaticPath(pathname);
  if (!safePath) return null;

  const entry = await getStaticEntry(safePath);
  if (entry) return pickEncoding(entry, options.acceptEncoding);

  if (shouldServeSpaFallback(pathname, options)) {
    const indexEntry = await getStaticEntry(INDEX_FILE_PATH);
    if (indexEntry) return pickEncoding(indexEntry, options.acceptEncoding);
  }

  return null;
}

const bodyTooLarge = maxBytes => ({
  error: jsonError(`Request body must be ${Math.floor(maxBytes / (1024 * 1024))} MB or smaller`, 413),
  data: null,
});

export async function readJsonBody(req, { allowEmpty = false, maxBytes = MAX_REQUEST_BODY_SIZE } = {}) {
  if (Number(req.headers.get('content-length')) > maxBytes) return bodyTooLarge(maxBytes);

  let bytes;
  try {
    bytes = await req.arrayBuffer();
  } catch {
    return { error: jsonError('Could not read the request body'), data: null };
  }
  if (bytes.byteLength > maxBytes) return bodyTooLarge(maxBytes);

  if (bytes.byteLength === 0)
    return allowEmpty ? { error: null, data: {} } : { error: jsonError('Request body is required'), data: null };

  const contentType = req.headers.get('content-type') || '';
  if (!contentType.toLowerCase().includes('application/json'))
    return { error: jsonError('Expected application/json request body', 415), data: null };

  let data;
  try {
    data = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return { error: jsonError('Invalid JSON payload'), data: null };
  }
  if (data === null || typeof data !== 'object' || Array.isArray(data))
    return { error: jsonError('Request body must be a JSON object'), data: null };

  return { error: null, data };
}

export function jsonError(message, status = 400) {
  return Response.json({ error: message }, { status });
}

export function teamGoneResponse(err) {
  if (isPgError(err, FOREIGN_KEY_VIOLATION)) return jsonError('Team no longer exists', 409);
  throw err;
}

export function notFoundResponse(message = 'Not Found') {
  return new Response(message, { status: 404 });
}

export function methodNotAllowedResponse(allow) {
  return new Response('Method Not Allowed', { status: 405, headers: { Allow: allow } });
}

export function pathnameOf(req) {
  const pathStart = req.url.indexOf('/', 8);
  const queryIdx = req.url.indexOf('?', pathStart);
  return queryIdx === -1 ? req.url.slice(pathStart) : req.url.slice(pathStart, queryIdx);
}

const COMPRESS_MIN_BYTES = 1024;
const COMPRESSIBLE_TYPE_RE = /^(application\/json|text\/)/i;
const BROTLI_OPTIONS = { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 } };

async function compressResponse(req, response) {
  if (req.method === 'HEAD' || !response.body || response.headers.has('Content-Encoding')) return response;
  if (!COMPRESSIBLE_TYPE_RE.test(response.headers.get('Content-Type') ?? '')) return response;

  const accepted = parseAcceptEncoding(req.headers.get('accept-encoding'));
  const encoding = accepted?.has('br') ? 'br' : accepted?.has('gzip') ? 'gzip' : null;
  if (!encoding) return response;

  const body = await response.bytes();
  const headers = new Headers(response.headers);
  headers.append('Vary', 'Accept-Encoding');
  if (body.length < COMPRESS_MIN_BYTES) return new Response(body, { status: response.status, headers });

  headers.set('Content-Encoding', encoding);
  headers.delete('Content-Length');
  const compressed = encoding === 'br' ? brotliCompressSync(body, BROTLI_OPTIONS) : Bun.gzipSync(body);
  return new Response(compressed, { status: response.status, headers });
}

// OIDC avatars are served from the identity provider, so only its origin is allowed for remote images.
const OIDC_ORIGIN = URL.canParse(OIDC_ISSUER) ? new URL(OIDC_ISSUER).origin : '';

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  `img-src 'self' data: ${OIDC_ORIGIN}`.trim(),
  "font-src 'self'",
  "connect-src 'self'",
  "worker-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

const SECURITY_HEADERS = Object.entries({
  'Content-Security-Policy': CSP,
  'X-Content-Type-Options': 'nosniff',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
});

export function applySecurityHeaders(headers) {
  for (const [k, v] of SECURITY_HEADERS) headers.set(k, v);
}

export function isSameOrigin(req) {
  const fetchSite = req.headers.get('sec-fetch-site');
  if (fetchSite) return fetchSite === 'same-origin';

  const origin = req.headers.get('origin');
  if (!origin) return true;
  const host = req.headers.get('host');
  return !!host && URL.canParse(origin) && new URL(origin).host === host;
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function withRoute(handler) {
  return async (req, ...rest) => {
    try {
      if (!SAFE_METHODS.has(req.method) && !isSameOrigin(req)) {
        const response = jsonError('Cross-origin request blocked', 403);
        applySecurityHeaders(response.headers);
        return response;
      }
      const response = await compressResponse(req, await handler(req, ...rest));
      applyCachePolicy(pathnameOf(req), response.headers, response.status);
      applySecurityHeaders(response.headers);
      return response;
    } catch (error) {
      console.error('[HTTP] route error:', error);
      return Response.json({ error: 'Internal server error' }, { status: 500 });
    }
  };
}
