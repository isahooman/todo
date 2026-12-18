import { localError } from './db.js';

const needsAccount = () => Promise.reject(localError(403, 'Teams need an account. Sign in to use them.'));

export const getTeams = () => Promise.resolve([]);
export const createTeam = needsAccount;
export const getTeam = needsAccount;
export const updateTeam = needsAccount;
export const deleteTeam = needsAccount;
export const listTeamInvites = needsAccount;
export const inviteMember = needsAccount;
export const cancelInvite = needsAccount;
export const getMyInvites = () => Promise.resolve([]);
export const acceptInvite = needsAccount;
export const declineInvite = needsAccount;
export const leaveTeam = needsAccount;
export const removeMember = needsAccount;
