import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checkLockfileLicenses,
  extractPackageName,
  formatViolation,
  isAllowedLicenseExpression,
} from '../scripts/check-licenses.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const CHECK_LICENSES_SCRIPT = join(REPO_ROOT, 'scripts', 'check-licenses.mjs');

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'katha-licenses-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('isAllowedLicenseExpression', () => {
  it.each(['MIT', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'ISC'])(
    'accepts allowlisted license %s',
    (license) => {
      expect(isAllowedLicenseExpression(license)).toBe(true);
    },
  );

  it.each([
    '(MIT OR Apache-2.0)',
    '(MIT AND ISC)',
    'MIT OR BSD-2-Clause',
    'Apache-2.0 AND BSD-3-Clause',
    '((MIT OR BSD-2-Clause) AND (ISC OR Apache-2.0))',
  ])('accepts valid compound SPDX expression composed solely of allowed licenses: %s', (expr) => {
    expect(isAllowedLicenseExpression(expr)).toBe(true);
  });

  it.each([
    'GPL-3.0',
    'GPL-3.0-only',
    'LGPL-3.0',
    'MPL-2.0',
    '(MIT OR GPL-3.0)',
    '(Apache-2.0 AND MPL-2.0)',
    'MIT WITH LLVM-exception',
    'mit',
    '',
    '   ',
    '()',
    '(MIT',
    'MIT)',
    'MIT OR',
    'AND MIT',
    'MIT Apache-2.0',
    'MIT OR (ISC AND)',
  ])('rejects disallowed or malformed expression: %s', (expr) => {
    expect(isAllowedLicenseExpression(expr)).toBe(false);
  });

  it('rejects non-string values', () => {
    expect(isAllowedLicenseExpression(undefined)).toBe(false);
    expect(isAllowedLicenseExpression(null)).toBe(false);
    expect(isAllowedLicenseExpression(42)).toBe(false);
  });
});

describe('extractPackageName', () => {
  it('extracts package names from top-level and nested node_modules paths', () => {
    expect(extractPackageName('node_modules/axe-core')).toBe('axe-core');
    expect(extractPackageName('node_modules/@axe-core/playwright')).toBe('@axe-core/playwright');
    expect(extractPackageName('node_modules/vite/node_modules/lightningcss')).toBe('lightningcss');
    expect(extractPackageName('node_modules/a/node_modules/@axe-core/playwright')).toBe(
      '@axe-core/playwright',
    );
    expect(extractPackageName('packages/local')).toBeNull();
    expect(extractPackageName('node_modules/')).toBeNull();
  });
});

