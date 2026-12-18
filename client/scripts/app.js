import * as auth from './api/auth.js';
import { socket } from './ws.js';
import { initSideNav, openSideNav, refreshSideNav, setActiveGroup } from './ui/side-nav.js';
import { initNav } from './ui/top-nav.js';
import { initMainContent, showProject, setStatusFilter } from './ui/main-content.js';
import { applyProjectEvent, resyncAll } from './ui/project-sync.js';
import { clientId } from './api/http.js';
import { getMode, isGuest, markSigningIn, setMode, takeSigningIn } from './mode.js';
import { GUEST_USER } from './local/auth.js';
import { localEvents } from './local/events.js';
import { DialogBuilder } from './ui/dialog-builder.js';
import { offerMigration } from './ui/migrate-dialog.js';
import { confirmGuestMode } from './ui/guest-warning.js';
import { initUpdates } from './updates.js';

async function init() {
  if (isGuest()) {
    startApp(GUEST_USER);
    return confirmGuestMode({ onSignIn: () => auth.startSignIn() });
  }
  if (getMode() !== 'account') return showLoginDialog();

  let result;
  try {
    result = await auth.getMe();
  } catch (err) {
    if (err.status) result = { authenticated: false };
    else return showUnreachableDialog();
  }

  if (!result?.authenticated) {
    setMode(null);
    takeSigningIn();
    return showLoginDialog();
  }
  setMode('account');
  startApp(result.user);
  if (takeSigningIn()) offerMigration();
}

function startAsGuest() {
  setMode('guest');
  document.getElementById('loginDialog').close();
  startApp(GUEST_USER);
}

document.getElementById('guestBtn').addEventListener('click', () => confirmGuestMode({ onContinue: startAsGuest }));

document.getElementById('loginForm').addEventListener('submit', () => {
  setMode('account');
  markSigningIn();
});

function showLoginDialog() {
  document.getElementById('loginReturnTo').value = window.location.href;
  document.getElementById('loginDialog').showModal();
}

function showUnreachableDialog() {
  new DialogBuilder()
    .title("Can't reach the server")
    .description('Your projects are on the server, which is not responding. Try again, or use guest mode for now.')
    .button('Use as guest', {
      onClick: instance => {
        instance.close();
        confirmGuestMode({ onContinue: startAsGuest, onSignIn: showUnreachableDialog });
      },
    })
    .button('Retry', {
      submit: true,
      onClick: instance => {
        instance.close();
        init();
      },
    })
    .show();
}

function startApp(user) {
  initNav(user, { onFilterChange: setStatusFilter });
  initMainContent({ onFocusGroup: setActiveGroup });
  initSideNav({
    onSelectProject: project => showProject(project),
    onSelectGroup: (project, group) => showProject(project, { focusGroupId: group.id }),
  });
  openSideNav();

  const events = isGuest() ? localEvents : socket;
  events.addEventListener('teams:changed', refreshSideNav);

  const onProjectEvent = ({ detail }) => {
    if (detail && detail.origin !== clientId) applyProjectEvent(detail);
  };
  events.addEventListener('projects:changed', onProjectEvent);
  events.addEventListener('trash:changed', onProjectEvent);

  let hasConnected = false;
  events.addEventListener('connected', () => {
    if (hasConnected) resyncAll();
    hasConnected = true;
  });
  events.connect();
}

initUpdates();
init();
