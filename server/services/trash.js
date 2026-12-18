import { TRASH_RETENTION_DAYS, TRASH_CLEANUP_INTERVAL } from '../config.js';
import { trashProject, untrashProject, deleteExpiredTrash } from './storage.js';
import { notifyTrashChanged } from '../core/websocket.js';
import { getTeamAudienceUserIds } from './teams.js';
import { cleanupExpiredSessions } from './auth.js';
import { cleanupExpiredViews } from './views.js';
import { withAdvisoryLock } from './db.js';

export async function moveProjectToTrash(projectId, deletedBy) {
  const project = await trashProject(projectId, deletedBy);
  return project ? { project } : null;
}

export async function restoreProjectFromTrash(projectId) {
  const project = await untrashProject(projectId);
  return project ? { project } : null;
}

export function trashCutoff() {
  return new Date(Date.now() - TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();
}

export async function cleanupExpiredTrash() {
  try {
    const expired = await deleteExpiredTrash(trashCutoff());
    if (expired.length === 0) return;

    console.log(`[TRASH] cleanup removed=${expired.length}`);
    const byTeam = Map.groupBy(
      expired.filter(item => item.teamId),
      item => item.teamId
    );
    for (const [teamId, items] of byTeam) {
      const audience = await getTeamAudienceUserIds(teamId);
      for (const item of items) notifyTrashChanged(audience, { op: 'trash.remove', projectId: item.id });
    }
  } catch (error) {
    console.error('[TRASH] cleanup failed:', error);
  }
}

async function sweepExpiredSessions() {
  try {
    const removed = await cleanupExpiredSessions();
    if (removed > 0) console.log(`[SESSIONS] cleanup removed=${removed}`);
  } catch (error) {
    console.error('[SESSIONS] cleanup failed:', error);
  }
}

async function sweepExpiredViews() {
  try {
    const removed = await cleanupExpiredViews();
    if (removed > 0) console.log(`[VIEWS] cleanup removed=${removed}`);
  } catch (error) {
    console.error('[VIEWS] cleanup failed:', error);
  }
}

const CLEANUP_LOCK_KEY = 727002;

async function runCleanup() {
  try {
    await withAdvisoryLock(CLEANUP_LOCK_KEY, async () => {
      await cleanupExpiredTrash();
      await sweepExpiredSessions();
      await sweepExpiredViews();
    });
  } catch (error) {
    console.error('[CLEANUP] failed:', error);
  }
}

export async function scheduleCleanupJobs() {
  const now = new Date();
  const minutesUntilNext = now.getMinutes() < 30 ? 30 - now.getMinutes() : 60 - now.getMinutes();
  const msUntilNext = minutesUntilNext * 60000 - now.getSeconds() * 1000 - now.getMilliseconds();

  console.log(`[CLEANUP] scheduled ${new Date(Date.now() + msUntilNext).toTimeString().slice(0, 5)}`);

  await Bun.sleep(msUntilNext);

  while (true) {
    await runCleanup();
    await Bun.sleep(TRASH_CLEANUP_INTERVAL);
  }
}