describe('checkLockfileLicenses', () => {
  it('accepts allowlisted packages, compound SPDX expressions, and documented dev-only MPL-2.0 exceptions', () => {
    const lockfile = {
      name: 'katha',
      lockfileVersion: 3,
      packages: {
        '': { name: 'katha', version: '0.0.0', license: 'MIT' },
        'node_modules/pkg-mit': { version: '1.0.0', license: 'MIT' },
        'node_modules/pkg-apache': { version: '2.0.0', dev: true, license: 'Apache-2.0' },
        'node_modules/pkg-bsd2': { version: '1.1.0', license: 'BSD-2-Clause' },
        'node_modules/pkg-bsd3': { version: '1.2.0', dev: true, license: 'BSD-3-Clause' },
        'node_modules/pkg-isc': { version: '1.3.0', license: 'ISC' },
        'node_modules/pkg-compound': {
          version: '3.0.0',
          license: '(MIT OR Apache-2.0)',
        },
        'node_modules/@axe-core/playwright': {
          version: '4.14.1',
          dev: true,
          license: 'MPL-2.0',
        },
        'node_modules/axe-core': {
          version: '4.14.1',
          dev: true,
          license: 'MPL-2.0',
        },
        'node_modules/vite/node_modules/lightningcss': {
          version: '1.33.0',
          dev: true,
          license: 'MPL-2.0',
        },
        'node_modules/lightningcss-linux-x64-gnu': {
          version: '1.33.0',
          dev: true,
          license: 'MPL-2.0',
        },
      },
    };

    const result = checkLockfileLicenses(lockfile);
    expect(result).toEqual({
      checked: 10,
      allowlisted: 6,
      exceptions: 4,
      violations: [],
    });
  });

  it('rejects a GPL package and reports path, version, dev flag, and license', () => {
    const result = checkLockfileLicenses({
      packages: {
        '': { name: 'katha' },
        'node_modules/gpl-lib': { version: '2.3.4', dev: false, license: 'GPL-3.0-only' },
      },
    });

    expect(result.checked).toBe(1);
    expect(result.violations).toHaveLength(1);
    expect(result.violations[0]).toMatchObject({
      packagePath: 'node_modules/gpl-lib',
      version: '2.3.4',
      dev: false,
      license: 'GPL-3.0-only',
    });

    const formatted = formatViolation(result.violations[0]!);
    expect(formatted).toContain('node_modules/gpl-lib@2.3.4');
    expect(formatted).toContain('dev=false');
    expect(formatted).toContain('license=GPL-3.0-only');
  });

  it('rejects an undocumented MPL-2.0 dev package', () => {
    const result = checkLockfileLicenses({
      packages: {
        '': { name: 'katha' },
        'node_modules/unknown-mpl-tool': { version: '0.5.0', dev: true, license: 'MPL-2.0' },
      },
    });

    expect(result.violations).toHaveLength(1);
    expect(result.violations[0]).toMatchObject({
      packagePath: 'node_modules/unknown-mpl-tool',
      version: '0.5.0',
      dev: true,
      license: 'MPL-2.0',
    });
  });

  it('rejects runtime MPL-2.0 packages even if listed as dev-only exceptions', () => {
    const result = checkLockfileLicenses({
      packages: {
        '': { name: 'katha' },
        'node_modules/axe-core': { version: '4.14.1', license: 'MPL-2.0' },
        'node_modules/lightningcss': { version: '1.33.0', dev: false, license: 'MPL-2.0' },
        'node_modules/runtime-mpl': { version: '1.0.0', license: 'MPL-2.0' },
      },
    });

    expect(result.exceptions).toBe(0);
    expect(result.violations).toHaveLength(3);
    expect(result.violations.map((v) => v.packagePath)).toEqual([
      'node_modules/axe-core',
      'node_modules/lightningcss',
      'node_modules/runtime-mpl',
    ]);
    expect(result.violations[0]?.reason).toContain('runtime');
    expect(result.violations[1]?.reason).toContain('runtime');
  });

  it('rejects a documented exception package if its license changes away from MPL-2.0', () => {
    const result = checkLockfileLicenses({
      packages: {
        '': { name: 'katha' },
        'node_modules/axe-core': { version: '5.0.0', dev: true, license: 'GPL-3.0' },
      },
    });

    expect(result.exceptions).toBe(0);
    expect(result.violations).toHaveLength(1);
    expect(result.violations[0]).toMatchObject({
      packagePath: 'node_modules/axe-core',
      version: '5.0.0',
      dev: true,
      license: 'GPL-3.0',
    });
  });

  it('rejects packages with missing or empty license fields', () => {
    const result = checkLockfileLicenses({
      packages: {
        '': { name: 'katha' },
        'node_modules/no-license': { version: '1.0.0', dev: true },
        'node_modules/empty-license': { version: '2.0.0', license: '   ' },
      },
    });

    expect(result.violations).toHaveLength(2);
    expect(result.violations[0]).toMatchObject({
      packagePath: 'node_modules/no-license',
      version: '1.0.0',
      dev: true,
      license: '<missing>',
    });
    expect(result.violations[1]).toMatchObject({
      packagePath: 'node_modules/empty-license',
      version: '2.0.0',
      dev: false,
      license: '<missing>',
    });
  });

  it('throws on malformed lockfile objects', () => {
    expect(() => checkLockfileLicenses(null)).toThrow('plain JSON object');
    expect(() => checkLockfileLicenses({})).toThrow('"packages" object');
    expect(() => checkLockfileLicenses({ packages: { 'node_modules/bad': 'nope' } })).toThrow(
      'plain object',
    );
  });
});

describe('scripts/check-licenses.mjs CLI', () => {
  it('exits 0 on the repository package-lock.json and reports 70 checked packages', () => {
    const res = spawnSync(process.execPath, [CHECK_LICENSES_SCRIPT], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });

    expect(res.status).toBe(0);
    expect(res.stdout).toContain(
      'checked 70 packages (56 allowlisted, 14 documented dev-only MPL-2.0 exceptions)',
    );
  });

  it('exits non-zero on a fixture lockfile with license violations', () => {
    const dir = createTempDir();
    const lockfilePath = join(dir, 'package-lock.json');
    writeFileSync(
      lockfilePath,
      JSON.stringify(
        {
          name: 'fixture',
          lockfileVersion: 3,
          packages: {
            '': { name: 'fixture' },
            'node_modules/bad-pkg': { version: '0.1.0', dev: false, license: 'GPL-3.0' },
          },
        },
        null,
        2,
      ),
    );

    const res = spawnSync(process.execPath, [CHECK_LICENSES_SCRIPT, lockfilePath], {
      cwd: dir,
      encoding: 'utf8',
    });

    expect(res.status).toBe(1);
    expect(res.stderr).toContain('node_modules/bad-pkg@0.1.0');
    expect(res.stderr).toContain('dev=false');
    expect(res.stderr).toContain('license=GPL-3.0');
  });
});
