import {
  OIDC_ISSUER,
  OIDC_CLIENT_ID,
  OIDC_CLIENT_SECRET,
  OIDC_REDIRECT_URI,
  OIDC_POST_LOGOUT_REDIRECT_URI,
  OIDC_ACCOUNT_URL,
} from '../config.js';
import {
  createSession,
  deleteSession,
  DEFAULT_SESSION_MAX_AGE_SECONDS,
  getUserProfileById,
  upsertUserFromOidcClaims,
  parseOidcUserInfo,
  getSessionFromCookie,
  getRequestSession,
  isSecureRequest,
  OAUTH_MODE_COOKIE_NAME,
  OAUTH_PKCE_COOKIE_NAME,
  OAUTH_RETURN_TO_COOKIE_NAME,
  OAUTH_STATE_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  buildAuthorizeUrl,
  exchangeCodeForToken,
  fetchUserInfo,
  createPkceChallenge,
  generateOauthState,
  generatePkceVerifier,
  getOidcConfig,
} from '../services/auth.js';

const OAUTH_COOKIE_MAX_AGE_SECONDS = 10 * 60;

function isSafeReturnPath(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//')) return false;
  if (/[\\\u0000-\u001f\u007f]/.test(value)) return false;
  try {
    return new URL(value, 'http://local.invalid').origin === 'http://local.invalid';
  } catch {
    return false;
  }
}

function normalizeReturnPath(value, fallback = '/') {
  return isSafeReturnPath(value) ? value : fallback;
}

function buildCookieString(name, value, { maxAge, httpOnly, sameSite, secure, path = '/' }) {
  let str = `${name}=${value}`;
  if (path) str += `; Path=${path}`;
  if (typeof maxAge === 'number') str += `; Max-Age=${maxAge}`;
  if (httpOnly) str += '; HttpOnly';
  if (sameSite) str += `; SameSite=${sameSite}`;
  if (secure) str += '; Secure';
  return str;
}

const Cookie = {
  set(headers, req, name, value, maxAge) {
    const url = new URL(req.url);
    headers.append(
      'Set-Cookie',
      buildCookieString(name, value, {
        maxAge,
        httpOnly: true,
        sameSite: 'Lax',
        secure: isSecureRequest(req, url),
        path: '/',
      })
    );
  },
  clear(headers, req, ...names) {
    for (const name of names) this.set(headers, req, name, '', 0);
  },
};

function buildRedirectResponse(location, headers = new Headers()) {
  headers.set('Location', location);
  return new Response(null, { status: 302, headers });
}

function redirectWithQuery(base, params) {
  const sep = base.includes('?') ? '&' : '?';
  const query = Object.entries(params)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');
  return buildRedirectResponse(`${base}${sep}${query}`);
}

function redirectCallbackError(req, isSilentAuth, reason) {
  const headers = new Headers();
  Cookie.clear(
    headers,
    req,
    OAUTH_STATE_COOKIE_NAME,
    OAUTH_PKCE_COOKIE_NAME,
    OAUTH_MODE_COOKIE_NAME,
    OAUTH_RETURN_TO_COOKIE_NAME
  );
  const location = isSilentAuth ? '/?silentAuth=no-session' : `/?authError=${encodeURIComponent(reason)}`;
  return buildRedirectResponse(location, headers);
}

function parseCallbackContext(req) {
  const url = new URL(req.url);
  const code = url.searchParams.get('code');
  const oauthError = url.searchParams.get('error');
  const oauthErrorDescription = url.searchParams.get('error_description') || 'authorization_failed';
  const incomingState = url.searchParams.get('state') || '';
  return {
    code,
    oauthError,
    oauthErrorDescription,
    incomingState,
    expectedState: req.cookies.get(OAUTH_STATE_COOKIE_NAME) ?? '',
    pkceVerifier: req.cookies.get(OAUTH_PKCE_COOKIE_NAME) ?? '',
    isSilentAuth: (req.cookies.get(OAUTH_MODE_COOKIE_NAME) ?? 'interactive') === 'silent',
    safeReturnTo: normalizeReturnPath(req.cookies.get(OAUTH_RETURN_TO_COOKIE_NAME) ?? '/'),
  };
}

