import { db, transaction, IN_IDS, jsonRows } from './db.js';
import { collectActorIds, hydrateActorNames, normalizePayloadActorIds } from '../../shared/actors.js';
import { toTimestamp } from '../../shared/import.js';

export { normalizePayloadActorIds };

const TODO_SELECT =
  'id, group_id, name, notes, priority, progress, created_by, created_at, status_changed_at, updated_by, updated_at';

function hydrateTodo(row) {
  return {
    id: row.id,
    text: row.name,
    ...(row.notes !== null && { notes: row.notes }),
    ...(row.priority !== null && { priority: row.priority }),
    progress: row.progress,
    createdBy: row.created_by,
    createdAt: row.created_at,
    ...(row.status_changed_at !== null && { statusChangedAt: row.status_changed_at }),
    ...(row.updated_by !== null && { updatedBy: row.updated_by }),
    ...(row.updated_at !== null && { updatedAt: row.updated_at }),
  };
}

function mapGroupRow(row, todos = []) {
  return {
    id: row.id,
    name: row.name,
    createdBy: row.created_by,
    createdAt: row.created_at,
    ...(todos !== null && { todos }),
  };
}

function mapProjectRow(row) {
  return {
    id: row.id,
    name: row.name,
    createdBy: row.owner,
    createdAt: row.created_at,
    ...(row.team_id !== null && row.team_id !== undefined && { teamId: row.team_id }),
    ...(row.updated_at !== null && { updatedAt: row.updated_at }),
    ...(row.restored_at !== null && { restoredAt: row.restored_at }),
    ...(row.deleted_at !== null && { deletedAt: row.deleted_at }),
    ...(row.deleted_by !== null && { deletedBy: row.deleted_by }),
  };
}

async function loadGroupsByProject(d, projectIds, { todos = true } = {}) {
  const groupMap = new Map();
  if (projectIds.length === 0) return groupMap;

  const [groupRows, todoRows] = await Promise.all([
    d.all(
      `SELECT id, project_id, name, created_by, created_at FROM groups WHERE project_id ${IN_IDS} ORDER BY sort_order, id`,
      projectIds
    ),
    todos
      ? d.all(
          `SELECT ${TODO_SELECT.replace(/\w+/g, c => `t.${c}`)}
                   FROM todos t JOIN groups g ON g.id = t.group_id
                   WHERE g.project_id ${IN_IDS}
                   ORDER BY t.sort_order, t.id`,
          projectIds
        )
      : [],
  ]);

  const todoMap = new Map();
  for (const row of todoRows) {
    if (!todoMap.has(row.group_id)) todoMap.set(row.group_id, []);
    todoMap.get(row.group_id).push(hydrateTodo(row));
  }

  for (const row of groupRows) {
    if (!groupMap.has(row.project_id)) groupMap.set(row.project_id, []);
    groupMap.get(row.project_id).push(mapGroupRow(row, todos ? (todoMap.get(row.id) ?? []) : null));
  }
  return groupMap;
}

async function hydrateProjectsBulk(d, projectRows, { todos = true } = {}) {
  if (projectRows.length === 0) return [];
  const groupMap = await loadGroupsByProject(
    d,
    projectRows.map(r => r.id),
    { todos }
  );
  return projectRows.map(row => ({ ...mapProjectRow(row), groups: groupMap.get(row.id) ?? [] }));
}

export async function withGroups(project, { groups = 'full' } = {}) {
  const groupMap = await loadGroupsByProject(db(), [String(project.id)], { todos: groups !== 'summary' });
  return { ...project, groups: groupMap.get(String(project.id)) ?? [] };
}

const TODO_UPSERT_SET = `
    ON CONFLICT(id) DO UPDATE SET
        group_id          = excluded.group_id,
        name              = excluded.name,
        notes             = excluded.notes,
        priority          = excluded.priority,
        progress          = excluded.progress,
        status_changed_at = excluded.status_changed_at,
        updated_by        = excluded.updated_by,
        updated_at        = excluded.updated_at,
        sort_order        = excluded.sort_order
`;

