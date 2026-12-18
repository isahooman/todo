import { withAuth } from '../core/permissions.js';
import { jsonError, readJsonBody } from '../core/http-utils.js';
import { sanitizeInput, isValidEmail } from '../../shared/validation.js';
import { notifyTeamsChanged } from '../core/websocket.js';
import { getUserProfileById, normalizeEmail } from '../services/auth.js';
import {
  createTeam,
  deleteTeam,
  getTeam,
  getTeamForUser,
  getTeamOwner,
  getUserTeams,
  getTeamMembers,
  isTeamMember,
  acceptInvite as acceptTeamInvite,
  removeMember,
  updateTeamName,
  getTeamAudienceUserIds,
  createInvite,
  getInviteByToken,
  getUserPendingInvites,
  listTeamInvites,
  closeInvite,
} from '../services/teams.js';

const INVITE_GONE = 'Invite not found or already used';
const PERSONAL_TEAM_ERROR = 'Personal teams cannot have other members';

async function requireTeam(teamId, userId, { lead = false } = {}) {
  const team = await getTeamForUser(teamId, userId);
  if (!team) return { error: jsonError('Team not found', 404) };

  if (lead && team.role !== 'lead') return { error: jsonError('Access denied — team lead required', 403) };
  if (!lead && !team.role) return { error: jsonError('Access denied', 403) };

  return { error: null, team };
}

async function readTeamName(req) {
  const { error, data } = await readJsonBody(req);
  if (error) return { error };

  const name = sanitizeInput(data.name ?? '').trim();
  if (!name) return { error: jsonError('Team name is required') };
  if (name.length > 100) return { error: jsonError('Team name too long', 422) };

  return { error: null, name };
}

async function requireOwnPendingInvite(token, userId) {
  const invite = await getInviteByToken(token);
  if (!invite || invite.status !== 'pending') return { error: jsonError(INVITE_GONE, 404) };

  const profile = await getUserProfileById(userId);
  if (!profile?.email || invite.email !== profile.email)
    return { error: jsonError('Access denied — invite belongs to a different account', 403) };

  if ((await getTeam(invite.team_id))?.scope === 'user') return { error: jsonError(PERSONAL_TEAM_ERROR, 403) };

  return { error: null, invite };
}

async function notifyTeam(teamId) {
  notifyTeamsChanged(await getTeamAudienceUserIds(teamId));
}

export const getTeams = withAuth(async (req, auth) => {
  const teams = (await getUserTeams(auth.user)).filter(t => t.scope !== 'user');
  return Response.json(
    teams.map(t => ({
      id: t.id,
      name: t.name,
      scope: t.scope,
      role: t.role,
      memberCount: t.member_count,
      projectCount: t.project_count,
      createdAt: t.created_at,
    }))
  );
});

export const createTeamRoute = withAuth(async (req, auth) => {
  const { error: nameError, name } = await readTeamName(req);
  if (nameError) return nameError;

  const teamId = await createTeam(name, 'full', auth.user);
  const team = await getTeam(teamId);

  return Response.json(
    {
      id: team.id,
      name: team.name,
      scope: team.scope,
      role: 'lead',
      ownerId: auth.user,
      createdAt: team.created_at,
    },
    { status: 201 }
  );
});

export const getTeamRoute = withAuth(async (req, auth, teamId) => {
  const target = await requireTeam(teamId, auth.user);
  if (target.error) return target.error;

  const [members, ownerId] = await Promise.all([getTeamMembers(teamId), getTeamOwner(teamId)]);
  return Response.json({
    id: target.team.id,
    name: target.team.name,
    scope: target.team.scope,
    createdAt: target.team.created_at,
    ownerId,
    members,
  });
}, 'id');

export const updateTeamRoute = withAuth(async (req, auth, teamId) => {
  const target = await requireTeam(teamId, auth.user, { lead: true });
  if (target.error) return target.error;

  const { error: nameError, name } = await readTeamName(req);
  if (nameError) return nameError;

  try {
    await updateTeamName(teamId, name);
  } catch (err) {
    if (err.status) return jsonError(err.message, err.status);
    throw err;
  }

  await notifyTeam(teamId);
  return Response.json({ id: teamId, name });
}, 'id');

