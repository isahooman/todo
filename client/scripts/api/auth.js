import { get, post } from './http.js';
import { isGuest, markSigningIn, setMode } from '../mode.js';
import * as local from '../local/auth.js';

export function getProviderLogoutUrl() {
  return '/api/auth/provider-logout';
}

export function getMe() {
  if (isGuest()) return local.getMe();
  return get('/api/auth/me');
}

export function logout() {
  if (isGuest()) return local.logout();
  return post('/api/auth/logout');
}

export function startSignIn() {
  setMode('account');
  markSigningIn();
  const params = new URLSearchParams({ returnTo: window.location.pathname + window.location.search });
  window.location.href = `/api/auth/login?${params}`;
}

export function getClientVersion() {
  return get('/api/client-version');
}
