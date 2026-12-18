import { uuidv7 } from '../uuid.js';

export const clientId = uuidv7();

async function responseError(res) {
  const err = await res.json().catch(() => null);
  const error = new Error(err?.error || res.statusText);
  error.status = res.status;
  error.body = err;
  return error;
}

async function send(method, path, body) {
  const headers = { 'Content-Type': 'application/json', 'X-Client-Id': clientId };

  const init = { method, headers, credentials: 'include' };
  if (body !== undefined) init.body = JSON.stringify(body);

  const res = await fetch(path, init);
  if (!res.ok) throw await responseError(res);
  return res;
}

async function request(method, path, body) {
  const res = await send(method, path, body);
  if (res.status === 204) return null;
  return res.json();
}

export async function download(path) {
  const res = await send('GET', path);
  const disposition = res.headers.get('Content-Disposition') ?? '';
  const filename = /filename="([^"]+)"/.exec(disposition)?.[1] ?? 'download';
  return { blob: await res.blob(), filename };
}

export const isGone = err => err.status === 403 || err.status === 404;
export const get = path => request('GET', path);
export const post = (path, body = {}) => request('POST', path, body);
export const put = (path, body) => request('PUT', path, body);
export const patch = (path, body) => request('PATCH', path, body);
export const del = path => request('DELETE', path);
