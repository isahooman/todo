import { SQL } from 'bun';
import { DATABASE_URL, DB_POOL_MAX } from '../config.js';

let _sql;

export function sql() {
  if (!_sql) {
    if (!DATABASE_URL) throw new Error('DATABASE_URL is not set');
    _sql = new SQL(DATABASE_URL, { max: DB_POOL_MAX, idleTimeout: 30, connectionTimeout: 10 });
  }
  return _sql;
}

export async function closeDb() {
  if (!_sql) return;
  const client = _sql;
  _sql = null;
  await client.close();
}

export async function checkConnection() {
  if (!DATABASE_URL) throw new Error('DATABASE_URL is not set');
  const row = await db().get('SELECT current_database() AS name');
  console.log(`[STORAGE] postgres connected database=${row.name}`);
}

const PLACEHOLDER_REGEX = /'(?:[^']|'')*'|"(?:[^"]|"")*"|\?/g;
const pgTextCache = new Map();
const toPg = text => {
  let out = pgTextCache.get(text);
  if (out === undefined) {
    let n = 0;
    out = text.replace(PLACEHOLDER_REGEX, m => (m === '?' ? `$${++n}` : m));
    pgTextCache.set(text, out);
  }
  return out;
};

function normalizeRow(row) {
  for (const key in row) if (row[key] instanceof Date) row[key] = row[key].toISOString();

  return row;
}

function executor(client) {
  const exec = (text, params) => client.unsafe(toPg(text), params);
  return {
    all: async (text, ...params) => Array.from(await exec(text, params), normalizeRow),
    get: async (text, ...params) => {
      const row = (await exec(text, params))[0];
      return row ? normalizeRow(row) : null;
    },
    run: async (text, ...params) => ({ changes: (await exec(text, params)).count ?? 0 }),
    exec: text => client.unsafe(text),
  };
}

export const db = () => executor({ unsafe: (text, params) => sql().unsafe(text, params) });

export const UNIQUE_VIOLATION = '23505';
export const FOREIGN_KEY_VIOLATION = '23503';
const SERIALIZATION_FAILURE = '40001';
const DEADLOCK_DETECTED = '40P01';

export const isPgError = (err, code) => String(err?.errno) === code;

const TRANSACTION_ATTEMPTS = 3;

export async function transaction(fn) {
  for (let attempt = 1; ; attempt++)
    try {
      return await sql().begin(tx => fn(executor(tx)));
    } catch (err) {
      const retryable = isPgError(err, DEADLOCK_DETECTED) || isPgError(err, SERIALIZATION_FAILURE);
      if (!retryable || attempt >= TRANSACTION_ATTEMPTS) throw err;
    }
}

export async function withAdvisoryLock(key, fn) {
  const conn = await sql().reserve();
  try {
    const [{ locked }] = await conn.unsafe('SELECT pg_try_advisory_lock($1) AS locked', [key]);
    if (!locked) return false;
    try {
      await fn();
    } finally {
      await conn.unsafe('SELECT pg_advisory_unlock($1)', [key]);
    }
    return true;
  } finally {
    conn.release();
  }
}

const MIGRATION_LOCK_KEY = 727001;

export function migrationTransaction(_migration, fn) {
  return transaction(async d => {
    await d.get(`SELECT pg_advisory_xact_lock(${MIGRATION_LOCK_KEY})`);
    return fn(d);
  });
}

export const IN_IDS = 'IN (SELECT jsonb_array_elements_text(?::jsonb))';

export const jsonRows = columns =>
  `jsonb_to_recordset(?::jsonb) AS x(${Object.entries(columns)
    .map(([name, type]) => `${name} ${type}`)
    .join(', ')})`;
