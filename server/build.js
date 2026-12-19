import fsp from 'node:fs/promises';
import path from 'node:path';
import { AUTO_BUILD } from './config.js';

const ROOT = process.cwd();
const CLIENT = path.join(ROOT, 'client');
const SHARED = path.join(ROOT, 'shared');
const CANARY = path.join(ROOT, 'dist-canary');
const LIVE = path.join(ROOT, 'dist');
const VERSION = 'client_version.json';
const WORKER = 'sw.js';
const MIN_COMPRESS_SIZE = 256;
const HASH_SKIP = new Set(['node_modules', '.git']);

/**
 * Bun plugin that resolves `/shared/...` imports.
 * @type {object}
 * @author isahooman
 */
const sharedImports = {
  name: 'shared-imports',
  setup(builder) {
    builder.onResolve({ filter: /^\/shared\// }, args => ({
      path: path.join(SHARED, args.path.slice('/shared/'.length)),
    }));
  },
};

let live = { version: null, builtAt: null, files: [] };
let building = false;

const file = target => Bun.file(target);
const remove = target => fsp.rm(target, { recursive: true, force: true });
const short = version => version?.slice(0, 12) ?? 'none';

/**
 * Lists files in a directory.
 * @param {string} dir Directory to scan.
 * @param {Function} [keep] Filter for relative paths.
 * @returns {Promise<string[]>} Relative file paths.
 * @author isahooman
 */
async function listFiles(dir, keep = () => true) {
  const files = [];
  for await (const rel of new Bun.Glob('**/*').scan({ cwd: dir, dot: true, onlyFiles: true }))
    if (keep(rel)) files.push(rel);

  return files;
}

/**
 * Lists built files as URL paths, skipping maps and Brotli copies.
 * @param {string} dir Build output directory.
 * @returns {Promise<string[]>} Sorted URL paths.
 * @author isahooman
 */
async function listBuildFiles(dir) {
  const skip = rel => rel.endsWith('.br') || rel.endsWith('.map') || rel === WORKER || rel === VERSION;
  return (await listFiles(dir, rel => !skip(rel))).map(rel => '/' + rel.replaceAll('\\', '/')).sort();
}

/**
 * Throws if a path is inside the read-only client directory.
 * @param {string} target Path to check.
 * @param {string} label Name used in the error message.
 * @author isahooman
 */
function assertOutsideClient(target, label) {
  const resolved = path.resolve(target);
  if (resolved === CLIENT || resolved.startsWith(`${CLIENT}${path.sep}`))
    throw new Error(`[BUILD] Blocked ${label} inside read-only /client: ${resolved}`);
}

/**
 * Compresses data.
 * @param {Uint8Array|string} data Data to compress.
 * @param {string} [format] Compression format.
 * @returns {Promise<Uint8Array>} Compressed bytes.
 * @author isahooman
 */
async function compress(data, format = 'brotli') {
  const bytes = await Bun.readableStreamToBytes(new Response(data).body.pipeThrough(new CompressionStream(format)));
  return bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
}

/**
 * Formats a compression summary.
 * @param {object} stats Totals from compressOutputs.
 * @param {number} stats.files Files compressed.
 * @param {number} stats.rawBytes Uncompressed bytes.
 * @param {number} stats.brBytes Brotli bytes.
 * @returns {string} Summary line.
 * @author isahooman
 */
function compressionStats({ files, rawBytes, brBytes }) {
  const pct = rawBytes ? Math.round((1 - brBytes / rawBytes) * 100) : 0;
  return `compressed ${files} files: ${rawBytes}B raw -> ${brBytes}B Brotli (-${pct}%)`;
}

/**
 * Writes Brotli copies of the files in a directory.
 * @param {string} dir Directory to compress.
 * @returns {Promise<object>} Compression totals.
 * @author isahooman
 */