const BULK_UPSERT_GROUPS = `
    INSERT INTO groups (id, project_id, name, created_by, created_at, sort_order)
    SELECT x.id, CAST(? AS TEXT), x.name, x.created_by, x.created_at, x.sort_order
    FROM ${jsonRows({ id: 'TEXT', name: 'TEXT', created_by: 'TEXT', created_at: 'TIMESTAMPTZ', sort_order: 'INTEGER' })}
    WHERE NOT EXISTS (SELECT 1 FROM groups g WHERE g.id = x.id AND g.project_id <> CAST(? AS TEXT))
    ON CONFLICT(id) DO UPDATE SET name = excluded.name, sort_order = excluded.sort_order
`;

const BULK_UPSERT_TODOS = `
    INSERT INTO todos (id, group_id, name, notes, priority, progress, created_by, created_at, status_changed_at, updated_by, updated_at, sort_order)
    SELECT x.id, x.group_id, x.name, x.notes, x.priority, x.progress, x.created_by, x.created_at,
           x.status_changed_at, x.updated_by, x.updated_at, x.sort_order
    FROM ${jsonRows({
      id: 'TEXT',
      group_id: 'TEXT',
      name: 'TEXT',
      notes: 'TEXT',
      priority: 'TEXT',
      progress: 'TEXT',
      created_by: 'TEXT',
      created_at: 'TIMESTAMPTZ',
      status_changed_at: 'TIMESTAMPTZ',
      updated_by: 'TEXT',
      updated_at: 'TIMESTAMPTZ',
      sort_order: 'INTEGER',
    })}
    WHERE EXISTS (SELECT 1 FROM groups g WHERE g.id = x.group_id AND g.project_id = CAST(? AS TEXT))
      AND NOT EXISTS (
          SELECT 1 FROM todos t JOIN groups g ON g.id = t.group_id
          WHERE t.id = x.id AND g.project_id <> CAST(? AS TEXT)
      )
    ${TODO_UPSERT_SET}
`;

async function upsertGroupsAndTodos(d, projectId, groups) {
  const groupRows = groups.map((g, gi) => ({
    id: String(g.id),
    name: g.name,
    created_by: g.createdBy ?? null,
    created_at: toTimestamp(g.createdAt),
    sort_order: gi,
  }));

  const todoRows = new Map();
  for (const g of groups)
    (g.todos ?? []).forEach((t, ti) => {
      todoRows.set(String(t.id), {
        id: String(t.id),
        group_id: String(g.id),
        name: t.text,
        notes: t.notes ?? null,
        priority: t.priority ?? null,
        progress: t.progress ?? 'todo',
        created_by: t.createdBy ?? null,
        created_at: toTimestamp(t.createdAt),
        status_changed_at: toTimestamp(t.statusChangedAt),
        updated_by: t.updatedBy ?? null,
        updated_at: toTimestamp(t.updatedAt),
        sort_order: ti,
      });
    });

  if (groupRows.length > 0) await d.run(BULK_UPSERT_GROUPS, projectId, groupRows, projectId);
  if (todoRows.size > 0) await d.run(BULK_UPSERT_TODOS, [...todoRows.values()], projectId, projectId);

  await d.run(
    `DELETE FROM todos WHERE group_id IN (SELECT id FROM groups WHERE project_id = ?) AND id NOT ${IN_IDS}`,
    projectId,
    [...todoRows.keys()]
  );
  await d.run(
    `DELETE FROM groups WHERE project_id = ? AND id NOT ${IN_IDS}`,
    projectId,
    groupRows.map(g => g.id)
  );
}

const MEMBER_TEAMS = 'team_id IN (SELECT team_id FROM team_members WHERE user_id = ?)';

