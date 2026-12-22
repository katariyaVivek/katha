import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { HELD_OUT_NOVEL_SLUGS, slugToTitle } from '../scripts/check-pdnc-leakage.mjs';
import {
  fetchSample,
  fetchSamples,
  isValidEpubMagic,
  parseCliArgs,
  sha256Hex,
  validateSampleEntry,
  validateSamplesManifest,
  type FetchResponseLike,
  type SampleEntry,
  type SampleFetchFn,
} from '../scripts/samples-fetch.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const SAMPLES_MANIFEST_PATH = join(REPO_ROOT, 'scripts', 'samples.json');
const SAMPLES_FETCH_SCRIPT = join(REPO_ROOT, 'scripts', 'samples-fetch.mjs');
const GITIGNORE_PATH = join(REPO_ROOT, '.gitignore');

const tempDirs: string[] = [];

function createTempDir(prefix = 'katha-samples-fetch-test-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeEpubBytes(tag = 'v1'): Buffer {
  return Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from(`epub-payload-${tag}`)]);
}

function toArrayBuffer(buf: Buffer): ArrayBuffer {
  const ab = new ArrayBuffer(buf.byteLength);
  new Uint8Array(ab).set(buf);
  return ab;
}

function makeResponse(
  body: Buffer,
  {
    status = 200,
    ok = status >= 200 && status < 300,
    url = 'https://www.gutenberg.org/ebooks/99999.epub3.images',
  }: { status?: number; ok?: boolean; url?: string } = {},
): FetchResponseLike {
  return {
    ok,
    status,
    url,
    arrayBuffer: async () => toArrayBuffer(body),
  };
}

function makeSyntheticEntry(overrides: Partial<SampleEntry> = {}): SampleEntry {
  return {
    id: 'lantern-harbor',
    gutenbergId: 99999,
    title: 'The Lantern Harbor',
    author: 'A. Synthetic',
    filename: 'lantern-harbor.epub',
    url: 'https://www.gutenberg.org/ebooks/99999.epub3.images',
    ...overrides,
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('scripts/samples.json manifest', () => {
  it('validates the repository manifest with five Project Gutenberg EPUB 3 novels', () => {
    const raw: unknown = JSON.parse(readFileSync(SAMPLES_MANIFEST_PATH, 'utf8'));
    const manifest = validateSamplesManifest(raw, { source: SAMPLES_MANIFEST_PATH });

    expect(manifest).toHaveLength(5);
    expect(manifest.map((entry) => entry.gutenbergId)).toEqual([84, 2701, 345, 43, 35]);

    for (const entry of manifest) {
      expect(entry.url).toBe(`https://www.gutenberg.org/ebooks/${entry.gutenbergId}.epub3.images`);
      expect(entry.filename).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]*\.epub$/);
      expect(entry.title.trim().length).toBeGreaterThan(0);
      expect(entry.author.trim().length).toBeGreaterThan(0);
    }
  });

  it('excludes all held-out PDNC novels', () => {
    const raw: unknown = JSON.parse(readFileSync(SAMPLES_MANIFEST_PATH, 'utf8'));
    const manifest = validateSamplesManifest(raw, { source: SAMPLES_MANIFEST_PATH });
    const forbidden = HELD_OUT_NOVEL_SLUGS.flatMap((slug) => [
      slug.toLowerCase(),
      slugToTitle(slug).toLowerCase(),
    ]);

    for (const entry of manifest) {
      const searchable = `${entry.id} ${entry.title} ${entry.filename} ${entry.url}`.toLowerCase();
      for (const term of forbidden) {
        expect(searchable).not.toContain(term);
      }
    }
  });
});

