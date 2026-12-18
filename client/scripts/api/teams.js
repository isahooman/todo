import { get, post, put, del } from './http.js';
import { isGuest } from '../mode.js';
import * as local from '../local/teams.js';

export function getTeams() {
  if (isGuest()) return local.getTeams();
  return get('/api/teams');
}

export function createTeam(name) {
  if (isGuest()) return local.createTeam(name);
  return post('/api/teams', { name });
}

export function getTeam(id) {
  if (isGuest()) return local.getTeam(id);
  return get(`/api/teams/${id}`);
}

export function updateTeam(id, name) {
  if (isGuest()) return local.updateTeam(id, name);
  return put(`/api/teams/${id}`, { name });
}

export function deleteTeam(id) {
  if (isGuest()) return local.deleteTeam(id);
  return del(`/api/teams/${id}`);
}

export function listTeamInvites(teamId) {
  if (isGuest()) return local.listTeamInvites(teamId);
  return get(`/api/teams/${teamId}/invites`);
}

export function inviteMember(teamId, email) {
  if (isGuest()) return local.inviteMember(teamId, email);
  return post(`/api/teams/${teamId}/invites`, { email });
}

export function cancelInvite(teamId, inviteId) {
  if (isGuest()) return local.cancelInvite(teamId, inviteId);
  return del(`/api/teams/${teamId}/invites/${inviteId}`);
}

export function getMyInvites() {
  if (isGuest()) return local.getMyInvites();
  return get('/api/teams/invites');
}

export function acceptInvite(token) {
  if (isGuest()) return local.acceptInvite(token);
  return post(`/api/teams/invites/${token}/accept`);
}

export function declineInvite(token) {
  if (isGuest()) return local.declineInvite(token);
  return del(`/api/teams/invites/${token}`);
}

export function leaveTeam(teamId) {
  if (isGuest()) return local.leaveTeam(teamId);
  return del(`/api/teams/${teamId}/members/me`);
}

export function removeMember(teamId, userId) {
  if (isGuest()) return local.removeMember(teamId, userId);
  return del(`/api/teams/${teamId}/members/${userId}`);
}
