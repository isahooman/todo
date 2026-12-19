/* eslint-disable */
// i cant be bothered
import { Database } from 'bun:sqlite';
import { existsSync } from 'node:fs';
import { runMigrations } from './migrate.js';
import { LEGACY_SQLITE_FILE } from './config.js';
import { checkConnection, transaction, closeDb } from './services/db.js';
import { unescapeLegacyNotes } from '../shared/validation.js';

const TABLES = [
  {
    name: 'users',
    select: 'SELECT id, email, name, givenName, preferredUsername, picture, metadata, createdAt FROM users',
    cols: ['id', 'email', 'name', 'given_name', 'preferred_username', 'picture', 'metadata', 'created_at'],
    map: r => [r.id, r.email, r.name, r.givenName, r.preferredUsername, r.picture, r.metadata, r.createdAt],
    async resolve(d, rows, m) {
      const byId = new Set();
      const byEmail = new Map();
      for (const u of await d.all('SELECT id, email FROM users')) {
        byId.add(u.id);
        if (u.email) byEmail.set(u.email.toLowerCase(), u.id);
      }
      return rows.filter(r => {
        const email = r.email?.toLowerCase();
        const existing = byId.has(r.id) ? r.id : email ? byEmail.get(email) : undefined;
        if (existing) return m.user.set(r.id, existing) && false;
        byId.add(r.id);
        if (email) byEmail.set(email, r.id);
        return true;
      });
    },
  },
  {
    name: 'teams',
    select: 'SELECT id, name, scope, created_by, created_at FROM teams',
    cols: ['id', 'name', 'scope', 'created_by', 'created_at'],
    map: (r, m) => [r.id, r.name, r.scope, m.user.get(r.created_by) ?? r.created_by, r.created_at],
    async resolve(d, rows, m) {
      const ids = new Set((await d.all('SELECT id FROM teams')).map(t => t.id));
      const personal = new Map(
        (await d.all("SELECT id, created_by FROM teams WHERE scope = 'user'")).map(t => [t.created_by, t.id])
      );
      return rows.filter(r => {
        const creator = m.user.get(r.created_by) ?? r.created_by;
        const existing =
          r.scope === 'user' && personal.has(creator) ? personal.get(creator) : ids.has(r.id) ? r.id : null;
        if (existing) return m.team.set(r.id, existing) && false;
        ids.add(r.id);
        if (r.scope === 'user') personal.set(creator, r.id);
        return true;
      });
    },
  },
  {
    name: 'team_members',
    select: 'SELECT team_id, user_id, role, joined_at FROM team_members',
    cols: ['team_id', 'user_id', 'role', 'joined_at'],
    map: (r, m) => [m.team.get(r.team_id) ?? r.team_id, m.user.get(r.user_id) ?? r.user_id, r.role, r.joined_at],
  },
  {
    name: 'team_invites',
    select: 'SELECT id, team_id, email, invited_by, created_at, status FROM team_invites',
    cols: ['id', 'team_id', 'email', 'invited_by', 'created_at', 'status'],
    map: (r, m) => [
      r.id,
      m.team.get(r.team_id) ?? r.team_id,
      r.email,
      m.user.get(r.invited_by) ?? r.invited_by,
      r.created_at,
      r.status,
    ],
  },
  {
    name: 'projects',
    key: 'id',
    select:
      'SELECT id, owner, name, created_at, updated_at, restored_at, deleted_at, deleted_by, team_id FROM projects',
    cols: ['id', 'owner', 'name', 'created_at', 'updated_at', 'restored_at', 'deleted_at', 'deleted_by', 'team_id'],
    map: (r, m) => [
      r.id,
      m.user.get(r.owner) ?? r.owner,
      r.name,
      r.created_at,
      r.updated_at,
      r.restored_at,
      r.deleted_at,
      m.user.get(r.deleted_by) ?? r.deleted_by,
      m.team.get(r.team_id) ?? r.team_id,
    ],
  },
  {
    name: 'groups',
    key: 'id',
    select: 'SELECT id, project_id, name, created_by, created_at, sort_order FROM groups',
    cols: ['id', 'project_id', 'name', 'created_by', 'created_at', 'sort_order'],
    map: (r, m) => [r.id, r.project_id, r.name, m.user.get(r.created_by) ?? r.created_by, r.created_at, r.sort_order],
  },
  {
    name: 'todos',
    key: 'id',
    select:
      'SELECT id, group_id, name, notes, priority, progress, created_by, created_at, status_changed_at, updated_by, updated_at, sort_order FROM todos',
    cols: [
      'id',
      'group_id',
      'name',
      'notes',
      'priority',
      'progress',
      'created_by',
      'created_at',
      'status_changed_at',
      'updated_by',
      'updated_at',
      'sort_order',
    ],
    map: (r, m) => [
      r.id,
      r.group_id,
      r.name,
      unescapeLegacyNotes(r.notes),
      r.priority,
      r.progress,
      m.user.get(r.created_by) ?? r.created_by,
      r.created_at,
      r.status_changed_at,
      m.user.get(r.updated_by) ?? r.updated_by,
      r.updated_at,
      r.sort_order,
    ],
  },
  {
    name: 'project_views',
    key: 'token',
    select: 'SELECT token, projectId, createdBy, createdAt, expiresAt, maxUses, useCount FROM project_views',
    cols: ['token', 'project_id', 'created_by', 'created_at', 'expires_at', 'max_uses', 'use_count'],
    map: (r, m) => [
      r.token,
      r.projectId,
      m.user.get(r.createdBy) ?? r.createdBy,
      r.createdAt,
      fromMs(r.expiresAt),
      r.maxUses,
      r.useCount,
    ],
  },
  {
    name: 'sessions',
    select: 'SELECT token, userId, expiresAt FROM sessions',
    cols: ['token', 'user_id', 'expires_at'],
    map: (r, m) => [r.token, m.user.get(r.userId) ?? r.userId, fromMs(r.expiresAt)],
  },
];