describe('validateSamplesManifest and validateSampleEntry', () => {
  it('rejects non-array and empty manifests', () => {
    for (const bad of [null, {}, 'string', 42, true, []]) {
      expect(() => validateSamplesManifest(bad)).toThrow();
    }
  });

  it('rejects duplicate ids, gutenbergIds, and filenames', () => {
    const first = makeSyntheticEntry();
    expect(() =>
      validateSamplesManifest([
        first,
        makeSyntheticEntry({ gutenbergId: 99998, filename: 'second.epub' }),
      ]),
    ).toThrow(/duplicate sample id/i);

    expect(() =>
      validateSamplesManifest([
        first,
        makeSyntheticEntry({ id: 'second-book', filename: 'second.epub' }),
      ]),
    ).toThrow(/duplicate gutenbergId/i);

    expect(() =>
      validateSamplesManifest([
        first,
        makeSyntheticEntry({ id: 'second-book', gutenbergId: 99998 }),
      ]),
    ).toThrow(/duplicate filename/i);
  });

  it.each([
    'http://www.gutenberg.org/ebooks/84.epub3.images',
    'file:///tmp/book.epub',
    'ftp://www.gutenberg.org/ebooks/84.epub3.images',
    'https://example.com/ebooks/84.epub3.images',
    'https://evil.gutenberg.org/ebooks/84.epub3.images',
    'https://user:pass@www.gutenberg.org/ebooks/84.epub3.images',
    'https://www.gutenberg.org/files/84/84.epub',
    'not-a-url',
    '',
  ])('rejects disallowed or non-HTTPS URL %j', (badUrl) => {
    expect(() => validateSampleEntry(makeSyntheticEntry({ url: badUrl }))).toThrow();
  });

  it.each([
    '',
    '../escape.epub',
    'foo/../bar.epub',
    'nested/book.epub',
    'nested\\book.epub',
    '.hidden.epub',
    '-leading-dash.epub',
    'book.txt',
    'book.epub.zip',
    'bad\0name.epub',
    'book with spaces.epub',
  ])('rejects unsafe filename %j', (badFilename) => {
    expect(() => validateSampleEntry(makeSyntheticEntry({ filename: badFilename }))).toThrow(
      /invalid filename/i,
    );
  });

  it.each(['', '.', '..', '../bad', 'nested/id', 'bad\\id', '-bad', 'bad id', 'bad\0id'])(
    'rejects unsafe id %j',
    (badId) => {
      expect(() => validateSampleEntry(makeSyntheticEntry({ id: badId }))).toThrow(
        /invalid sample id/i,
      );
    },
  );

  it.each([0, -5, 1.5, Number.NaN, '84' as unknown as number])(
    'rejects invalid gutenbergId %j',
    (badId) => {
      expect(() => validateSampleEntry(makeSyntheticEntry({ gutenbergId: badId }))).toThrow(
        /gutenbergId/i,
      );
    },
  );
});

describe('isValidEpubMagic', () => {
  it('accepts PK\\x03\\x04 ZIP/EPUB magic bytes and rejects non-ZIP payloads', () => {
    expect(isValidEpubMagic(makeEpubBytes())).toBe(true);
    expect(isValidEpubMagic(new Uint8Array([0x50, 0x4b, 0x03, 0x04]))).toBe(true);
    expect(isValidEpubMagic(Buffer.from('<!DOCTYPE html><html></html>'))).toBe(false);
    expect(isValidEpubMagic(Buffer.alloc(0))).toBe(false);
    expect(isValidEpubMagic(new Uint8Array([0x50, 0x4b, 0x03]))).toBe(false);
    expect(isValidEpubMagic(new Uint8Array([0x50, 0x4b, 0x05, 0x06]))).toBe(false);
    expect(isValidEpubMagic('PK\x03\x04')).toBe(false);
  });
});

