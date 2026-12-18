import { GUEST_ID, GUEST_NAME } from './projects.js';

export const GUEST_USER = {
  id: GUEST_ID,
  email: null,
  name: GUEST_NAME,
  given_name: null,
  preferred_username: GUEST_ID,
  picture: null,
  metadata: null,
  oidcAccountUrl: null,
};

export const getMe = () => Promise.resolve({ authenticated: true, user: GUEST_USER });
export const logout = () => Promise.resolve(null);
