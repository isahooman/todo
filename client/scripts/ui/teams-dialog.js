import * as teamsApi from '../api/teams.js';
import { socket } from '../ws.js';
import { DialogBuilder } from './dialog-builder.js';

const el = (tag, props = {}, children = []) => {
  const node = document.createElement(tag);
  Object.assign(node, props);
  for (const child of [].concat(children)) if (child) node.append(child);

  return node;
};

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function showConfirmDialog({ title, description, confirmLabel, onConfirm }) {
  new DialogBuilder()
    .title(title)
    .description(description)
    .button('Cancel', { close: true })
    .button(confirmLabel, {
      style: 'danger',
      onClick: async instance => {
        await onConfirm();
        instance.close();
      },
    })
    .show();
}

function button(text, style, onClick, props = {}) {
  const btn = el('button', { type: 'button', className: `btn btn-${style} btn-sm`, textContent: text, ...props });
  if (onClick) btn.addEventListener('click', onClick);
  return btn;
}

function group(title, children) {
  return el('section', { className: 'teams-group' }, [
    el('header', { className: 'teams-group-header' }, [
      el('h4', { className: 'teams-group-title', textContent: title }),
    ]),
    el('div', { className: 'teams-group-body' }, children),
  ]);
}

function card({ title, subtitle, action, className = '' }) {
  return el('div', { className: `teams-card ${className}`.trim() }, [
    el('div', { className: 'teams-card-text' }, [
      title,
      subtitle && el('div', { className: 'teams-card-sub', textContent: subtitle }),
    ]),
    action,
  ]);
}

const cardTitle = text => el('div', { className: 'teams-card-title', textContent: text });