const fromMs = ms => (ms === null || ms === undefined ? null : new Date(Number(ms)).toISOString());

const CHUNK_ROWS = 500;

const blankTimestampsToNull = (cols, row) => row.map((v, i) => (v === '' && cols[i].endsWith('_at') ? null : v));

async function insertRows(d, { name, cols }, rows) {
  rows = rows.map(row => blankTimestampsToNull(cols, row));
  const perRow = cols.length;
  const maxRows = Math.min(CHUNK_ROWS, Math.floor(30000 / perRow));
  let inserted = 0;
  for (let i = 0; i < rows.length; i += maxRows) {
    const chunk = rows.slice(i, i + maxRows);
    const placeholders = chunk.map(() => `(${cols.map(() => '?').join(', ')})`).join(', ');
    const result = await d.run(
      `INSERT INTO ${name} (${cols.join(', ')}) VALUES ${placeholders} ON CONFLICT DO NOTHING`,
      ...chunk.flat()
    );
    inserted += result.changes;
  }
  return inserted;
}

async function countPresent(d, { name, key }, keys) {
  let found = 0;
  for (let i = 0; i < keys.length; i += 1000) {
    const chunk = keys.slice(i, i + 1000);
    const row = await d.get(
      `SELECT CAST(COUNT(*) AS INTEGER) AS n FROM ${name} WHERE ${key} IN (${chunk.map(() => '?').join(', ')})`,
      ...chunk
    );
    found += row.n;
  }
  return found;
}

export async function importSqlite(file = LEGACY_SQLITE_FILE, { replace = false, dryRun = false } = {}) {
  if (!existsSync(file)) throw new Error(`sqlite file not found: ${file}`);

  const sourceCounts = {};
  const sourceRows = {};
  const source = new Database(file, { readonly: true, strict: true });
  try {
    for (const t of TABLES) {
      sourceRows[t.name] = source.query(t.select).all();
      sourceCounts[t.name] = sourceRows[t.name].length;
    }
  } catch (error) {
    throw new Error(`sqlite schema is not current (${error.message}). Run the SQLite app/migrations first.`);
  } finally {
    source.close();
  }

  console.log(`[IMPORT] source ${file}:`, sourceCounts);

  await checkConnection();
  await runMigrations();

  try {
    await transaction(async d => {
      if (replace) {
        console.log('[IMPORT] --replace: truncating target tables');
        for (const t of [...TABLES].reverse()) await d.run(`DELETE FROM ${t.name}`);
      }

      const maps = { user: new Map(), team: new Map() };
      for (const t of TABLES) {
        const rows = t.resolve ? await t.resolve(d, sourceRows[t.name], maps) : sourceRows[t.name];
        const inserted = await insertRows(
          d,
          t,
          rows.map(r => t.map(r, maps))
        );
        console.log(`[IMPORT] ${t.name}: ${inserted} new, ${sourceCounts[t.name] - inserted} already present`);
      }

      const missing = [];
      for (const t of TABLES.filter(table => table.key)) {
        const keys = sourceRows[t.name].map(r => r[t.key]);
        const n = await countPresent(d, t, keys);
        if (n !== keys.length) missing.push(`${t.name}: sqlite=${keys.length} found=${n}`);
      }
      if (missing.length) throw new Error(`rows missing after import: ${missing.join('; ')}`);

      if (dryRun) throw new Error('DRY_RUN');
    });
  } catch (error) {
    if (error.message === 'DRY_RUN') return console.log('[IMPORT] dry run ok, rolled back');
    throw error;
  }
  console.log('[IMPORT] committed, projects/groups/todos verified');
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const flags = new Set(args.filter(a => a.startsWith('--')));
  try {
    await importSqlite(
      args.find(a => !a.startsWith('--')),
      {
        replace: flags.has('--replace'),
        dryRun: flags.has('--dry-run'),
      }
    );
  } catch (error) {
    console.error(`[IMPORT] failed: ${error.message}`);
    process.exitCode = 1;
  } finally {
    await closeDb();
  }
}
