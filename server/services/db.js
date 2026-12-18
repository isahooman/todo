import { DB_TYPE } from '../config.js';
import * as postgres from './db-postgres.js';
import * as sqlite from './db-sqlite.js';

const DRIVERS = { postgres, sqlite };
const driver = DRIVERS[DB_TYPE];

export { DB_TYPE };

export async function checkConnection() {
  await driver.checkConnection();
}

export const {
  db,
  transaction,
  closeDb,
  sql,
  withAdvisoryLock,
  migrationTransaction,
  isPgError,
  UNIQUE_VIOLATION,
  FOREIGN_KEY_VIOLATION,
  IN_IDS,
  jsonRows,
} = driver;
