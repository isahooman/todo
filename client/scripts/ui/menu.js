export function createMenuItem(label, onClick, rootMenu, { danger = false, className = '' } = {}) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'popover-btn';
  if (danger) btn.classList.add('danger');
  if (className) btn.classList.add(className);
  btn.textContent = label;
  btn.addEventListener('click', () => {
    onClick();
    rootMenu.hidePopover();
  });
  return btn;
}

let sharedAnchorPoint = null;

function getAnchorPoint() {
  if (!sharedAnchorPoint) {
    sharedAnchorPoint = document.createElement('div');
    sharedAnchorPoint.className = 'context-menu-anchor-point';
    document.body.appendChild(sharedAnchorPoint);
  }
  return sharedAnchorPoint;
}

export function moveAnchorPointTo(x, y) {
  const anchorPoint = getAnchorPoint();
  anchorPoint.style.setProperty('--menu-x', `${x}px`);
  anchorPoint.style.setProperty('--menu-y', `${y}px`);
  return anchorPoint;
}

let submenuCounter = 0;

export function createSubmenuTrigger(label) {
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'popover-btn popover-submenu-trigger';

  const labelEl = document.createElement('span');
  labelEl.textContent = label;

  const arrow = document.createElement('span');
  arrow.className = 'submenu-arrow';
  arrow.setAttribute('aria-hidden', 'true');
  trigger.append(labelEl, arrow);
  return trigger;
}

export function createSubmenu(label, subItems, rootMenu) {
  const anchorName = `--submenu-trigger-${++submenuCounter}`;

  const trigger = createSubmenuTrigger(label);
  trigger.style.anchorName = anchorName;

  const submenu = document.createElement('menu');
  submenu.setAttribute('popover', 'auto');
  submenu.className = 'popover popover-submenu';
  submenu.style.positionAnchor = anchorName;
  for (const item of subItems)
    submenu.appendChild(createMenuItem(item.label, item.onClick, rootMenu, { className: item.active ? 'active' : '' }));

  let closeTimer = null;
  const cancelClose = () => {
    clearTimeout(closeTimer);
    closeTimer = null;
  };
  const open = () => {
    cancelClose();
    if (!submenu.matches(':popover-open')) submenu.showPopover();
  };
  const scheduleClose = () => {
    closeTimer = setTimeout(() => {
      if (submenu.matches(':popover-open')) submenu.hidePopover();
    }, 150);
  };
  trigger.addEventListener('click', open);
  trigger.addEventListener('mouseenter', open);
  trigger.addEventListener('mouseleave', scheduleClose);
  submenu.addEventListener('mouseenter', cancelClose);
  submenu.addEventListener('mouseleave', scheduleClose);

  return [trigger, submenu];
}

function buildContextMenu(items) {
  const menu = document.createElement('menu');
  menu.setAttribute('popover', 'auto');
  menu.className = 'popover';

  for (const item of items) {
    if (item.divider) {
      const hr = document.createElement('hr');
      hr.className = 'popover-divider';
      menu.appendChild(hr);
      continue;
    }
    if (item.submenu) {
      menu.append(...createSubmenu(item.label, item.submenu, menu));
      continue;
    }
    if (item.text) {
      const li = document.createElement('li');
      li.className = 'popover-timer';
      if (item.className) li.classList.add(item.className);
      li.textContent = item.text;
      menu.appendChild(li);
      continue;
    }
    menu.appendChild(
      createMenuItem(item.label, item.onClick, menu, { danger: item.danger, className: item.className })
    );
  }

  document.body.appendChild(menu);
  menu.addEventListener('toggle', e => {
    if (e.newState === 'closed') menu.remove();
  });

  return menu;
}

const VIEWPORT_MARGIN = 8;

function fitAxis(pos, size, limit) {
  const max = limit - VIEWPORT_MARGIN;
  if (pos + size <= max) return Math.max(pos, VIEWPORT_MARGIN);
  const flipped = pos - size;
  const target = flipped >= VIEWPORT_MARGIN ? flipped : max - size;
  return Math.max(target, VIEWPORT_MARGIN);
}

export function showMenuAt(menu, x, y) {
  moveAnchorPointTo(x, y);
  menu.showPopover();
  if (menu.classList.contains('popover-user-menu')) return;

  const { width, height } = menu.getBoundingClientRect();
  menu.style.positionTryFallbacks = 'none';
  menu.style.left = `${fitAxis(x, width, window.innerWidth)}px`;
  menu.style.top = `${fitAxis(y, height, window.innerHeight)}px`;
}

export function showContextMenu(x, y, items) {
  const menu = buildContextMenu(items);
  menu.classList.add('popover-context-menu');
  showMenuAt(menu, x, y);
}
