import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checkLockfileLicenses,
  checkVendoredLicenses,
  extractPackageName,
  formatVendoredViolation,
  formatViolation,
  identifyAllowedLicenses,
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

const MIT_LICENSE_TEXT = `MIT License

Copyright (c) 2024 Example Author

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.`;

const APACHE_LICENSE_TEXT = `Apache License
Version 2.0, January 2004
http://www.apache.org/licenses/`;

const BSD2_LICENSE_TEXT = `BSD 2-Clause License

Copyright (c) 2024 Example Author

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.
2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.`;

const BSD3_LICENSE_TEXT = `BSD 3-Clause License

Copyright (c) 2024 Example Author

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.
2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.
3. Neither the name of the copyright holder nor the names of its contributors
   may be used to endorse or promote products derived from this software
   without specific prior written permission.`;

const ISC_LICENSE_TEXT = `ISC License

Copyright (c) 2024 Example Author

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.`;

const GPL_LICENSE_TEXT = `GNU GENERAL PUBLIC LICENSE
Version 3, 29 June 2007`;

const MPL_LICENSE_TEXT = `Mozilla Public License Version 2.0`;

describe('identifyAllowedLicenses', () => {
  it('detects MIT, Apache-2.0, BSD-2-Clause, BSD-3-Clause, and ISC license texts', () => {
    expect(identifyAllowedLicenses(MIT_LICENSE_TEXT)).toEqual(['MIT']);
    expect(identifyAllowedLicenses(APACHE_LICENSE_TEXT)).toEqual(['Apache-2.0']);
    expect(identifyAllowedLicenses(BSD2_LICENSE_TEXT)).toEqual(['BSD-2-Clause']);
    expect(identifyAllowedLicenses(BSD3_LICENSE_TEXT)).toEqual(['BSD-3-Clause']);
    expect(identifyAllowedLicenses(ISC_LICENSE_TEXT)).toEqual(['ISC']);
  });

  it('detects combined BSD-3-Clause and BSD-2-Clause notices', () => {
    expect(identifyAllowedLicenses(`${BSD3_LICENSE_TEXT}\n\n${BSD2_LICENSE_TEXT}`)).toEqual([
      'BSD-3-Clause',
      'BSD-2-Clause',
    ]);
  });

  it('rejects disallowed, mixed copyleft, empty, and unrecognized license texts', () => {
    expect(identifyAllowedLicenses(GPL_LICENSE_TEXT)).toEqual([]);
    expect(identifyAllowedLicenses(MPL_LICENSE_TEXT)).toEqual([]);
    expect(identifyAllowedLicenses(`${MIT_LICENSE_TEXT}\n\n${GPL_LICENSE_TEXT}`)).toEqual([]);
    expect(identifyAllowedLicenses('Proprietary software. All rights reserved.')).toEqual([]);
    expect(identifyAllowedLicenses('   ')).toEqual([]);
    expect(identifyAllowedLicenses(null)).toEqual([]);
  });
});

describe('checkVendoredLicenses', () => {
  it('passes on a valid vendored tree with top-level and nested vendor/ licenses', () => {
    const vendorRoot = createTempDir();
    const pkgDir = join(vendorRoot, 'sample-pkg');
    const nestedVendorDir = join(pkgDir, 'vendor');
    mkdirSync(nestedVendorDir, { recursive: true });
    writeFileSync(join(pkgDir, 'LICENSE'), MIT_LICENSE_TEXT);
    writeFileSync(join(pkgDir, 'PROVENANCE.md'), '# Provenance\n- Upstream: example\n');
    writeFileSync(join(nestedVendorDir, 'zip.js'), 'export const x = 1;\n');
    writeFileSync(join(nestedVendorDir, 'LICENSE'), BSD3_LICENSE_TEXT);

    const result = checkVendoredLicenses(vendorRoot);
    expect(result).toEqual({
      checked: 2,
      violations: [],
    });
  });

  it('passes when a vendored package has no nested vendor/ directory', () => {
    const vendorRoot = createTempDir();
    const pkgDir = join(vendorRoot, 'foliate-js');
    mkdirSync(pkgDir, { recursive: true });
    writeFileSync(join(pkgDir, 'LICENSE'), MIT_LICENSE_TEXT);
    writeFileSync(join(pkgDir, 'PROVENANCE.md'), '# Provenance\n');
    writeFileSync(join(pkgDir, 'epub.js'), 'export const epub = true;\n');

    const result = checkVendoredLicenses(vendorRoot);
    expect(result).toEqual({
      checked: 1,
      violations: [],
    });
  });

  it('reports missing or empty LICENSE and PROVENANCE.md files', () => {
    const vendorRoot = createTempDir();
    const missingBoth = join(vendorRoot, 'a-missing');
    const emptyFiles = join(vendorRoot, 'b-empty');
    mkdirSync(missingBoth, { recursive: true });
    mkdirSync(emptyFiles, { recursive: true });
    writeFileSync(join(emptyFiles, 'LICENSE'), '   \n');
    writeFileSync(join(emptyFiles, 'PROVENANCE.md'), '');

    const result = checkVendoredLicenses(vendorRoot);
    expect(result.checked).toBe(2);
    expect(result.violations).toHaveLength(4);
    expect(result.violations.map((v) => v.path)).toEqual([
      'a-missing/LICENSE',
      'a-missing/PROVENANCE.md',
      'b-empty/LICENSE',
      'b-empty/PROVENANCE.md',
    ]);
  });

  it('rejects disallowed vendored license text', () => {
    const vendorRoot = createTempDir();
    const pkgDir = join(vendorRoot, 'copyleft-pkg');
    mkdirSync(pkgDir, { recursive: true });
    writeFileSync(join(pkgDir, 'LICENSE'), GPL_LICENSE_TEXT);
    writeFileSync(join(pkgDir, 'PROVENANCE.md'), '# Provenance\n');

    const result = checkVendoredLicenses(vendorRoot);
    expect(result.checked).toBe(1);
    expect(result.violations).toHaveLength(1);
    expect(result.violations[0]).toMatchObject({
      path: 'copyleft-pkg/LICENSE',
      license: '<unrecognized>',
    });
    expect(formatVendoredViolation(result.violations[0]!)).toContain('copyleft-pkg/LICENSE');
  });

  it('rejects missing or disallowed nested vendor/LICENSE when source files are present', () => {
    const vendorRoot = createTempDir();
    const missingNested = join(vendorRoot, 'a-pkg', 'vendor');
    const badNested = join(vendorRoot, 'b-pkg', 'vendor');
    mkdirSync(missingNested, { recursive: true });
    mkdirSync(badNested, { recursive: true });

    writeFileSync(join(vendorRoot, 'a-pkg', 'LICENSE'), MIT_LICENSE_TEXT);
    writeFileSync(join(vendorRoot, 'a-pkg', 'PROVENANCE.md'), '# Provenance\n');
    writeFileSync(join(missingNested, 'zip.js'), 'export const z = 1;\n');

    writeFileSync(join(vendorRoot, 'b-pkg', 'LICENSE'), MIT_LICENSE_TEXT);
    writeFileSync(join(vendorRoot, 'b-pkg', 'PROVENANCE.md'), '# Provenance\n');
    writeFileSync(join(badNested, 'zip.js'), 'export const z = 2;\n');
    writeFileSync(join(badNested, 'LICENSE'), MPL_LICENSE_TEXT);

    const result = checkVendoredLicenses(vendorRoot);
    expect(result.checked).toBe(4);
    expect(result.violations).toHaveLength(2);
    expect(result.violations[0]).toMatchObject({
      path: 'a-pkg/vendor/LICENSE',
      license: '<missing>',
    });
    expect(result.violations[1]).toMatchObject({
      path: 'b-pkg/vendor/LICENSE',
      license: '<unrecognized>',
    });
  });

  it('passes on the repository src/renderer/vendor directory', () => {
    const result = checkVendoredLicenses(join(REPO_ROOT, 'src', 'renderer', 'vendor'));
    expect(result).toEqual({
      checked: 2,
      violations: [],
    });
  });
});

