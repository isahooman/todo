import { db, transaction } from './db.js';
import { VIEW_LINK_TTL_MS, VIEW_LINK_MAX_USES } from '../config.js';

function maskToken(token) {
  if (!token || token.length < 8) return '[redacted]';
  return `${token.slice(0, 4)}...${token.slice(-4)}`;
}

export function createViewToken(projectId, createdBy) {
  const id = String(projectId || '');

  return transaction(async d => {
    const now = Date.now();

    await d.get('SELECT id FROM projects WHERE id = ? FOR NO KEY UPDATE', id);

    const existing = await d.get(
      'SELECT token, expires_at AS "expiresAt", max_uses AS "maxUses", use_count AS "useCount" FROM project_views WHERE project_id = ?',
      id
    );

    const expired = existing?.expiresAt && now > Date.parse(existing.expiresAt);
    if (existing && !expired && existing.useCount < existing.maxUses) {
      console.log(`[VIEWS] reuse token=${maskToken(existing.token)} projectId=${id}`);
      return existing.token;
    }

    if (existing) await d.run('DELETE FROM project_views WHERE token = ?', existing.token);

    const token = crypto.randomUUID();
    const createdAt = new Date(now).toISOString();
    const expiresAt = new Date(now + VIEW_LINK_TTL_MS).toISOString();
    await d.run(
      `INSERT INTO project_views (token, project_id, created_by, created_at, expires_at, max_uses, use_count)
             VALUES (?, ?, ?, ?, ?, ?, 0)`,
      token,
      id,
      createdBy,
      createdAt,
      expiresAt,
      VIEW_LINK_MAX_USES
    );

    console.log(`[VIEWS] created token=${maskToken(token)} projectId=${id} by=${createdBy}`);
    return token;
  });
}

export async function getProjectIdByViewToken(token) {
  const d = db();

  const used = await d.get(
    `UPDATE project_views SET use_count = use_count + 1
         WHERE token = ?
           AND (expires_at IS NULL OR expires_at >= ?)
           AND (max_uses IS NULL OR use_count < max_uses)
         RETURNING project_id AS "projectId"`,
    token,
    new Date().toISOString()
  );
  if (used) return used.projectId;

  await d.run(
    'DELETE FROM project_views WHERE token = ? AND ((expires_at IS NOT NULL AND expires_at < ?) OR use_count >= max_uses)',
    token,
    new Date().toISOString()
  );
  return null;
}

export async function cleanupExpiredViews() {
  const result = await db().run(
    'DELETE FROM project_views WHERE (expires_at IS NOT NULL AND expires_at < ?) OR use_count >= max_uses',
    new Date().toISOString()
  );
  return result.changes;
}
