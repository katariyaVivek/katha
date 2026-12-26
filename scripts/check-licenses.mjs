// Checks every package in package-lock.json and every vendored package under
// src/renderer/vendor/ against Katha's license allowlist
// (CLAUDE.md: MIT, Apache-2.0, BSD-2-Clause, BSD-3-Clause, ISC, and SPDX expressions
// composed solely of allowed licenses), plus an explicit dev-only MPL-2.0 exception list
// for test and build tools. Runs completely offline using Node 22 built-in modules only.
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const ALLOWED_LICENSES = new Set([
  'MIT',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
]);

const AXE_REASON = 'dev-only accessibility test suite (docs/TEST_SUITES.md)';
const LIGHTNINGCSS_REASON = 'dev-only CSS bundler used by Vite build tooling';
const LIGHTHOUSE_REASON = 'dev-only Lighthouse audit runner (scripts/lighthouse-run.mjs)';

export const DEV_ONLY_EXCEPTIONS = Object.freeze({
  '@axe-core/playwright': Object.freeze({ license: 'MPL-2.0', reason: AXE_REASON }),
  'axe-core': Object.freeze({ license: 'MPL-2.0', reason: AXE_REASON }),
  'graceful-fs': Object.freeze({ license: 'BlueOak-1.0.0', reason: LIGHTHOUSE_REASON }),
  'type-fest': Object.freeze({ license: '(MIT OR CC0-1.0)', reason: LIGHTHOUSE_REASON }),
  lightningcss: Object.freeze({ license: 'MPL-2.0', reason: LIGHTNINGCSS_REASON }),
  'lightningcss-android-arm64': Object.freeze({ license: 'MPL-2.0', reason: LIGHTNINGCSS_REASON }),
  'lightningcss-darwin-arm64': Object.freeze({ license: 'MPL-2.0', reason: LIGHTNINGCSS_REASON }),
  'lightningcss-darwin-x64': Object.freeze({ license: 'MPL-2.0', reason: LIGHTNINGCSS_REASON }),
  'lightningcss-freebsd-x64': Object.freeze({ license: 'MPL-2.0', reason: LIGHTNINGCSS_REASON }),
  'lightningcss-linux-arm-gnueabihf': Object.freeze({
    license: 'MPL-2.0',
    reason: LIGHTNINGCSS_REASON,
  }),
  'lightningcss-linux-arm64-gnu': Object.freeze({ license: 'MPL-2.0', reason: LIGHTNINGCSS_REASON }),
  'lightningcss-linux-arm64-musl': Object.freeze({
    license: 'MPL-2.0',
    reason: LIGHTNINGCSS_REASON,
  }),
  'lightningcss-linux-x64-gnu': Object.freeze({ license: 'MPL-2.0', reason: LIGHTNINGCSS_REASON }),
  'lightningcss-linux-x64-musl': Object.freeze({ license: 'MPL-2.0', reason: LIGHTNINGCSS_REASON }),
  'lightningcss-win32-arm64-msvc': Object.freeze({
    license: 'MPL-2.0',
    reason: LIGHTNINGCSS_REASON,
  }),
  'lightningcss-win32-x64-msvc': Object.freeze({ license: 'MPL-2.0', reason: LIGHTNINGCSS_REASON }),
});

function isPlainObject(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function tokenizeSpdx(expression) {
  const tokens = [];
  let i = 0;
  while (i < expression.length) {
    const ch = expression[i];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i += 1;
    } else if (ch === '(' || ch === ')') {
      tokens.push(ch);
      i += 1;
    } else {
      const start = i;
      while (
        i < expression.length &&
        expression[i] !== ' ' &&
        expression[i] !== '\t' &&
        expression[i] !== '\n' &&
        expression[i] !== '\r' &&
        expression[i] !== '(' &&
        expression[i] !== ')'
      ) {
        i += 1;
      }
      tokens.push(expression.slice(start, i));
    }
  }
  return tokens;
}

