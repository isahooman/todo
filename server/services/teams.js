import { db, transaction, isPgError, IN_IDS, UNIQUE_VIOLATION } from './db.js';

const httpError = (message, status) => Object.assign(new Error(message), { status });

export async function createTeam(name, scope, userId) {
  const teamId = Bun.randomUUIDv7();
  const now = new Date().toISOString();
  await transaction(async d => {
    await d.run(
      'INSERT INTO teams (id, name, scope, created_by, created_at) VALUES (?, ?, ?, ?, ?)',
      teamId,
      name,
      scope,
      userId,
      now
    );
    await d.run(
      "INSERT INTO team_members (team_id, user_id, role, joined_at) VALUES (?, ?, 'lead', ?)",
      teamId,
      userId,
      now
    );
  });
  return teamId;
}

const PERSONAL_TEAM = "SELECT id FROM teams WHERE scope = 'user' AND created_by = ?";

export async function ensureUserTeam(userId) {
  const existing = await db().get(PERSONAL_TEAM, userId);
  if (existing) return existing.id;

  return transaction(async d => {
    const teamId = Bun.randomUUIDv7();
    const now = new Date().toISOString();
    const created = await d.get(
      `INSERT INTO teams (id, name, scope, created_by, created_at) VALUES (?, 'Personal', 'user', ?, ?)
             ON CONFLICT (created_by) WHERE scope = 'user' DO NOTHING
             RETURNING id`,
      teamId,
      userId,
      now
    );
    if (!created) return (await d.get(PERSONAL_TEAM, userId)).id;

    await d.run(
      "INSERT INTO team_members (team_id, user_id, role, joined_at) VALUES (?, ?, 'lead', ?)",
      teamId,
      userId,
      now
    );
    return teamId;
  });
}

export async function getTeamOwner(teamId) {
  const row = await db().get(
    `SELECT CASE WHEN t.scope = 'user' THEN t.created_by ELSE COALESCE(
                    (SELECT m.user_id FROM team_members m
                     WHERE m.team_id = t.id AND m.role = 'lead'
                     ORDER BY m.user_id = t.created_by DESC, m.joined_at
                     LIMIT 1),
                    t.created_by) END AS owner
         FROM teams t WHERE t.id = ?`,
    teamId
  );
  return row?.owner ?? null;
}

export async function getTeam(teamId) {
  return (await db().get('SELECT * FROM teams WHERE id = ?', teamId)) ?? null;
}

export async function getTeamForUser(teamId, userId) {
  return (
    (await db().get(
      `SELECT t.*, m.role FROM teams t
             LEFT JOIN team_members m ON m.team_id = t.id AND m.user_id = ?
             WHERE t.id = ?`,
      userId,
      teamId
    )) ?? null
  );
}

export async function getTeamsByIds(teamIds) {
  const ids = teamIds.filter(Boolean);
  const rows = ids.length ? await db().all(`SELECT * FROM teams WHERE id ${IN_IDS}`, ids) : [];
  return new Map(rows.map(team => [team.id, team]));
}

export async function updateTeamName(teamId, name) {
  const team = await getTeam(teamId);
  if (!team) throw httpError('Team not found', 404);
  if (team.scope === 'user') throw httpError('Cannot rename personal team', 403);
  await db().run('UPDATE teams SET name = ? WHERE id = ?', name, teamId);
}

export async function deleteTeam(teamId) {
  const team = await getTeam(teamId);
  if (!team) throw httpError('Team not found', 404);
  if (team.scope === 'user') throw httpError('Cannot delete personal team', 403);

  const ownerTeamId = await ensureUserTeam(await getTeamOwner(teamId));

  await transaction(async d => {
    await d.get('SELECT id FROM teams WHERE id = ? FOR UPDATE', teamId);
    await d.run('UPDATE projects SET team_id = ? WHERE team_id = ?', ownerTeamId, teamId);
    await d.run('DELETE FROM teams WHERE id = ?', teamId);
  });
}

export function getUserTeams(userId) {
  return db().all(
    `
        SELECT t.id, t.name, t.scope, t.created_by, t.created_at, m.role,
                (SELECT CAST(COUNT(*) AS INTEGER) FROM team_members tm WHERE tm.team_id = t.id) AS member_count,
                (SELECT CAST(COUNT(*) AS INTEGER) FROM projects p WHERE p.team_id = t.id AND p.deleted_at IS NULL) AS project_count
        FROM teams t
        JOIN team_members m ON m.team_id = t.id
        WHERE m.user_id = ?
        ORDER BY t.created_at
    `,
    userId
  );
}