export const deleteTeamRoute = withAuth(async (req, auth, teamId) => {
  const target = await requireTeam(teamId, auth.user, { lead: true });
  if (target.error) return target.error;

  const audience = await getTeamAudienceUserIds(teamId);

  try {
    await deleteTeam(teamId);
  } catch (err) {
    if (err.status) return jsonError(err.message, err.status);
    throw err;
  }

  notifyTeamsChanged(audience);
  return new Response(null, { status: 204 });
}, 'id');

export const inviteMember = withAuth(async (req, auth, teamId) => {
  const target = await requireTeam(teamId, auth.user, { lead: true });
  if (target.error) return target.error;
  if (target.team.scope === 'user') return jsonError(PERSONAL_TEAM_ERROR, 403);

  const { error: bodyError, data } = await readJsonBody(req);
  if (bodyError) return bodyError;

  const email = normalizeEmail(sanitizeInput(data.email ?? ''));
  if (!email) return jsonError('Email is required');
  if (!isValidEmail(email)) return jsonError('Invalid email address', 422);

  try {
    const invite = await createInvite(teamId, email, auth.user);
    await notifyTeam(teamId);
    return Response.json(invite, { status: 201 });
  } catch (err) {
    if (err.status) return jsonError(err.message, err.status);
    throw err;
  }
}, 'id');

export const listInvites = withAuth(async (req, auth, teamId) => {
  const target = await requireTeam(teamId, auth.user, { lead: true });
  if (target.error) return target.error;

  return Response.json(await listTeamInvites(teamId));
}, 'id');

export const cancelInvite = withAuth(
  async (req, auth, teamId, inviteId) => {
    const target = await requireTeam(teamId, auth.user, { lead: true });
    if (target.error) return target.error;

    const invite = await getInviteByToken(inviteId);
    if (!invite || invite.team_id !== teamId) return jsonError('Invite not found', 404);

    if (!(await closeInvite(invite.id, 'cancelled'))) return jsonError(INVITE_GONE, 404);
    await notifyTeam(teamId);
    return new Response(null, { status: 204 });
  },
  'id',
  'inviteId'
);

export const getMyInvites = withAuth(async (req, auth) => {
  const profile = await getUserProfileById(auth.user);
  if (!profile?.email) return Response.json([]);

  return Response.json(await getUserPendingInvites(profile.email));
});

export const acceptInvite = withAuth(async (req, auth, token) => {
  const { error } = await requireOwnPendingInvite(token, auth.user);
  if (error) return error;

  const accepted = await acceptTeamInvite(token, auth.user);
  if (!accepted) return jsonError(INVITE_GONE, 404);

  await notifyTeam(accepted.teamId);
  return Response.json(accepted);
}, 'token');

export const declineInvite = withAuth(async (req, auth, token) => {
  const { error, invite } = await requireOwnPendingInvite(token, auth.user);
  if (error) return error;

  if (!(await closeInvite(token, 'declined'))) return jsonError(INVITE_GONE, 404);
  await notifyTeam(invite.team_id);
  return new Response(null, { status: 204 });
}, 'token');

export const removeMemberRoute = withAuth(
  async (req, auth, teamId, targetUserId) => {
    const userId = targetUserId ?? auth.user;
    const target = await requireTeam(teamId, auth.user, { lead: userId !== auth.user });
    if (target.error) return target.error;

    if (userId !== auth.user && !(await isTeamMember(teamId, userId))) return jsonError('Member not found', 404);

    const audience = await getTeamAudienceUserIds(teamId);

    try {
      await removeMember(teamId, userId);
    } catch (err) {
      if (err.status) return jsonError(err.message, err.status);
      throw err;
    }

    notifyTeamsChanged(audience);
    return new Response(null, { status: 204 });
  },
  'id',
  'userId'
);