export function isAllowedLicenseExpression(license) {
  if (typeof license !== 'string') return false;
  const tokens = tokenizeSpdx(license.trim());
  if (tokens.length === 0) return false;

  let pos = 0;

  function parseExpr() {
    if (!parseTerm()) return false;
    while (pos < tokens.length && (tokens[pos] === 'AND' || tokens[pos] === 'OR')) {
      pos += 1;
      if (!parseTerm()) return false;
    }
    return true;
  }

  function parseTerm() {
    if (pos >= tokens.length) return false;
    const token = tokens[pos];
    if (token === '(') {
      pos += 1;
      if (!parseExpr()) return false;
      if (tokens[pos] !== ')') return false;
      pos += 1;
      return true;
    }
    if (token === ')' || token === 'AND' || token === 'OR' || token === 'WITH') {
      return false;
    }
    pos += 1;
    return ALLOWED_LICENSES.has(token);
  }

  return parseExpr() && pos === tokens.length;
}

export function extractPackageName(packagePath) {
  if (typeof packagePath !== 'string') return null;
  const marker = 'node_modules/';
  const idx = packagePath.lastIndexOf(marker);
  if (idx === -1) return null;
  const name = packagePath.slice(idx + marker.length);
  return name.length > 0 ? name : null;
}

export function checkLockfileLicenses(lockfile) {
  if (!isPlainObject(lockfile)) {
    throw new Error('package-lock.json must be a plain JSON object');
  }
  if (!isPlainObject(lockfile.packages)) {
    throw new Error('package-lock.json must contain a "packages" object');
  }

  let checked = 0;
  let allowlisted = 0;
  let exceptions = 0;
  const violations = [];

  for (const [packagePath, entry] of Object.entries(lockfile.packages)) {
    if (packagePath === '') continue;

    if (!isPlainObject(entry)) {
      throw new Error(`package-lock.json entry "${packagePath}" must be a plain object`);
    }

    checked += 1;
    const version =
      typeof entry.version === 'string' && entry.version.length > 0 ? entry.version : '<unknown>';
    const isDev = entry.dev === true;
    const license = typeof entry.license === 'string' ? entry.license.trim() : '';

    if (!license) {
      violations.push({
        packagePath,
        version,
        dev: isDev,
        license: '<missing>',
        reason: 'missing license field',
      });
      continue;
    }

    if (isAllowedLicenseExpression(license)) {
      allowlisted += 1;
      continue;
    }

    const packageName = extractPackageName(packagePath);
    const exception =
      packageName !== null && Object.hasOwn(DEV_ONLY_EXCEPTIONS, packageName)
        ? DEV_ONLY_EXCEPTIONS[packageName]
        : undefined;

    if (exception && license === exception.license) {
      if (isDev) {
        exceptions += 1;
        continue;
      }
      violations.push({
        packagePath,
        version,
        dev: isDev,
        license,
        reason: 'dev-only exception is not allowed as a runtime dependency (dev must be true)',
      });
      continue;
    }

    violations.push({
      packagePath,
      version,
      dev: isDev,
      license,
      reason: 'license is not in the allowlist',
    });
  }

  return { checked, allowlisted, exceptions, violations };
}

export const DEFAULT_VENDOR_DIR = 'src/renderer/vendor';

const VENDOR_SOURCE_EXTENSIONS = new Set([
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.mts',
  '.cts',
  '.jsx',
  '.tsx',
  '.css',
  '.wasm',
]);

const DISALLOWED_LICENSE_PATTERNS = [
  /\bgnu (?:general|lesser|affero) public license\b/i,
  /\bmozilla public license\b/i,
  /\b(?:a|l)?gpl-[0-9]/i,
  /\bmpl-2\.0\b/i,
  /\bcreative commons\b/i,
  /\bwtfpl\b/i,
];

function isVendorSourceFile(fileName) {
  if (/\.d\.[cm]?ts$/i.test(fileName)) return false;
  return VENDOR_SOURCE_EXTENSIONS.has(extname(fileName).toLowerCase());
}