describe('fetchSample and fetchSamples (offline with injected fetchFn)', () => {
  it('writes atomically, logs SHA-256, skips idempotently, and re-fetches with force', async () => {
    const workspace = createTempDir();
    const manifestPath = join(workspace, 'samples.json');
    const samplesDir = join(workspace, '.samples');
    const entry = makeSyntheticEntry();
    writeFileSync(manifestPath, JSON.stringify([entry], null, 2) + '\n');

    const payloadV1 = makeEpubBytes('v1');
    const payloadV2 = makeEpubBytes('v2-updated');
    let currentPayload = payloadV1;
    let fetchCount = 0;
    const logs: string[] = [];

    const mockFetch: SampleFetchFn = async (url) => {
      fetchCount += 1;
      return makeResponse(currentPayload, { url });
    };

    const first = await fetchSamples({
      manifestPath,
      samplesDir,
      fetchFn: mockFetch,
      logger: (msg) => logs.push(msg),
    });

    const destPath = resolve(samplesDir, entry.filename);
    const expectedHashV1 = sha256Hex(payloadV1);
    expect(fetchCount).toBe(1);
    expect(first).toEqual([
      {
        id: entry.id,
        filename: entry.filename,
        path: destPath,
        bytes: payloadV1.length,
        sha256: expectedHashV1,
        status: 'fetched',
      },
    ]);
    expect(readFileSync(destPath)).toEqual(payloadV1);
    expect(readdirSync(samplesDir)).toEqual([entry.filename]);
    expect(logs.at(-1)).toContain(expectedHashV1);

    // Second run skips existing valid EPUB without calling fetchFn
    const second = await fetchSamples({
      manifestPath,
      samplesDir,
      fetchFn: mockFetch,
      logger: (msg) => logs.push(msg),
    });

    expect(fetchCount).toBe(1);
    expect(second).toEqual([
      {
        id: entry.id,
        filename: entry.filename,
        path: destPath,
        bytes: payloadV1.length,
        sha256: expectedHashV1,
        status: 'skipped',
      },
    ]);
    expect(logs.at(-1)).toContain('skipped');
    expect(logs.at(-1)).toContain(expectedHashV1);

    // --force re-fetches and overwrites atomically
    currentPayload = payloadV2;
    const forced = await fetchSamples({
      manifestPath,
      samplesDir,
      force: true,
      fetchFn: mockFetch,
      logger: (msg) => logs.push(msg),
    });

    const expectedHashV2 = sha256Hex(payloadV2);
    expect(fetchCount).toBe(2);
    expect(forced[0]).toMatchObject({
      id: entry.id,
      bytes: payloadV2.length,
      sha256: expectedHashV2,
      status: 'fetched',
    });
    expect(readFileSync(destPath)).toEqual(payloadV2);
    expect(readdirSync(samplesDir)).toEqual([entry.filename]);
  });

  it('re-fetches when an existing file on disk has invalid magic bytes', async () => {
    const workspace = createTempDir();
    const samplesDir = join(workspace, '.samples');
    const entry = makeSyntheticEntry();
    mkdirSync(samplesDir, { recursive: true });
    writeFileSync(join(samplesDir, entry.filename), '<html>corrupt</html>');

    const validPayload = makeEpubBytes('recovered');
    const result = await fetchSample(entry, {
      samplesDir,
      fetchFn: async (url) => makeResponse(validPayload, { url }),
      logger: () => {},
    });

    expect(result.status).toBe('fetched');
    expect(readFileSync(join(samplesDir, entry.filename))).toEqual(validPayload);
  });

  it('rejects non-200 HTTP responses without leaving files or temp files', async () => {
    const workspace = createTempDir();
    const samplesDir = join(workspace, '.samples');
    const entry = makeSyntheticEntry();

    await expect(
      fetchSample(entry, {
        samplesDir,
        fetchFn: async (url) => makeResponse(Buffer.from('Not Found'), { status: 404, url }),
        logger: () => {},
      }),
    ).rejects.toThrow(/HTTP 404/);

    expect(existsSync(samplesDir)).toBe(false);
  });

  it('rejects HTML responses lacking ZIP/EPUB magic bytes without writing files', async () => {
    const workspace = createTempDir();
    const samplesDir = join(workspace, '.samples');
    const entry = makeSyntheticEntry();

    await expect(
      fetchSample(entry, {
        samplesDir,
        fetchFn: async (url) =>
          makeResponse(Buffer.from('<!DOCTYPE html><title>Rate limited</title>'), {
            status: 200,
            url,
          }),
        logger: () => {},
      }),
    ).rejects.toThrow(/magic bytes/i);

    expect(existsSync(samplesDir)).toBe(false);
  });

  it('rejects mid-stream read errors without leaving files or temp files', async () => {
    const workspace = createTempDir();
    const samplesDir = join(workspace, '.samples');
    const entry = makeSyntheticEntry();

    await expect(
      fetchSample(entry, {
        samplesDir,
        fetchFn: async (url) => ({
          ok: true,
          status: 200,
          url,
          arrayBuffer: async () => {
            throw new Error('simulated mid-stream disconnect');
          },
        }),
        logger: () => {},
      }),
    ).rejects.toThrow(/mid-stream disconnect/);

    expect(existsSync(samplesDir)).toBe(false);
  });

  it('rejects redirects to non-HTTPS URLs before writing files', async () => {
    const workspace = createTempDir();
    const samplesDir = join(workspace, '.samples');
    const entry = makeSyntheticEntry();

    await expect(
      fetchSample(entry, {
        samplesDir,
        fetchFn: async () =>
          makeResponse(makeEpubBytes(), {
            status: 200,
            url: 'http://www.gutenberg.org/ebooks/99999.epub3.images',
          }),
        logger: () => {},
      }),
    ).rejects.toThrow(/non-HTTPS/i);

    expect(existsSync(samplesDir)).toBe(false);
  });

  it('rejects invalid entries before touching the filesystem or calling fetchFn', async () => {
    const workspace = createTempDir();
    const samplesDir = join(workspace, '.samples');
    let called = false;

    await expect(
      fetchSample(makeSyntheticEntry({ filename: '../escape.epub' }), {
        samplesDir,
        fetchFn: async (url) => {
          called = true;
          return makeResponse(makeEpubBytes(), { url });
        },
        logger: () => {},
      }),
    ).rejects.toThrow(/invalid filename/i);

    expect(called).toBe(false);
    expect(existsSync(samplesDir)).toBe(false);
  });

  it('fails fast on missing manifest file or invalid JSON', async () => {
    const workspace = createTempDir();
    const samplesDir = join(workspace, '.samples');

    await expect(
      fetchSamples({
        manifestPath: join(workspace, 'missing.json'),
        samplesDir,
        fetchFn: async (url) => makeResponse(makeEpubBytes(), { url }),
      }),
    ).rejects.toThrow(/file not found/i);

    const badJsonPath = join(workspace, 'bad.json');
    writeFileSync(badJsonPath, '{ invalid json');
    await expect(
      fetchSamples({
        manifestPath: badJsonPath,
        samplesDir,
        fetchFn: async (url) => makeResponse(makeEpubBytes(), { url }),
      }),
    ).rejects.toThrow(/invalid JSON/i);
  });
});

describe('CLI argument parsing', () => {
  it('parses --force and rejects unknown flags', () => {
    expect(parseCliArgs([])).toEqual({ force: false });
    expect(parseCliArgs(['--force'])).toEqual({ force: true });
    expect(() => parseCliArgs(['--unknown'])).toThrow(/unknown argument/i);
  });

  it('exits non-zero when invoked with an unknown CLI flag', () => {
    const res = spawnSync(process.execPath, [SAMPLES_FETCH_SCRIPT, '--bogus'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });

    expect(res.status).toBe(1);
    expect(res.stderr).toContain('Unknown argument: --bogus');
  });
});

describe('.gitignore sample library exclusion', () => {
  it('ignores .samples/', () => {
    const lines = readFileSync(GITIGNORE_PATH, 'utf8')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith('#'));

    expect(lines).toContain('.samples/');
  });
});