export async function loadProjects({ memberId, groups = 'full' }) {
  const d = db();
  const rows = await d.all(
    `SELECT * FROM projects WHERE deleted_at IS NULL AND ${MEMBER_TEAMS} ORDER BY created_at`,
    memberId
  );
  return hydrateProjectsBulk(d, rows, { todos: groups !== 'summary' });
}

export async function loadTrash({ memberId, since }) {
  const rows = await db().all(
    `SELECT * FROM projects WHERE deleted_at >= ? AND ${MEMBER_TEAMS} ORDER BY deleted_at DESC`,
    since,
    memberId
  );
  return rows.map(mapProjectRow);
}

export async function countProjects() {
  return db().get(
    `SELECT CAST(COUNT(*) FILTER (WHERE deleted_at IS NULL) AS INTEGER) AS projects,
                CAST(COUNT(*) FILTER (WHERE deleted_at IS NOT NULL) AS INTEGER) AS trash
         FROM projects`
  );
}

const INSERT_PROJECT =
  'INSERT INTO projects (id, owner, name, created_at, updated_at, team_id) VALUES (?, ?, ?, ?, ?, ?)';

export async function insertProject(project) {
  const id = project.id ?? Bun.randomUUIDv7();
  const params = [
    id,
    project.createdBy,
    project.name,
    toTimestamp(project.createdAt) ?? new Date().toISOString(),
    toTimestamp(project.updatedAt),
    project.teamId ?? null,
  ];
  if (!project.groups?.length) {
    await db().run(INSERT_PROJECT, ...params);
    return id;
  }
  await transaction(async d => {
    await d.run(INSERT_PROJECT, ...params);
    await upsertGroupsAndTodos(d, id, project.groups);
  });
  return id;
}

export async function loadProject(projectId) {
  const d = db();
  const row = await d.get('SELECT * FROM projects WHERE id = ? AND deleted_at IS NULL', String(projectId));
  return row ? (await hydrateProjectsBulk(d, [row]))[0] : null;
}

export async function loadProjectForUser(projectId, userId, { deleted = false } = {}) {
  const clause = deleted ? 'IS NOT NULL' : 'IS NULL';
  const rows = await db().all(
    `SELECT p.*, m.role AS member_role, t.name AS team_name, t.scope AS team_scope, a.user_id AS audience_id
         FROM projects p
         LEFT JOIN team_members m ON m.team_id = p.team_id AND m.user_id = ?
         LEFT JOIN teams t ON t.id = p.team_id
         LEFT JOIN team_members a ON a.team_id = p.team_id
         WHERE p.id = ? AND p.deleted_at ${clause}`,
    userId ?? null,
    String(projectId)
  );
  if (rows.length === 0) return null;
  const [row] = rows;
  return {
    project: mapProjectRow(row),
    role: row.member_role ?? null,
    teamName: row.team_scope === 'user' ? null : (row.team_name ?? null),
    audience: rows.flatMap(r => (r.audience_id === null ? [] : [r.audience_id])),
  };
}

async function lockAndTouchProject(d, projectId, updatedAt) {
  const row = await d.get(
    'UPDATE projects SET updated_at = ? WHERE id = ? AND deleted_at IS NULL RETURNING id',
    updatedAt,
    projectId
  );
  return row !== null;
}

class Abort {
  constructor(value) {
    this.value = value;
  }
}
async function writeTransaction(fn) {
  try {
    return await transaction(d =>
      fn(d, value => {
        throw new Abort(value);
      })
    );
  } catch (err) {
    if (err instanceof Abort) return err.value;
    throw err;
  }
}

export function insertGroup(projectId, group, updatedAt) {
  const pid = String(projectId);
  return writeTransaction(async (d, abort) => {
    if (!(await lockAndTouchProject(d, pid, updatedAt))) return abort(null);

    await d.run(
      `INSERT INTO groups (id, project_id, name, created_by, created_at, sort_order)
             VALUES (?, ?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order) + 1, 0) FROM groups WHERE project_id = ?))`,
      String(group.id),
      pid,
      group.name,
      group.createdBy ?? null,
      toTimestamp(group.createdAt),
      pid
    );
    return { ...group, todos: group.todos ?? [] };
  });
}