export function identifyAllowedLicenses(licenseText) {
  if (typeof licenseText !== 'string') return [];
  const normalized = licenseText.replace(/\s+/g, ' ').trim();
  if (!normalized) return [];

  for (const pattern of DISALLOWED_LICENSE_PATTERNS) {
    if (pattern.test(normalized)) {
      return [];
    }
  }

  const lower = normalized.toLowerCase();
  const matched = [];

  if (
    lower.includes('permission is hereby granted, free of charge, to any person obtaining a copy') &&
    lower.includes('the above copyright notice and this permission notice shall be included in all')
  ) {
    matched.push('MIT');
  }

  if (
    /\bapache license\b/i.test(normalized) &&
    /\bversion 2\.0\b/i.test(normalized) &&
    (/apache\.org\/licenses/i.test(normalized) ||
      /licensed under the apache license, version 2\.0/i.test(normalized))
  ) {
    matched.push('Apache-2.0');
  }

  const hasBsdBase =
    lower.includes(
      'redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met',
    ) &&
    lower.includes('redistributions of source code must retain the above copyright notice') &&
    lower.includes('redistributions in binary form must reproduce the above copyright notice');

  const hasBsd3Clause =
    hasBsdBase &&
    lower.includes('neither the name of') &&
    lower.includes(
      'may be used to endorse or promote products derived from this software without specific prior written permission',
    );

  if (hasBsd3Clause) {
    matched.push('BSD-3-Clause');
  }

  if (hasBsdBase && (!hasBsd3Clause || /\bbsd[- ]2[- ]clause\b/i.test(normalized))) {
    matched.push('BSD-2-Clause');
  }

  if (
    lower.includes(
      'permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted',
    ) &&
    lower.includes(
      'provided that the above copyright notice and this permission notice appear in all copies',
    )
  ) {
    matched.push('ISC');
  }

  return matched.filter((license) => ALLOWED_LICENSES.has(license));
}

function readNonEmptyFile(filePath) {
  if (!existsSync(filePath)) return null;
  if (!statSync(filePath).isFile()) return null;
  const content = readFileSync(filePath, 'utf8');
  return content.trim().length > 0 ? content : null;
}

function directoryContainsSourceFiles(dirPath) {
  const entries = readdirSync(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = join(dirPath, entry.name);
    if (entry.isFile() && isVendorSourceFile(entry.name)) {
      return true;
    }
    if (entry.isDirectory() && directoryContainsSourceFiles(fullPath)) {
      return true;
    }
  }
  return false;
}

function findNestedVendorDirs(dirPath) {
  const results = [];
  const entries = readdirSync(dirPath, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const fullPath = join(dirPath, entry.name);
    if (entry.name === 'vendor') {
      results.push(fullPath);
    }
    results.push(...findNestedVendorDirs(fullPath));
  }
  return results;
}