async function compressOutputs(dir) {
  const stats = { files: 0, rawBytes: 0, brBytes: 0 };
  const files = await listFiles(dir, rel => !rel.endsWith('.br'));

  await Promise.all(
    files.map(async rel => {
      const full = path.join(dir, rel);
      const data = await file(full).bytes();
      if (data.length < MIN_COMPRESS_SIZE) return;

      const br = await compress(data);
      if (br.length >= data.length) return;

      await Bun.write(`${full}.br`, br);
      stats.files++;
      stats.rawBytes += data.length;
      stats.brBytes += br.length;
    })
  );

  return stats;
}

/**
 * Checks a settled Bun.build result.
 * Throws if the build failed, or warned in strict mode.
 * @param {PromiseSettledResult} result Settled Bun.build promise.
 * @param {string} label Build name used in errors.
 * @param {boolean} strict Treat warnings as errors.
 * @returns {object} The build output.
 * @author isahooman
 */
function checkBuild(result, label, strict) {
  if (result.status === 'rejected') {
    const err = result.reason;
    const details = err?.errors?.length
      ? err.errors.map(e => e.message ?? String(e)).join('\n')
      : (err?.message ?? String(err));
    throw new Error(`${label} build failed:\n${details}`);
  }

  const output = result.value;
  if (!output.success) throw new Error(`${label} build failed:\n${output.logs.map(l => l.message).join('\n')}`);

  if (strict) {
    const warnings = output.logs.filter(l => l.level === 'warning');
    if (warnings.length) throw new Error(`[strict] ${label} warnings:\n${warnings.map(l => l.message).join('\n')}`);
  }

  return output;
}

/**
 * Builds the client into an output directory.
 * @param {object} [options] Build options.
 * @param {boolean} [options.minify] Minify and Brotli-compress the output.
 * @param {string} [options.outDir] Output directory outside /client.
 * @param {boolean} [options.strictBuild] Fail on warnings.
 * @param {string|null} [options.version] Version embedded in the bundle.
 * @returns {Promise<object>} The JS and CSS references, compression stats, and built files.
 * @author isahooman
 */
export async function build({ minify = true, outDir = LIVE, strictBuild = false, version = null } = {}) {
  assertOutsideClient(outDir, 'build output dir');

  const pkg = await file(path.join(ROOT, 'package.json')).json();
  const define = {
    'import.meta.env': JSON.stringify({
      APP_TITLE: pkg.title || pkg.name || '',
      APP_VERSION: pkg.version || '',
      APP_BUILD_DATE: new Date().toISOString(),
      OIDC_ACCOUNT_URL: process.env.OIDC_ACCOUNT_URL || '',
      CLIENT_VERSION: version || '',
    }),
  };

  // Empty the output directory before building
  await remove(outDir);

  const [js, css] = await Promise.allSettled([
    Bun.build({
      entrypoints: [path.join(CLIENT, 'scripts/app.js')],
      outdir: outDir,
      minify,
      target: 'browser',
      define,
      plugins: [sharedImports],
      sourcemap: minify ? 'none' : 'linked',
      naming: { entry: 'assets/app-[hash].[ext]', chunk: 'assets/chunk-[hash].[ext]' },
    }),
    Bun.build({
      entrypoints: [path.join(CLIENT, 'styles/styles.css'), path.join(CLIENT, 'styles/markdown.css')],
      outdir: outDir,
      minify,
      naming: { entry: 'assets/[name]-[hash].[ext]', asset: 'assets/[name]-[hash].[ext]' },
    }),
  ]);

  const jsBuild = checkBuild(js, 'JS', strictBuild);
  const cssBuild = checkBuild(css, 'CSS', strictBuild);

  const jsOutput = jsBuild.outputs.find(o => o.path.endsWith('.js'));
  const cssOutput = cssBuild.outputs.find(o => o.path.endsWith('.css') && path.basename(o.path).startsWith('styles-'));
  const markdownOutput = cssBuild.outputs.find(
    o => o.path.endsWith('.css') && path.basename(o.path).startsWith('markdown-')
  );

  if (!jsOutput || !cssOutput || !markdownOutput) throw new Error('Missing expected build outputs');

  const ref = output => '/' + path.relative(outDir, output.path).replaceAll('\\', '/');
  const jsRef = ref(jsOutput);
  const cssRef = ref(cssOutput);
  const markdownCssRef = ref(markdownOutput);

  let html = await file(path.join(CLIENT, 'index.html')).text();

  html = html
    .replace(
      /<script\s+type="module"\s+src="\/scripts\/app\.js">\s*<\/script>/i,
      `<script type="module" src="${jsRef}"></script>`
    )
    .replace(
      /<link\s+rel="stylesheet"\s+href="\/styles\/styles\.css"\s*\/?>/i,
      `<link rel="stylesheet" href="${cssRef}">`
    )
    .replace(
      /<link\s+rel="stylesheet"\s+href="\/styles\/markdown\.css"\s*\/?>/i,
      `<link rel="stylesheet" href="${markdownCssRef}">`
    );

  if (minify)
    html = html
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/>\s+</g, '><')
      .trim();

  await Bun.write(path.join(outDir, 'index.html'), html);
  await Bun.write(path.join(outDir, WORKER), file(path.join(CLIENT, WORKER)));

  const compression = minify ? await compressOutputs(outDir) : null;
  return { jsRef, cssRef, compression, files: await listBuildFiles(outDir) };
}