export function renameGroupById(projectId, groupId, name, updatedAt) {
  const pid = String(projectId);
  return writeTransaction(async (d, abort) => {
    if (!(await lockAndTouchProject(d, pid, updatedAt))) return abort(null);

    const row = await d.get(
      'UPDATE groups SET name = ? WHERE id = ? AND project_id = ? RETURNING id, name, created_by, created_at',
      name,
      String(groupId),
      pid
    );
    if (!row) return abort(null);
    return mapGroupRow(row);
  });
}

export function deleteGroupById(projectId, groupId, updatedAt) {
  const pid = String(projectId);
  return writeTransaction(async (d, abort) => {
    if (!(await lockAndTouchProject(d, pid, updatedAt))) return abort(null);

    const row = await d.get(
      'DELETE FROM groups WHERE id = ? AND project_id = ? RETURNING id, name, created_by, created_at',
      String(groupId),
      pid
    );
    if (!row) return abort(null);
    return mapGroupRow(row);
  });
}

export async function findTodo(projectId, groupId, todoId) {
  const row = await db().get(
    `SELECT g.id AS found_group_id, ${TODO_SELECT.replace(/\w+/g, c => `t.${c}`)}
         FROM groups g
         LEFT JOIN todos t ON t.group_id = g.id AND t.id = ?
         WHERE g.id = ? AND g.project_id = ?`,
    String(todoId),
    String(groupId),
    String(projectId)
  );
  if (!row) return null;
  return { todo: row.id === null ? null : hydrateTodo(row) };
}

const groupInProject = (d, groupId, projectId) =>
  d.get('SELECT id FROM groups WHERE id = ? AND project_id = ?', groupId, projectId);

export function insertTodo(projectId, groupId, todo, updatedAt) {
  const pid = String(projectId);
  const gid = String(groupId);
  return writeTransaction(async (d, abort) => {
    if (!(await lockAndTouchProject(d, pid, updatedAt))) return abort(null);
    if (!(await groupInProject(d, gid, pid))) return abort(null);

    const row = await d.get(
      `INSERT INTO todos (id, group_id, name, notes, priority, progress, created_by, created_at, status_changed_at, updated_by, updated_at, sort_order)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order) + 1, 0) FROM todos WHERE group_id = ?))
             ${TODO_UPSERT_SET}
             RETURNING ${TODO_SELECT}`,
      String(todo.id),
      gid,
      todo.text,
      todo.notes ?? null,
      todo.priority ?? null,
      todo.progress ?? 'todo',
      todo.createdBy ?? null,
      toTimestamp(todo.createdAt),
      toTimestamp(todo.statusChangedAt),
      todo.updatedBy ?? null,
      toTimestamp(todo.updatedAt),
      gid
    );
    return hydrateTodo(row);
  });
}

const TODO_COLUMNS = {
  text: 'name',
  notes: 'notes',
  priority: 'priority',
  progress: 'progress',
  statusChangedAt: 'status_changed_at',
  updatedBy: 'updated_by',
  updatedAt: 'updated_at',
};
const TODO_TIMESTAMP_FIELDS = new Set(['statusChangedAt', 'updatedAt']);

export async function updateTodoFields(projectId, groupId, todoId, fields, updatedAt) {
  const entries = Object.entries(fields).filter(([key]) => key in TODO_COLUMNS);
  if (entries.length === 0) return null;

  const assignments = entries.map(([key]) => `${TODO_COLUMNS[key]} = ?`).join(', ');
  const values = entries.map(([key, value]) =>
    TODO_TIMESTAMP_FIELDS.has(key) ? toTimestamp(value) : value === undefined ? null : value
  );

  const pid = String(projectId);
  return writeTransaction(async (d, abort) => {
    if (!(await lockAndTouchProject(d, pid, updatedAt))) return abort(null);

    const row = await d.get(
      `UPDATE todos SET ${assignments} WHERE id = ? AND group_id = ? RETURNING ${TODO_SELECT}`,
      ...values,
      String(todoId),
      String(groupId)
    );
    if (!row) return abort(null);
    return hydrateTodo(row);
  });
}

