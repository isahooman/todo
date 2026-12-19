import { DB_TYPE, db, checkConnection, migrationTransaction, closeDb } from './services/db.js';
import { MIGRATIONS as POSTGRES_MIGRATIONS } from './migrations/postgres.js';
import { MIGRATIONS as SQLITE_MIGRATIONS } from './migrations/sqlite.js';

const MIGRATIONS = { postgres: POSTGRES_MIGRATIONS, sqlite: SQLITE_MIGRATIONS }[DB_TYPE] ?? [];

/**
 * Applies pending migrations to the database.
 * @returns {Promise<void>} Resolves when finished.
 * @author isahooman
 */
export async function runMigrations() {
  await migrationTransaction(null, d =>
    d.exec(`
            CREATE TABLE IF NOT EXISTS schema_migrations (
                id          TEXT PRIMARY KEY,
                applied_at  TEXT NOT NULL
            )
        `)
  );

  // Check for unknown migrations
  const known = new Set(MIGRATIONS.map(m => m.id));
  const unknown = (await db().all('SELECT id FROM schema_migrations ORDER BY id'))
    .map(r => r.id)
    .filter(id => !known.has(id));
  if (unknown.length > 0)
    throw new Error(
      `the ${DB_TYPE} database has migrations this version doesn't know (${unknown.slice(0, 3).join(', ')}` +
        `${unknown.length > 3 ? ', ...' : ''}). It was made by a newer version or a different schema.`
    );

  // Skip migrations already recorded
  let count = 0;
  for (const migration of MIGRATIONS) {
    const { id, description, up } = migration;
    await migrationTransaction(migration, async d => {
      if (await d.get('SELECT 1 AS ok FROM schema_migrations WHERE id = ?', id)) return;

      console.log(`[MIGRATE] ${id}: ${description}`);
      await up(d);
      await d.run('INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)', id, new Date().toISOString());
      console.log(`[MIGRATE] applied ${id}`);
      count++;
    });
  }

  if (count > 0) console.log(`[MIGRATE] ${count} migration(s) applied (${DB_TYPE})`);
}

if (import.meta.main)
  try {
    await checkConnection();
    await runMigrations();
    console.log('[MIGRATE] done');
  } catch (error) {
    console.error(`[MIGRATE] failed: ${error.message}`);
    process.exitCode = 1;
  } finally {
    await closeDb();
  }
