import { Database } from 'bun:sqlite';
import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { SQLITE_PATH } from '../config.js';

let _db = null;

function conn() {
  if (!_db) {
    if (SQLITE_PATH !== ':memory:') mkdirSync(dirname(resolve(SQLITE_PATH)), { recursive: true });
    const database = new Database(SQLITE_PATH, { create: true, strict: true });
    database.exec(`
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            PRAGMA foreign_keys = ON;
            PRAGMA busy_timeout = 5000;
        `);
    _db = database;
  }
  return _db;
}

export function sql() {
  throw new Error('sql() is only available with Postgres');
}

export async function closeDb() {
  if (!_db) return;
  await queue;
  const database = _db;
  _db = null;
  database.exec('PRAGMA optimize');
  database.close();
}

export async function checkConnection() {
  const database = conn();
  database.exec('BEGIN IMMEDIATE; ROLLBACK');

  const tables = database
    .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all()
    .map(r => r.name);
  if (tables.length > 0 && !tables.includes('schema_migrations'))
    throw new Error(
      `${SQLITE_PATH} has tables but no migration history, so it is not a database this version created. ` +
        'Point SQLITE_PATH at a new file.'
    );

  const { version } = database.query('SELECT sqlite_version() AS version').get();
  console.log(`[STORAGE] sqlite opened path=${SQLITE_PATH} version=${version}`);
}

const ROW_LOCK_REGEX = /\s+FOR\s+(?:NO\s+KEY\s+)?UPDATE\s*$/i;
const textCache = new Map();
const prepare = text => {
  let out = textCache.get(text);
  if (out === undefined) {
    out = text.replace(ROW_LOCK_REGEX, '');
    textCache.set(text, out);
  }
  return conn().query(out);
};

const bindValue = value => {
  if (value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (value !== null && typeof value === 'object' && !ArrayBuffer.isView(value)) return JSON.stringify(value);
  return value;
};
const bind = params => params.map(bindValue);

const txContext = new AsyncLocalStorage();
let queue = Promise.resolve();

function exclusive(fn) {
  const result = queue.then(fn);
  queue = result.then(
    () => undefined,
    () => undefined
  );
  return result;
}

const statement = fn => (txContext.getStore() === undefined ? exclusive(fn) : Promise.resolve().then(fn));

const executor = {
  all: (text, ...params) => statement(() => prepare(text).all(...bind(params))),
  get: (text, ...params) => statement(() => prepare(text).get(...bind(params)) ?? null),
  run: (text, ...params) => statement(() => ({ changes: prepare(text).run(...bind(params)).changes })),
  exec: text =>
    statement(() => {
      conn().exec(text);
    }),
};

export const db = () => executor;

export const UNIQUE_VIOLATION = '23505';
export const FOREIGN_KEY_VIOLATION = '23503';

const SQLITE_CODES = {
  [UNIQUE_VIOLATION]: new Set(['SQLITE_CONSTRAINT_UNIQUE', 'SQLITE_CONSTRAINT_PRIMARYKEY']),
  [FOREIGN_KEY_VIOLATION]: new Set(['SQLITE_CONSTRAINT_FOREIGNKEY']),
};
export const isPgError = (err, code) => SQLITE_CODES[code]?.has(err?.code) ?? false;

const rollback = database => {
  try {
    database.exec('ROLLBACK');
  } catch {}
};

export function transaction(fn) {
  const depth = txContext.getStore();
  if (depth !== undefined) return savepoint(depth + 1, fn);

  return exclusive(() =>
    txContext.run(0, async () => {
      const database = conn();
      database.exec('BEGIN IMMEDIATE');
      try {
        const result = await fn(executor);
        database.exec('COMMIT');
        return result;
      } catch (err) {
        rollback(database);
        throw err;
      }
    })
  );
}

function savepoint(depth, fn) {
  return txContext.run(depth, async () => {
    const database = conn();
    const name = `sp_${depth}`;
    database.exec(`SAVEPOINT ${name}`);
    try {
      const result = await fn(executor);
      database.exec(`RELEASE ${name}`);
      return result;
    } catch (err) {
      database.exec(`ROLLBACK TO ${name}; RELEASE ${name}`);
      throw err;
    }
  });
}

export async function withAdvisoryLock(_key, fn) {
  await fn();
  return true;
}

export async function migrationTransaction(migration, fn) {
  if (migration?.foreignKeys !== false) return transaction(fn);

  await executor.exec('PRAGMA foreign_keys = OFF');
  try {
    return await transaction(async d => {
      const result = await fn(d);
      const broken = await d.all('PRAGMA foreign_key_check');
      if (broken.length > 0) throw new Error(`broken foreign keys: ${JSON.stringify(broken.slice(0, 5))}`);
      return result;
    });
  } finally {
    await executor.exec('PRAGMA foreign_keys = ON');
  }
}

export const IN_IDS = 'IN (SELECT value FROM json_each(?))';

export const jsonRows = columns =>
  `(SELECT ${Object.keys(columns)
    .map(name => `json_extract(j.value, '$.${name}') AS ${name}`)
    .join(', ')} FROM json_each(?) AS j) AS x`;