describe('scripts/check-licenses.mjs CLI', () => {
  it('exits 0 on the repository package-lock.json and reports 140 checked packages', () => {
    const res = spawnSync(process.execPath, [CHECK_LICENSES_SCRIPT], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });

    expect(res.status).toBe(0);
    expect(res.stdout).toContain(
      'checked 140 packages (124 allowlisted, 16 documented dev-only MPL-2.0 exceptions)',
    );
    expect(res.stdout).toContain('2 vendored directories');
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

  it('exits non-zero when an explicit vendor directory has missing nested vendor/LICENSE', () => {
    const dir = createTempDir();
    const lockfilePath = join(dir, 'package-lock.json');
    const vendorDir = join(dir, 'vendor-root');
    const nestedVendorDir = join(vendorDir, 'foliate-js', 'vendor');
    mkdirSync(nestedVendorDir, { recursive: true });

    writeFileSync(
      lockfilePath,
      JSON.stringify(
        {
          name: 'fixture',
          lockfileVersion: 3,
          packages: {
            '': { name: 'fixture' },
            'node_modules/ok-pkg': { version: '1.0.0', license: 'MIT' },
          },
        },
        null,
        2,
      ),
    );
    writeFileSync(join(vendorDir, 'foliate-js', 'LICENSE'), MIT_LICENSE_TEXT);
    writeFileSync(join(vendorDir, 'foliate-js', 'PROVENANCE.md'), '# Provenance\n');
    writeFileSync(join(nestedVendorDir, 'zip.js'), 'export const zip = true;\n');

    const res = spawnSync(process.execPath, [CHECK_LICENSES_SCRIPT, lockfilePath, vendorDir], {
      cwd: dir,
      encoding: 'utf8',
    });

    expect(res.status).toBe(1);
    expect(res.stderr).toContain('FAIL vendor foliate-js/vendor/LICENSE');
  });

  it('exits 0 when both explicit lockfile and vendor directory are valid', () => {
    const dir = createTempDir();
    const lockfilePath = join(dir, 'package-lock.json');
    const vendorDir = join(dir, 'vendor-root');
    const pkgDir = join(vendorDir, 'ok-vendor');
    mkdirSync(pkgDir, { recursive: true });

    writeFileSync(
      lockfilePath,
      JSON.stringify(
        {
          name: 'fixture',
          lockfileVersion: 3,
          packages: {
            '': { name: 'fixture' },
            'node_modules/ok-pkg': { version: '1.0.0', license: 'MIT' },
          },
        },
        null,
        2,
      ),
    );
    writeFileSync(join(pkgDir, 'LICENSE'), ISC_LICENSE_TEXT);
    writeFileSync(join(pkgDir, 'PROVENANCE.md'), '# Provenance\n');

    const res = spawnSync(process.execPath, [CHECK_LICENSES_SCRIPT, lockfilePath, vendorDir], {
      cwd: dir,
      encoding: 'utf8',
    });

    expect(res.status).toBe(0);
    expect(res.stdout).toContain('1 vendored directories');
  });
});