export function deleteTodoById(projectId, groupId, todoId, updatedAt) {
  const pid = String(projectId);
  const gid = String(groupId);
  return writeTransaction(async (d, abort) => {
    const locked = await lockAndTouchProject(d, pid, updatedAt);
    if (!(await groupInProject(d, gid, pid))) return abort(null);
    if (!locked) return abort({ todo: null });

    const row = await d.get(
      `DELETE FROM todos WHERE id = ? AND group_id = ? RETURNING ${TODO_SELECT}`,
      String(todoId),
      gid
    );
    if (!row) return abort({ todo: null });
    return { todo: hydrateTodo(row) };
  });
}

export async function trashProject(projectId, deletedBy) {
  const row = await db().get(
    'UPDATE projects SET deleted_at = ?, deleted_by = ? WHERE id = ? AND deleted_at IS NULL RETURNING *',
    new Date().toISOString(),
    deletedBy ?? null,
    String(projectId)
  );
  return row ? mapProjectRow(row) : null;
}

export async function untrashProject(projectId) {
  const row = await db().get(
    'UPDATE projects SET deleted_at = NULL, deleted_by = NULL, restored_at = ? WHERE id = ? AND deleted_at IS NOT NULL RETURNING *',
    new Date().toISOString(),
    String(projectId)
  );
  return row ? mapProjectRow(row) : null;
}

export async function deleteExpiredTrash(cutoff) {
  const rows = await db().all(
    'DELETE FROM projects WHERE deleted_at IS NOT NULL AND deleted_at < ? RETURNING id, team_id',
    cutoff
  );
  return rows.map(r => ({ id: r.id, teamId: r.team_id }));
}

export async function updateProjectContent(projectId, { name, updatedAt, groups }) {
  const update = d =>
    d.run(
      'UPDATE projects SET name = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
      name,
      updatedAt,
      String(projectId)
    );
  if (!Array.isArray(groups)) return (await update(db())).changes > 0;

  return transaction(async d => {
    if ((await update(d)).changes === 0) return false;
    await upsertGroupsAndTodos(d, String(projectId), groups);
    return true;
  });
}

export async function setProjectTeam(projectId, teamId, updatedAt) {
  const row = await db().get(
    'UPDATE projects SET team_id = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL RETURNING *',
    teamId,
    updatedAt,
    String(projectId)
  );
  return row ? mapProjectRow(row) : null;
}

function resolveDisplayName(row, { allowEmail = true } = {}) {
  if (!row) return null;
  const name = row.name || row.givenName || row.preferredUsername;
  if (name) return name;
  if (!allowEmail) return 'Unknown user';
  return row.email || row.id || null;
}

async function buildUserNameMap(userIds = [], options) {
  if (!Array.isArray(userIds) || userIds.length === 0) return new Map();

  const uniqueIds = [...new Set(userIds.filter(id => typeof id === 'string' && id.trim()))];
  if (!uniqueIds.length) return new Map();

  const rows = await db().all(
    `SELECT id, name, given_name AS "givenName", preferred_username AS "preferredUsername", email FROM users WHERE id ${IN_IDS}`,
    uniqueIds
  );

  const names = new Map(rows.map(row => [row.id, resolveDisplayName(row, options) || row.id]));

  for (const id of uniqueIds) if (!names.has(id)) names.set(id, id);

  return names;
}

export async function hydratePayloadWithUserNames(payload, { allowEmail = true } = {}) {
  if (payload === null) return payload;
  const actorIds = new Set();
  collectActorIds(payload, actorIds);
  const userNames = await buildUserNameMap([...actorIds], { allowEmail });
  return hydrateActorNames(payload, userNames);
}
