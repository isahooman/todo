import { existsSync, renameSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { LEGACY_SQLITE_FILE } from './config.js';
import { importSqlite } from './import-sqlite.js';

const PROMPT_TIMEOUT_MS = 15_000;

// Wraps text in cyan to stand out
const cyan = text => (process.stdout.isTTY && !process.env.NO_COLOR ? `\x1b[36m${text}\x1b[0m` : text);

/**
 * Prompt the user to import any found legacy db
 * @param {string} [file] Path to the legacy database.
 * @returns {Promise<void>} Resolves when finished.
 * @author isahooman
 */
export async function offerLegacyImport(file = LEGACY_SQLITE_FILE) {
  if (!existsSync(file)) return;

  const lines = [`Existing SQLite database found: ${file}`, 'It can be imported into the current database.'];
  const bar = '═'.repeat(Math.max(...lines.map(l => l.length)) + 4);
  console.log(cyan(['', bar, ...lines.map(l => `  ${l}`), bar, ''].join('\n')));

  // / skip the prompt if no terminal is attached
  if (!process.stdin.isTTY) {
    console.log(cyan('[IMPORT] no terminal to ask on; run `bun run import:sqlite` to import it'));
    return;
  }

  // Ask if the user wants to import the legacy database, defaults to no after a timeout
  let answer = '';
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    answer = await rl.question(
      cyan(`Import it now? [y/N] (continuing without import in ${PROMPT_TIMEOUT_MS / 1000}s) `),
      {
        signal: AbortSignal.timeout(PROMPT_TIMEOUT_MS),
      }
    );
  } catch {
    console.log('\n[IMPORT] no answer, continuing without import');
  } finally {
    rl.close();
  }
  if (!/^y(es)?$/i.test(answer.trim())) return;

  try {
    await importSqlite(file);
    // Add a .bak suffix to db files to avoid importing them again.
    for (const suffix of ['', '-wal', '-shm'])
      if (existsSync(file + suffix)) renameSync(file + suffix, `${file + suffix}.bak`);
    console.log(cyan(`[IMPORT] done, renamed ${file} to ${file}.bak`));
  } catch (error) {
    console.error(`[IMPORT] failed, continuing without import: ${error.message}`);
  }
}
