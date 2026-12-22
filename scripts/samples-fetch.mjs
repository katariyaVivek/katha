// Downloads five public-domain Project Gutenberg EPUB 3 sample novels into .samples/.
// Samples are listed in scripts/samples.json. Never commit .samples/.
// Uses Node 22 built-in modules only.
import { createHash, randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DEFAULT_MANIFEST_PATH = fileURLToPath(new URL('./samples.json', import.meta.url));
export const DEFAULT_SAMPLES_DIR = '.samples';
export const EPUB_ZIP_MAGIC = Object.freeze([0x50, 0x4b, 0x03, 0x04]);

const ALLOWED_HOST = 'www.gutenberg.org';
const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const SAFE_FILENAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.epub$/;
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

function isPlainObject(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function isValidEpubMagic(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < EPUB_ZIP_MAGIC.length) {
    return false;
  }
  for (let i = 0; i < EPUB_ZIP_MAGIC.length; i += 1) {
    if (bytes[i] !== EPUB_ZIP_MAGIC[i]) {
      return false;
    }
  }
  return true;
}

export function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function validateSafeId(id, source) {
  if (
    typeof id !== 'string' ||
    id.length === 0 ||
    id === '.' ||
    id === '..' ||
    id.includes('..') ||
    id.includes('/') ||
    id.includes('\\') ||
    CONTROL_CHAR_RE.test(id) ||
    !SAFE_ID_RE.test(id)
  ) {
    throw new Error(
      `${source}: invalid sample id ${JSON.stringify(id)} (must match ${SAFE_ID_RE} without "..", slashes, or control characters)`,
    );
  }
}

function validateSafeFilename(filename, id, source) {
  if (
    typeof filename !== 'string' ||
    filename.length === 0 ||
    filename.includes('..') ||
    filename.includes('/') ||
    filename.includes('\\') ||
    CONTROL_CHAR_RE.test(filename) ||
    !SAFE_FILENAME_RE.test(filename)
  ) {
    throw new Error(
      `${source}: sample "${id}" has an invalid filename ${JSON.stringify(filename)} (must be a safe .epub filename without path separators or "..")`,
    );
  }
}

function validateNonEmptyText(value, field, id, source) {
  if (
    typeof value !== 'string' ||
    value.trim().length === 0 ||
    CONTROL_CHAR_RE.test(value)
  ) {
    throw new Error(`${source}: sample "${id}" must have a non-empty "${field}" string`);
  }
}

function validateSampleUrl(url, id, source) {
  if (typeof url !== 'string' || url.length === 0 || url.trim() !== url || CONTROL_CHAR_RE.test(url)) {
    throw new Error(`${source}: sample "${id}" has an invalid "url" value`);
  }
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`${source}: sample "${id}" has a malformed "url" value`);
  }
  if (
    parsed.protocol !== 'https:' ||
    parsed.hostname !== ALLOWED_HOST ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    !parsed.pathname.startsWith('/ebooks/')
  ) {
    throw new Error(
      `${source}: sample "${id}" must use an https://${ALLOWED_HOST}/ebooks/... URL`,
    );
  }
}

export function validateSampleEntry(entry, source = 'scripts/samples.json') {
  if (!isPlainObject(entry)) {
    throw new Error(`${source}: each sample entry must be a plain object`);
  }
  validateSafeId(entry.id, source);
  const { id } = entry;

  if (typeof entry.gutenbergId !== 'number' || !Number.isInteger(entry.gutenbergId) || entry.gutenbergId <= 0) {
    throw new Error(`${source}: sample "${id}" must have a positive integer "gutenbergId"`);
  }
  validateNonEmptyText(entry.title, 'title', id, source);
  validateNonEmptyText(entry.author, 'author', id, source);
  validateSafeFilename(entry.filename, id, source);
  validateSampleUrl(entry.url, id, source);

  return {
    id,
    gutenbergId: entry.gutenbergId,
    title: entry.title,
    author: entry.author,
    filename: entry.filename,
    url: entry.url,
  };
}

export function validateSamplesManifest(manifest, { source = 'scripts/samples.json' } = {}) {
  if (!Array.isArray(manifest)) {
    throw new Error(`${source}: expected a JSON array of sample entries`);
  }
  if (manifest.length === 0) {
    throw new Error(`${source}: manifest must define at least one sample`);
  }

  const seenIds = new Set();
  const seenGutenbergIds = new Set();
  const seenFilenames = new Set();
  const validated = [];

  for (const rawEntry of manifest) {
    const entry = validateSampleEntry(rawEntry, source);
    if (seenIds.has(entry.id)) {
      throw new Error(`${source}: duplicate sample id "${entry.id}"`);
    }
    if (seenGutenbergIds.has(entry.gutenbergId)) {
      throw new Error(`${source}: duplicate gutenbergId ${entry.gutenbergId}`);
    }
    if (seenFilenames.has(entry.filename)) {
      throw new Error(`${source}: duplicate filename "${entry.filename}"`);
    }
    seenIds.add(entry.id);
    seenGutenbergIds.add(entry.gutenbergId);
    seenFilenames.add(entry.filename);
    validated.push(entry);
  }

  return validated;
}