/**
 * Hashes the client, shared sources and this script.
 * @returns {Promise<string>} SHA-256 hex digest.
 * @author isahooman
 */
async function hashClient() {
  const hash = new Bun.CryptoHasher('sha256');
  const skipped = rel =>
    path
      .normalize(rel)
      .split(path.sep)
      .some(x => HASH_SKIP.has(x));
  for (const [label, dir] of [
    ['client', CLIENT],
    ['shared', SHARED],
  ]) {
    const files = await listFiles(dir, rel => !skipped(rel));
    for (const rel of files.sort()) {
      hash.update(`${label}/${rel}`);
      hash.update(await file(path.join(dir, rel)).bytes());
    }
  }

  hash.update('server/build.js');
  hash.update(await file(path.join(ROOT, 'server/build.js')).bytes());

  return hash.digest('hex');
}

/**
 * Reads the version file from a build directory.
 * @param {string} dir Build directory.
 * @returns {Promise<object|null>} Version info, or null if missing.
 * @author isahooman
 */
async function getVersion(dir) {
  try {
    return await file(path.join(dir, VERSION)).json();
  } catch {
    return null;
  }
}

/**
 * Reads version info for the live build.
 * @returns {Promise<object>} The version, builtAt and files.
 * @author isahooman
 */
async function readLive() {
  const info = await getVersion(LIVE);
  return {
    version: info?.version ?? null,
    builtAt: info?.builtAt ?? null,
    files: Array.isArray(info?.files) ? info.files : [],
  };
}

/**
 * Writes the version file into a build directory.
 * @param {string} dir Build directory.
 * @param {string} version Source hash.
 * @param {string} builtAt ISO timestamp.
 * @param {string[]} files Built URL paths.
 * @returns {Promise<void>} Resolves when finished.
 * @author isahooman
 */
async function writeVersion(dir, version, builtAt, files) {
  await Bun.write(path.join(dir, VERSION), JSON.stringify({ version, builtAt, files }, null, 2));
}

/**
 * Throws if the canary build is missing required files.
 * @returns {Promise<void>} Resolves when finished.
 * @author isahooman
 */
async function assertCanaryComplete() {
  for (const name of ['index.html', VERSION])
    if (!(await file(path.join(CANARY, name)).exists()))
      throw new Error(`canary is missing ${name} — refusing to promote`);
}

/**
 * Moves the canary build into the live directory, rolling back on failure.
 * @returns {Promise<void>} Resolves when finished.
 * @author isahooman
 */