export async function showTeamsDialog(currentUser, { onChange } = {}) {
  const dialog = el('dialog', { className: 'db-dialog teams-dialog' });
  dialog.setAttribute('aria-labelledby', 'teams-dialog-title');
  dialog.tabIndex = -1;

  const teamsList = el('ul', { className: 'teams-list' });
  const invitesTitle = el('div', { className: 'teams-invites-title', textContent: 'Invitations', hidden: true });
  const invitesList = el('ul', { className: 'teams-invites-list', hidden: true });
  const newTeamBtn = el('button', { type: 'button', className: 'teams-new-team', textContent: '+ New team' });

  const main = el('main', { className: 'teams-main' });
  const status = el('span', { className: 'teams-status', role: 'status' });

  dialog.append(
    el('header', { className: 'teams-head' }, [
      el('h2', { id: 'teams-dialog-title', className: 'teams-title', textContent: 'Teams' }),
    ]),
    el('nav', { className: 'teams-sidebar' }, [
      newTeamBtn,
      el('div', { className: 'teams-sidebar-scroll' }, [teamsList, invitesTitle, invitesList]),
    ]),
    main,
    el('footer', { className: 'teams-footer' }, [status, button('Done', 'primary', () => dialog.close())])
  );
  document.body.appendChild(dialog);
  dialog.addEventListener('close', () => dialog.remove());

  let teams = [];
  let selectedTeamId = null;
  let invitesRefreshToken = 0;
  let teamsRefreshToken = 0;
  let detailRefreshToken = 0;
  const notifyChange = () => onChange?.();

  function setStatus(text, { error = false } = {}) {
    status.textContent = text;
    status.classList.toggle('teams-status-error', error);
  }

  async function attempt(action, failure) {
    try {
      await action();
      return true;
    } catch (err) {
      console.error(failure, err);
      setStatus(err.message || failure, { error: true });
      return false;
    }
  }

  function renderEmptyDetail() {
    main.replaceChildren(
      el('div', { className: 'teams-main-body' }, [
        el('div', { className: 'teams-empty-detail' }, [
          el('h3', { textContent: 'No team selected' }),
          el('p', { textContent: 'Create a team or accept an invitation to get started.' }),
        ]),
      ])
    );
  }

  async function refreshInvites() {
    const token = ++invitesRefreshToken;
    let invites = [];
    try {
      invites = await teamsApi.getMyInvites();
    } catch (err) {
      console.error('Failed to load invites', err);
    }

    if (token !== invitesRefreshToken) return;

    invitesTitle.hidden = invites.length === 0;
    invitesList.hidden = invites.length === 0;

    const items = invites.map(invite => {
      const accept = async () => {
        const ok = await attempt(() => teamsApi.acceptInvite(invite.id), 'Failed to accept invite');
        if (!ok) return;
        notifyChange();
        await Promise.all([refreshInvites(), refreshTeams()]);
        await selectTeam(invite.teamId);
        setStatus(`Joined ${invite.teamName}.`);
      };

      const decline = () =>
        showConfirmDialog({
          title: `Decline invitation to ${invite.teamName}?`,
          description: `${invite.invitedByName ?? 'A team lead'} will need to invite you again.`,
          confirmLabel: 'Decline',
          onConfirm: async () => {
            const ok = await attempt(() => teamsApi.declineInvite(invite.id), 'Failed to decline invite');
            if (!ok) return;
            await refreshInvites();
            setStatus('Invitation declined.');
          },
        });

      return el('li', { className: 'teams-invite-card' }, [
        el('div', { className: 'teams-invite-team', textContent: invite.teamName }),
        invite.invitedByName &&
          el('div', { className: 'teams-invite-from', textContent: `Invited by ${invite.invitedByName}` }),
        el('div', { className: 'teams-invite-actions' }, [
          button('Accept', 'success', accept),
          button('Decline', 'danger', decline),
        ]),
      ]);
    });

    invitesList.replaceChildren(...items);
  }

  function renderMembers(team, isLead) {
    const leadCount = team.members.filter(m => m.role === 'lead').length;
    const leads = team.members.filter(m => m.role === 'lead');
    const members = team.members.filter(m => m.role !== 'lead');
    const children = [];

    if (isLead) {
      const emailInput = el('input', {
        type: 'email',
        required: true,
        className: 'db-control',
        placeholder: 'Email address',
        ariaLabel: 'Invite by email',
      });
      const form = el('form', { className: 'teams-invite-form' }, [
        emailInput,
        el('button', { type: 'submit', className: 'btn btn-secondary btn-sm', textContent: 'Invite' }),
      ]);
      form.addEventListener('submit', async e => {
        e.preventDefault();
        const email = emailInput.value.trim();
        if (!email) return;
        const ok = await attempt(() => teamsApi.inviteMember(team.id, email), 'Failed to send invite');
        if (!ok) return;
        emailInput.value = '';
        setStatus(`Invitation sent to ${email}.`);
        await renderPendingInvites(team.id);
      });
      children.push(form);
    }

    const memberCard = member => {
      const isSelf = member.userId === currentUser.id;
      const title = cardTitle(member.name);
      if (isSelf) title.append(el('span', { className: 'teams-card-you', textContent: ' (you)' }));

      let action = null;
      if (isSelf) {
        const lastLead = member.role === 'lead' && leadCount === 1;
        action = button('Leave', 'danger', () =>
          showConfirmDialog({
            title: `Leave ${team.name}?`,
            description: 'You will lose access to this team and its projects.',
            confirmLabel: 'Leave',
            onConfirm: async () => {
              const ok = await attempt(() => teamsApi.leaveTeam(team.id), 'Failed to leave team');
              if (!ok) return;
              notifyChange();
              selectedTeamId = null;
              await refreshTeams();
              setStatus(`Left ${team.name}.`);
            },
          })
        );
        if (lastLead) {
          action.disabled = true;
          action.title = 'You are the only team lead. Delete the team instead.';
        }
      } else if (isLead) {
        action = button('Remove', 'danger', () =>
          showConfirmDialog({
            title: `Remove ${member.name}?`,
            description: 'They will lose access to this team and its projects.',
            confirmLabel: 'Remove',
            onConfirm: async () => {
              const ok = await attempt(() => teamsApi.removeMember(team.id, member.userId), 'Failed to remove member');
              if (!ok) return;
              notifyChange();
              await selectTeam(team.id);
              setStatus(`${member.name} removed.`);
            },
          })
        );
      }

      return card({ title, action });
    };

    const rank = (title, list) =>
      list.length ? [el('div', { className: 'teams-rank-title', textContent: title }), ...list.map(memberCard)] : [];

    children.push(...rank(leads.length === 1 ? 'Lead' : 'Leads', leads), ...rank('Members', members));
    return group('Members', children);
  }

  const pendingBody = el('div', { className: 'teams-stack' });
  let pendingRefreshToken = 0;

  async function renderPendingInvites(teamId) {
    const token = ++pendingRefreshToken;
    let pending = [];
    try {
      pending = await teamsApi.listTeamInvites(teamId);
    } catch (err) {
      console.error('Failed to load pending invites', err);
    }

    if (token !== pendingRefreshToken || teamId !== selectedTeamId) return;

    if (!pending.length) {
      pendingBody.replaceChildren(el('div', { className: 'teams-empty', textContent: 'No pending invitations.' }));
      return;
    }

    pendingBody.replaceChildren(
      ...pending.map(invite =>
        card({
          className: 'teams-card-pending',
          title: cardTitle(invite.email),
          subtitle: 'Awaiting response',
          action: button('Cancel', 'danger', async () => {
            const ok = await attempt(() => teamsApi.cancelInvite(teamId, invite.id), 'Failed to cancel invite');
            if (!ok) return;
            setStatus('Invitation canceled.');
            await renderPendingInvites(teamId);
          }),
        })
      )
    );
  }

  function renderSettings(team) {
    const projectCount = teams.find(t => t.id === team.id)?.projectCount;
    const ownerIsSelf = team.ownerId === currentUser.id;
    const owner = team.members.find(m => m.userId === team.ownerId);
    const destination = ownerIsSelf ? 'your' : `${owner?.name ?? 'the team owner'}'s`;
    const projects = projectCount === undefined ? 'its projects' : `its ${plural(projectCount, 'project')}`;

    const rename = () =>
      new DialogBuilder()
        .title('Rename team')
        .input({ id: 'name', label: 'Team name', value: team.name, maxLength: 100 })
        .button('Cancel', { close: true })
        .button('Save', {
          submit: true,
          onClick: async instance => {
            const name = instance.values().name?.trim();
            if (!name || name === team.name) return instance.close();
            const ok = await attempt(() => teamsApi.updateTeam(team.id, name), 'Failed to rename team');
            if (!ok) return;
            instance.close();
            notifyChange();
            await refreshTeams();
            setStatus('Team renamed.');
          },
        })
        .show();

    const remove = () =>
      showConfirmDialog({
        title: `Delete ${team.name}?`,
        description: `This removes the team and moves ${projects} to ${destination} personal projects. This cannot be undone.`,
        confirmLabel: 'Delete',
        onConfirm: async () => {
          const ok = await attempt(() => teamsApi.deleteTeam(team.id), 'Failed to delete team');
          if (!ok) return;
          selectedTeamId = null;
          notifyChange();
          await refreshTeams();
          setStatus('Team deleted; projects moved.');
        },
      });

    return group('Team settings', [
      card({ title: cardTitle('Team name'), subtitle: team.name, action: button('Rename', 'secondary', rename) }),
      card({
        title: cardTitle('Delete team'),
        subtitle: `Moves ${projects} to ${destination} personal projects.`,
        action: button('Delete', 'danger', remove),
      }),
    ]);
  }

  async function renderDetail(team) {
    const isLead = team.members.some(m => m.userId === currentUser.id && m.role === 'lead');
    const sections = [renderMembers(team, isLead)];

    if (isLead) {
      sections.push(group('Pending invitations', [pendingBody]), renderSettings(team));
      await renderPendingInvites(team.id);
    }

    main.replaceChildren(
      el('div', { className: 'teams-main-head' }, [el('h3', { textContent: team.name })]),
      el('div', { className: 'teams-main-body' }, sections)
    );
  }

  async function selectTeam(teamId) {
    const token = ++detailRefreshToken;
    if (teamId !== selectedTeamId) setStatus('');
    selectedTeamId = teamId;
    teamsList.querySelectorAll('.teams-list-item').forEach(item => {
      item.classList.toggle('active', item.dataset.teamId === teamId);
      item.setAttribute('aria-current', item.dataset.teamId === teamId);
    });

    try {
      const team = await teamsApi.getTeam(teamId);
      if (token !== detailRefreshToken) return;
      await renderDetail(team);
    } catch (err) {
      console.error('Failed to load team', err);
      if (token !== detailRefreshToken) return;
      selectedTeamId = null;
      renderEmptyDetail();
    }
  }

  async function refreshTeams() {
    const token = ++teamsRefreshToken;
    let list = [];
    try {
      list = await teamsApi.getTeams();
    } catch (err) {
      console.error('Failed to load teams', err);
    }

    if (token !== teamsRefreshToken) return;
    teams = list;

    if (!list.some(t => t.id === selectedTeamId)) selectedTeamId = null;

    teamsList.replaceChildren(
      ...list.map(team => {
        const item = el('button', { type: 'button', className: 'teams-list-item' }, [
          el('span', { className: 'teams-list-name', textContent: team.name }),
          el('span', { className: 'teams-list-meta' }, [
            el('span', { className: 'teams-list-role', textContent: team.role }),
            el('span', {}, [el('b', { textContent: team.memberCount }), ` member${team.memberCount === 1 ? '' : 's'}`]),
            el('span', {}, [
              el('b', { textContent: team.projectCount }),
              ` project${team.projectCount === 1 ? '' : 's'}`,
            ]),
          ]),
        ]);
        item.dataset.teamId = team.id;
        item.classList.toggle('active', team.id === selectedTeamId);
        item.addEventListener('click', () => selectTeam(team.id));
        return el('li', {}, [item]);
      })
    );

    if (!selectedTeamId && list.length) await selectTeam(list[0].id);
    else if (!list.length) renderEmptyDetail();
  }

  newTeamBtn.addEventListener('click', () => {
    new DialogBuilder()
      .title('New team')
      .description('You will become the team lead.')
      .input({ id: 'name', label: 'Team name', placeholder: 'My team', maxLength: 100 })
      .button('Cancel', { close: true })
      .button('Create', {
        submit: true,
        onClick: async instance => {
          const name = instance.values().name?.trim();
          if (!name) return;
          const team = await teamsApi.createTeam(name);
          notifyChange();
          instance.close();
          selectedTeamId = team.id;
          await refreshTeams();
          await selectTeam(team.id);
          setStatus('Team created.');
        },
      })
      .show();
  });

  const handleRealtimeUpdate = async () => {
    await Promise.all([refreshInvites(), refreshTeams()]);
    if (selectedTeamId) await selectTeam(selectedTeamId);
  };
  socket.addEventListener('teams:changed', handleRealtimeUpdate);
  dialog.addEventListener('close', () => socket.removeEventListener('teams:changed', handleRealtimeUpdate));

  await Promise.all([refreshInvites(), refreshTeams()]);

  dialog.showModal();
  dialog.focus();
}
