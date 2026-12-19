import { RATE_LIMIT_WINDOW_MS, RATE_LIMIT_READS, RATE_LIMIT_WRITES } from '../config.js';

const windows = new Map();

const sweep = setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of windows) if (entry.resetAt <= now) windows.delete(key);
}, RATE_LIMIT_WINDOW_MS);
sweep.unref();

/**
 * Counts a request against the account's read or write allowance.
 * @param {string} userId Authenticated account id.
 * @param {string} method HTTP method of the request.
 * @returns {number} Seconds until the allowance resets when over the limit, otherwise 0.
 * @author isahooman
 */
export function checkRateLimit(userId, method) {
  const isRead = method === 'GET' || method === 'HEAD';
  const key = `${isRead ? 'r' : 'w'}:${userId}`;
  const limit = isRead ? RATE_LIMIT_READS : RATE_LIMIT_WRITES;
  const now = Date.now();

  let entry = windows.get(key);
  if (!entry || entry.resetAt <= now) {
    entry = { count: 0, resetAt: now + RATE_LIMIT_WINDOW_MS };
    windows.set(key, entry);
  }

  entry.count++;
  return entry.count > limit ? Math.ceil((entry.resetAt - now) / 1000) : 0;
}