function validateCallbackContext(context) {
  if (context.oauthError) return context.oauthErrorDescription;
  if (!context.code) return 'missing_code';
  if (!context.incomingState || !context.expectedState || context.incomingState !== context.expectedState)
    return 'invalid_state';
  if (!context.pkceVerifier) return 'missing_pkce_verifier';
  return null;
}

async function fetchValidatedUserInfo(accessToken) {
  if (!accessToken) return { ok: false, reason: 'no_access_token' };
  try {
    const result = await fetchUserInfo({ accessToken });
    if (!result.ok) {
      console.warn('[AUTH] userinfo fetch failed:', result.status);
      return { ok: false, reason: 'userinfo_failed' };
    }
    return { ok: true, userinfo: result.userinfo || {} };
  } catch (error) {
    console.warn('[AUTH] userinfo fetch exception:', error?.message || error);
    return { ok: false, reason: 'userinfo_failed' };
  }
}

function setSessionCookie(headers, req, session) {
  Cookie.set(headers, req, SESSION_COOKIE_NAME, session.token, DEFAULT_SESSION_MAX_AGE_SECONDS);
}

async function createSessionFromAuthorizationCode({ code, pkceVerifier }) {
  const { ok, tokenData } = await exchangeCodeForToken({
    code,
    redirectUri: OIDC_REDIRECT_URI,
    clientId: OIDC_CLIENT_ID,
    clientSecret: OIDC_CLIENT_SECRET,
    codeVerifier: pkceVerifier,
  });

  if (!ok) {
    console.error('[AUTH] token exchange failed:', tokenData?.error || 'unknown_error');
    return { ok: false, reason: 'token_exchange_failed' };
  }

  const userInfoResult = await fetchValidatedUserInfo(tokenData?.access_token);
  if (!userInfoResult.ok) return { ok: false, reason: userInfoResult.reason };

  const { userinfo } = userInfoResult;
  if (!userinfo.sub) return { ok: false, reason: 'missing_subject_claim' };

  await upsertUserFromOidcClaims(parseOidcUserInfo(userinfo));
  const session = await createSession({ userId: userinfo.sub, ttlSeconds: DEFAULT_SESSION_MAX_AGE_SECONDS });
  return { ok: true, session };
}

export async function handleLogin(req) {
  if (!OIDC_ISSUER || !OIDC_CLIENT_ID || !OIDC_REDIRECT_URI)
    return Response.json(
      { error: 'Missing OIDC configuration. Set OIDC_ISSUER, OIDC_CLIENT_ID, and OIDC_REDIRECT_URI.' },
      { status: 500 }
    );

  const url = new URL(req.url);
  const isSilent = url.searchParams.get('silent') === '1';
  const rawReturnTo = url.searchParams.get('returnTo') || '/';
  let decodedReturnTo = rawReturnTo;
  if (rawReturnTo.includes('%'))
    try {
      decodedReturnTo = decodeURIComponent(rawReturnTo);
    } catch {
      decodedReturnTo = rawReturnTo;
    }

  const returnTo = normalizeReturnPath(decodedReturnTo);
  const state = generateOauthState();
  const pkceVerifier = generatePkceVerifier();
  const pkceChallenge = createPkceChallenge(pkceVerifier);

  let authorizeUrl;
  try {
    authorizeUrl = await buildAuthorizeUrl({
      clientId: OIDC_CLIENT_ID,
      redirectUri: OIDC_REDIRECT_URI,
      state,
      codeChallenge: pkceChallenge,
      isSilent,
    });
  } catch (err) {
    console.error('[AUTH] OIDC discovery failed during login:', err?.message || err);
    return Response.json({ error: 'OIDC provider discovery failed' }, { status: 502 });
  }

  const headers = new Headers();
  Cookie.set(headers, req, OAUTH_STATE_COOKIE_NAME, state, OAUTH_COOKIE_MAX_AGE_SECONDS);
  Cookie.set(headers, req, OAUTH_PKCE_COOKIE_NAME, pkceVerifier, OAUTH_COOKIE_MAX_AGE_SECONDS);
  Cookie.set(headers, req, OAUTH_MODE_COOKIE_NAME, isSilent ? 'silent' : 'interactive', OAUTH_COOKIE_MAX_AGE_SECONDS);
  Cookie.set(headers, req, OAUTH_RETURN_TO_COOKIE_NAME, returnTo, OAUTH_COOKIE_MAX_AGE_SECONDS);

  return buildRedirectResponse(authorizeUrl, headers);
}