export function checkVendoredLicenses(vendorRoot) {
  if (!existsSync(vendorRoot)) {
    throw new Error(`${vendorRoot}: vendor directory not found`);
  }
  if (!statSync(vendorRoot).isDirectory()) {
    throw new Error(`${vendorRoot}: vendor path must be a directory`);
  }

  let checked = 0;
  const violations = [];
  const topLevelEntries = readdirSync(vendorRoot, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );

  for (const entry of topLevelEntries) {
    if (!entry.isDirectory()) continue;
    const pkgDir = join(vendorRoot, entry.name);
    const pkgRel = entry.name;
    checked += 1;

    const licensePath = join(pkgDir, 'LICENSE');
    const licenseContent = readNonEmptyFile(licensePath);
    if (licenseContent === null) {
      violations.push({
        path: `${pkgRel}/LICENSE`,
        license: '<missing>',
        reason: 'missing or empty LICENSE file',
      });
    } else if (identifyAllowedLicenses(licenseContent).length === 0) {
      violations.push({
        path: `${pkgRel}/LICENSE`,
        license: '<unrecognized>',
        reason: 'LICENSE text does not match an allowed license',
      });
    }

    const provenancePath = join(pkgDir, 'PROVENANCE.md');
    if (readNonEmptyFile(provenancePath) === null) {
      violations.push({
        path: `${pkgRel}/PROVENANCE.md`,
        license: '<n/a>',
        reason: 'missing or empty PROVENANCE.md file',
      });
    }

    for (const nestedVendorDir of findNestedVendorDirs(pkgDir)) {
      if (!directoryContainsSourceFiles(nestedVendorDir)) continue;
      checked += 1;
      const nestedRel = relative(vendorRoot, nestedVendorDir).replaceAll('\\', '/');
      const nestedLicensePath = join(nestedVendorDir, 'LICENSE');
      const nestedLicenseContent = readNonEmptyFile(nestedLicensePath);
      if (nestedLicenseContent === null) {
        violations.push({
          path: `${nestedRel}/LICENSE`,
          license: '<missing>',
          reason: 'missing or empty LICENSE file in nested vendor directory',
        });
      } else if (identifyAllowedLicenses(nestedLicenseContent).length === 0) {
        violations.push({
          path: `${nestedRel}/LICENSE`,
          license: '<unrecognized>',
          reason: 'LICENSE text does not match an allowed license',
        });
      }
    }
  }

  return { checked, violations };
}

export function formatVendoredViolation(violation) {
  return `FAIL vendor ${violation.path} (license=${violation.license}): ${violation.reason}`;
}

export function formatViolation(violation) {
  return `FAIL ${violation.packagePath}@${violation.version} (dev=${String(violation.dev)}, license=${violation.license}): ${violation.reason}`;
}

export function checkLockfileFile(filePath) {
  if (!existsSync(filePath)) {
    throw new Error(`${filePath}: file not found`);
  }
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(filePath, 'utf8'));
  } catch (err) {
    throw new Error(
      `${filePath}: invalid JSON (${err instanceof Error ? err.message : String(err)})`,
    );
  }
  return checkLockfileLicenses(parsed);
}

function main() {
  const args = process.argv.slice(2);
  if (args.length > 2) {
    throw new Error(
      'Usage: node scripts/check-licenses.mjs [path/to/package-lock.json] [path/to/vendor-dir]',
    );
  }
  const lockfilePath = resolve(args[0] ?? 'package-lock.json');
  const result = checkLockfileFile(lockfilePath);

  const vendorDir =
    args.length === 0
      ? resolve(DEFAULT_VENDOR_DIR)
      : args[1] !== undefined
        ? resolve(args[1])
        : null;
  const vendorResult = vendorDir !== null ? checkVendoredLicenses(vendorDir) : null;

  const totalViolations = result.violations.length + (vendorResult?.violations.length ?? 0);
  if (totalViolations > 0) {
    for (const violation of result.violations) {
      console.error(formatViolation(violation));
    }
    if (vendorResult) {
      for (const violation of vendorResult.violations) {
        console.error(formatVendoredViolation(violation));
      }
    }
    const vendorSummary =
      vendorResult !== null ? ` and ${vendorResult.checked} vendored directories` : '';
    console.error(
      `License check failed: ${totalViolations} violation(s) across ${result.checked} checked packages${vendorSummary}.`,
    );
    process.exit(1);
  }

  const vendorSummary =
    vendorResult !== null ? `, ${vendorResult.checked} vendored directories` : '';
  console.log(
    `ok: checked ${result.checked} packages (${result.allowlisted} allowlisted, ${result.exceptions} documented dev-only MPL-2.0 exceptions)${vendorSummary}`,
  );
}

const isEntryPoint =
  typeof process.argv[1] === 'string' &&
  existsSync(process.argv[1]) &&
  pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url;

if (isEntryPoint) {
  try {
    main();
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