function resolveSamplePath(samplesDir, filename) {
  const resolvedRoot = resolve(samplesDir);
  const resolvedPath = resolve(resolvedRoot, filename);
  const rel = relative(resolvedRoot, resolvedPath);
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || rel.includes('/') || rel.includes('\\')) {
    throw new Error(`Sample filename "${filename}" resolves outside samples directory "${samplesDir}"`);
  }
  return resolvedPath;
}

function validateResponseUrl(responseUrl, id) {
  if (typeof responseUrl !== 'string' || responseUrl.length === 0) {
    return;
  }
  let parsed;
  try {
    parsed = new URL(responseUrl);
  } catch {
    throw new Error(`${id}: redirected to malformed URL ${JSON.stringify(responseUrl)}`);
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`${id}: redirected to non-HTTPS URL ${JSON.stringify(responseUrl)}`);
  }
}

export async function fetchSample(
  entry,
  {
    samplesDir = DEFAULT_SAMPLES_DIR,
    force = false,
    fetchFn = globalThis.fetch,
    logger = console.log,
  } = {},
) {
  const validated = validateSampleEntry(entry, 'sample entry');
  const resolvedSamplesDir = resolve(samplesDir);
  const destPath = resolveSamplePath(resolvedSamplesDir, validated.filename);

  if (!force && existsSync(destPath)) {
    const existing = readFileSync(destPath);
    if (isValidEpubMagic(existing)) {
      const sha256 = sha256Hex(existing);
      logger(`${validated.id}: skipped (${validated.filename}, sha256=${sha256})`);
      return {
        id: validated.id,
        filename: validated.filename,
        path: destPath,
        bytes: existing.length,
        sha256,
        status: 'skipped',
      };
    }
  }

  if (typeof fetchFn !== 'function') {
    throw new Error(`${validated.id}: fetchFn must be a function`);
  }

  const response = await fetchFn(validated.url, { redirect: 'follow' });
  if (!response || response.status !== 200 || !response.ok) {
    const status = response ? response.status : 'unknown';
    throw new Error(`${validated.id}: HTTP ${status} fetching ${validated.url}`);
  }

  validateResponseUrl(response.url, validated.id);

  const arrayBuffer = await response.arrayBuffer();
  const bytes = Buffer.from(arrayBuffer);

  if (!isValidEpubMagic(bytes)) {
    throw new Error(
      `${validated.id}: invalid EPUB payload from ${validated.url} (missing PK\\x03\\x04 ZIP magic bytes)`,
    );
  }

  mkdirSync(resolvedSamplesDir, { recursive: true });
  const tmpPath = join(
    resolvedSamplesDir,
    `.${validated.filename}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`,
  );

  try {
    writeFileSync(tmpPath, bytes);
    renameSync(tmpPath, destPath);
  } catch (err) {
    rmSync(tmpPath, { force: true });
    throw err;
  }

  const sha256 = sha256Hex(bytes);
  logger(`${validated.id}: fetched ${validated.filename} (${bytes.length} bytes, sha256=${sha256})`);
  return {
    id: validated.id,
    filename: validated.filename,
    path: destPath,
    bytes: bytes.length,
    sha256,
    status: 'fetched',
  };
}

export async function fetchSamples({
  manifestPath = DEFAULT_MANIFEST_PATH,
  samplesDir = DEFAULT_SAMPLES_DIR,
  force = false,
  fetchFn = globalThis.fetch,
  logger = console.log,
} = {}) {
  if (!existsSync(manifestPath)) {
    throw new Error(`${manifestPath}: file not found`);
  }

  let parsed;
  try {
    parsed = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (err) {
    throw new Error(
      `${manifestPath}: invalid JSON (${err instanceof Error ? err.message : String(err)})`,
    );
  }

  const samples = validateSamplesManifest(parsed, { source: manifestPath });
  const results = [];

  for (const entry of samples) {
    results.push(await fetchSample(entry, { samplesDir, force, fetchFn, logger }));
  }

  return results;
}

export function parseCliArgs(argv) {
  let force = false;
  for (const arg of argv) {
    if (arg === '--force') {
      force = true;
    } else {
      throw new Error(`Unknown argument: ${arg} (supported flags: --force)`);
    }
  }
  return { force };
}

const isEntryPoint =
  typeof process.argv[1] === 'string' &&
  existsSync(process.argv[1]) &&
  pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url;

if (isEntryPoint) {
  try {
    const cliOptions = parseCliArgs(process.argv.slice(2));
    await fetchSamples(cliOptions);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