export async function promoteCanaryClient() {
  assertOutsideClient(CANARY, 'canary source');
  assertOutsideClient(LIVE, 'live destination');

  const previous = path.join(ROOT, 'dist-prev');
  assertOutsideClient(previous, 'promotion backup');

  await remove(previous);

  // Keep the old build until the new build is promoted successfully.
  let moved = false;
  try {
    await fsp.rename(LIVE, previous);
    moved = true;
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }

  try {
    await fsp.rename(CANARY, LIVE);
  } catch (err) {
    if (moved)
      try {
        await fsp.rename(previous, LIVE);
      } catch (rollback) {
        console.error(
          `[BUILD] promotion rollback failed, previous client left at ${previous}:`,
          rollback.message ?? rollback
        );
      }

    throw err;
  }

  await remove(previous).catch(() => undefined);
}

/**
 * Builds the client into the canary directory, and promotes it if successful.
 * @returns {Promise<void>} Resolves when finished.
 * @author isahooman
 */
export async function buildCanaryClient() {
  if (building) return;
  assertOutsideClient(CANARY, 'canary output dir');
  building = true;

  try {
    let hash;
    try {
      hash = await hashClient();
      console.log(`[BUILD] client hash=${short(hash)}`);
    } catch (err) {
      console.error('[BUILD] failed to hash client source:', err.message ?? err);
      return;
    }

    // Skip the build when the sources match the live version.
    live = await readLive();
    if (hash === live.version) return;

    console.log('[BUILD] source changed — starting build pipeline');
    const { compression, files } = await build({ minify: true, outDir: CANARY, strictBuild: true, version: hash });

    const builtAt = new Date().toISOString();
    await writeVersion(CANARY, hash, builtAt, files);
    await assertCanaryComplete();
    await promoteCanaryClient();

    live = { version: hash, builtAt, files };
    console.log(`[BUILD] promoted hash=${short(hash)} builtAt=${builtAt}`);
    if (compression) console.log(`[BUILD]   ${compressionStats(compression)}`);
  } catch (err) {
    console.error('[BUILD] pipeline error:', err.message ?? err);
    await remove(CANARY).catch(() => undefined);
  } finally {
    building = false;
  }
}

/**
 * Loads live version info and runs the auto-build if enabled.
 * @returns {Promise<void>} Resolves when finished.
 * @author isahooman
 */
export async function ensureClientBuilt() {
  live = await readLive();

  console.log(`[BUILD] auto-build=${AUTO_BUILD ? 'enabled' : 'disabled'} live-version=${short(live.version)}`);

  if (AUTO_BUILD) await buildCanaryClient();
}

/**
 * Gets the live client version info.
 * @returns {Promise<object>} Copy of the version, builtAt and files.
 * @author isahooman
 */
export async function getClientVersion() {
  if (!live.version) live = await readLive();
  return { ...live };
}

/**
 * Responds with the live client version.
 * @returns {Promise<Response>} JSON response, or a 500 on error.
 * @author isahooman
 */
export async function handleClientVersion() {
  try {
    const { version, builtAt, files } = await getClientVersion();
    return Response.json({ version: version || null, builtAt: builtAt || null, files: files ?? [] });
  } catch (error) {
    console.error('[BUILD] client version unavailable:', error);
    return Response.json({ error: 'Client version unavailable' }, { status: 500 });
  }
}

if (import.meta.main) {
  const outDir = process.env.BUILD_OUT_DIR ? path.resolve(ROOT, process.env.BUILD_OUT_DIR) : LIVE;
  const strictBuild = process.env.STRICT_BUILD === '1';
  const minify = process.env.NODE_ENV !== 'development';

  try {
    const version = await hashClient();
    const { jsRef, cssRef, compression, files } = await build({ minify, outDir, strictBuild, version });
    await writeVersion(outDir, version, new Date().toISOString(), files);
    console.log(`[BUILD]   JS:  ${jsRef}`);
    console.log(`[BUILD]   CSS: ${cssRef}`);
    if (compression) console.log(`[BUILD]   ${compressionStats(compression)}`);
  } catch (err) {
    console.error('[BUILD] error:', err.message ?? err);
    process.exit(1);
  }
}