export async function handleCallback(req) {
  if (!OIDC_ISSUER || !OIDC_CLIENT_ID || !OIDC_CLIENT_SECRET || !OIDC_REDIRECT_URI)
    return redirectWithQuery('/', { authError: 'missing_server_config' });

  const context = parseCallbackContext(req);
  const validationError = validateCallbackContext(context);
  if (validationError) return redirectCallbackError(req, context.isSilentAuth, validationError);

  try {
    const result = await createSessionFromAuthorizationCode({
      code: context.code,
      pkceVerifier: context.pkceVerifier,
    });

    if (!result.ok) return redirectWithQuery('/', { authError: result.reason });

    const responseHeaders = new Headers();
    setSessionCookie(responseHeaders, req, result.session);
    Cookie.clear(
      responseHeaders,
      req,
      OAUTH_STATE_COOKIE_NAME,
      OAUTH_PKCE_COOKIE_NAME,
      OAUTH_MODE_COOKIE_NAME,
      OAUTH_RETURN_TO_COOKIE_NAME
    );

    return buildRedirectResponse(context.safeReturnTo, responseHeaders);
  } catch (error) {
    console.error('[AUTH] oauth callback failed:', error);
    return redirectWithQuery('/', { authError: 'callback_failed' });
  }
}

export async function handleAuthMe(req) {
  const session = await getRequestSession(req);
  if (!session) return Response.json({ authenticated: false, user: null });

  const profile = await getUserProfileById(session.userId);
  if (!profile) return Response.json({ authenticated: false, user: null });

  return Response.json({
    authenticated: true,
    user: {
      id: profile.id,
      email: profile.email,
      name: profile.name,
      given_name: profile.givenName || null,
      preferred_username: profile.preferredUsername || null,
      picture: profile.picture || null,
      metadata: profile.metadata || null,
      oidcAccountUrl: OIDC_ACCOUNT_URL,
    },
  });
}

export async function handleLogout(req) {
  const token = getSessionFromCookie(req);
  if (token)
    try {
      await deleteSession(token);
    } catch (error) {
      console.error('[AUTH] failed to revoke session:', error);
    }

  const headers = new Headers();
  Cookie.set(headers, req, SESSION_COOKIE_NAME, '', 0);
  return Response.json({ success: true }, { headers });
}

export async function handleProviderLogout() {
  if (!OIDC_ISSUER || !OIDC_CLIENT_ID || !OIDC_POST_LOGOUT_REDIRECT_URI)
    return Response.json(
      {
        error: 'Missing logout configuration. Set OIDC_ISSUER, OIDC_CLIENT_ID, and OIDC_POST_LOGOUT_REDIRECT_URI.',
      },
      { status: 500 }
    );

  try {
    const config = await getOidcConfig();
    const endSessionEndpoint = config.end_session_endpoint;
    if (!endSessionEndpoint)
      return Response.json({ error: 'OIDC provider does not support end_session_endpoint' }, { status: 502 });

    const logoutUrl = new URL(endSessionEndpoint);
    logoutUrl.searchParams.set('client_id', OIDC_CLIENT_ID);
    logoutUrl.searchParams.set('post_logout_redirect_uri', OIDC_POST_LOGOUT_REDIRECT_URI);
    logoutUrl.searchParams.set('state', generateOauthState());

    return buildRedirectResponse(logoutUrl.toString());
  } catch (err) {
    console.error('[AUTH] OIDC discovery failed during logout:', err?.message || err);
    return Response.json({ error: 'OIDC provider discovery failed' }, { status: 502 });
  }
}