export async function getTeamMembers(teamId) {
  const rows = await db().all(
    `
        SELECT m.team_id, m.user_id, m.role, m.joined_at,
                u.name, u.given_name, u.preferred_username, u.email, u.picture
        FROM team_members m
        LEFT JOIN users u ON u.id = m.user_id
        WHERE m.team_id = ?
        ORDER BY m.joined_at
    `,
    teamId
  );
  return rows.map(r => ({
    userId: r.user_id,
    role: r.role,
    joinedAt: r.joined_at,
    name: r.name || r.given_name || r.preferred_username || r.email || r.user_id,
    email: r.email,
    picture: r.picture,
  }));
}

export async function getMemberRole(teamId, userId) {
  const row = await db().get('SELECT role FROM team_members WHERE team_id = ? AND user_id = ?', teamId, userId);
  return row?.role ?? null;
}

export async function isTeamMember(teamId, userId) {
  return (await getMemberRole(teamId, userId)) !== null;
}

const WRITABLE_TEAM_ROLES = new Set(['lead', 'member']);

export async function isTeamWriter(teamId, userId) {
  return WRITABLE_TEAM_ROLES.has(await getMemberRole(teamId, userId));
}

export function acceptInvite(token, userId) {
  return transaction(async d => {
    const invite = await d.get(
      "UPDATE team_invites SET status = 'accepted' WHERE id = ? AND status = 'pending' RETURNING team_id",
      token
    );
    if (!invite) return null;

    await d.run(
      `INSERT INTO team_members (team_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)
             ON CONFLICT (team_id, user_id) DO NOTHING`,
      invite.team_id,
      userId,
      new Date().toISOString()
    );
    const { role } = await d.get(
      'SELECT role FROM team_members WHERE team_id = ? AND user_id = ?',
      invite.team_id,
      userId
    );
    return { teamId: invite.team_id, role };
  });
}

export function removeMember(teamId, userId) {
  return transaction(async d => {
    const leads = await d.all(
      "SELECT user_id FROM team_members WHERE team_id = ? AND role = 'lead' FOR UPDATE",
      teamId
    );
    if (leads.length <= 1 && leads.some(l => l.user_id === userId))
      throw httpError('Cannot remove the last team lead', 409);

    await d.run('DELETE FROM team_members WHERE team_id = ? AND user_id = ?', teamId, userId);
  });
}

export async function getTeamAudienceUserIds(teamId) {
  const rows = await db().all('SELECT user_id FROM team_members WHERE team_id = ?', teamId);
  return rows.map(r => r.user_id);
}

export async function createInvite(teamId, email, invitedBy) {
  const d = db();

  const user = await d.get('SELECT id FROM users WHERE email = ? ORDER BY created_at, id LIMIT 1', email);
  if (user && (await isTeamMember(teamId, user.id))) throw httpError('User is already a team member', 409);

  const existing = await d.get(
    "SELECT id FROM team_invites WHERE team_id = ? AND email = ? AND status = 'pending'",
    teamId,
    email
  );
  if (existing) throw httpError('Invite already pending', 409);

  const id = Bun.randomUUIDv7();
  try {
    await d.run(
      'INSERT INTO team_invites (id, team_id, email, invited_by, created_at, status) VALUES (?, ?, ?, ?, ?, ?)',
      id,
      teamId,
      email,
      invitedBy,
      new Date().toISOString(),
      'pending'
    );
  } catch (err) {
    if (isPgError(err, UNIQUE_VIOLATION)) throw httpError('Invite already pending', 409);

    throw err;
  }

  return { id, teamId, email, invitedBy, status: 'pending', invitedUserId: user?.id ?? null };
}

export async function getInviteByToken(token) {
  return (await db().get('SELECT * FROM team_invites WHERE id = ?', token)) ?? null;
}

export async function getUserPendingInvites(email) {
  const rows = await db().all(
    `
        SELECT i.id, i.team_id, i.email, i.invited_by, i.created_at, i.status,
                t.name as team_name, t.scope as team_scope,
                COALESCE(u.name, u.given_name, u.preferred_username, u.email) as invited_by_name
        FROM team_invites i
        JOIN teams t ON t.id = i.team_id
        LEFT JOIN users u ON u.id = i.invited_by
        WHERE i.email = ? AND i.status = 'pending'
        ORDER BY i.created_at DESC
    `,
    email
  );
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    teamName: r.team_name,
    teamScope: r.team_scope,
    email: r.email,
    invitedBy: r.invited_by,
    invitedByName: r.invited_by_name,
    createdAt: r.created_at,
    status: r.status,
  }));
}

export async function listTeamInvites(teamId) {
  const rows = await db().all(
    "SELECT * FROM team_invites WHERE team_id = ? AND status = 'pending' ORDER BY created_at DESC",
    teamId
  );
  return rows.map(r => ({
    id: r.id,
    teamId: r.team_id,
    email: r.email,
    invitedBy: r.invited_by,
    createdAt: r.created_at,
    status: r.status,
  }));
}

export async function closeInvite(token, status) {
  const result = await db().run(
    "UPDATE team_invites SET status = ? WHERE id = ? AND status = 'pending'",
    status,
    token
  );
  return result.changes > 0;
}
