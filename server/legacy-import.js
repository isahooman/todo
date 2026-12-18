import { existsSync, renameSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { LEGACY_SQLITE_FILE } from './config.js';
import { importSqlite } from './import-sqlite.js';

const PROMPT_TIMEOUT_MS = 15_000;
const color = process.stdout.isTTY && !process.env.NO_COLOR;
const cyan = text => (color ? `\x1b[36m${text}\x1b[0m` : text);

function banner(lines) {
  const width = Math.max(...lines.map(l => l.length)) + 4;
  const bar = '═'.repeat(width);
  console.log(cyan(['', bar, ...lines.map(l => `  ${l}`), bar, ''].join('\n')));
}

async function askYesNo(question) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question(cyan(question), { signal: AbortSignal.timeout(PROMPT_TIMEOUT_MS) });
    return /^y(es)?$/i.test(answer.trim());
  } catch {
    console.log('\n[IMPORT] no answer, continuing without import');
    return false;
  } finally {
    rl.close();
  }
}

function markImported(file) {
  for (const suffix of ['', '-wal', '-shm'])
    if (existsSync(file + suffix)) renameSync(file + suffix, `${file + suffix}.bak`);
}

export async function offerLegacyImport(file = LEGACY_SQLITE_FILE) {
  if (!existsSync(file)) return;

  banner([`Existing SQLite database found: ${file}`, 'It can be imported into the current database.']);

  if (!process.stdin.isTTY) {
    console.log(cyan('[IMPORT] no terminal to ask on; run `bun run import:sqlite` to import it'));
    return;
  }
  if (!(await askYesNo(`Import it now? [y/N] (continuing without in ${PROMPT_TIMEOUT_MS / 1000}s) `))) return;

  try {
    await importSqlite(file);
    markImported(file);
    console.log(cyan(`[IMPORT] done, renamed ${file} to ${file}.bak`));
  } catch (error) {
    console.error(`[IMPORT] failed, continuing without import: ${error.message}`);
  }
}
