// Checks every package in package-lock.json against Katha's license allowlist
// (CLAUDE.md: MIT, Apache-2.0, BSD-2-Clause, BSD-3-Clause, ISC, and SPDX expressions
// composed solely of allowed licenses), plus an explicit dev-only MPL-2.0 exception list
// for test and build tools. Runs completely offline using Node 22 built-in modules only.
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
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

export const DEV_ONLY_EXCEPTIONS = Object.freeze({
  '@axe-core/playwright': Object.freeze({ license: 'MPL-2.0', reason: AXE_REASON }),
  'axe-core': Object.freeze({ license: 'MPL-2.0', reason: AXE_REASON }),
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
  if (args.length > 1) {
    throw new Error('Usage: node scripts/check-licenses.mjs [path/to/package-lock.json]');
  }
  const lockfilePath = resolve(args[0] ?? 'package-lock.json');
  const result = checkLockfileFile(lockfilePath);

  if (result.violations.length > 0) {
    for (const violation of result.violations) {
      console.error(formatViolation(violation));
    }
    console.error(
      `License check failed: ${result.violations.length} violation(s) across ${result.checked} checked packages.`,
    );
    process.exit(1);
  }

  console.log(
    `ok: checked ${result.checked} packages (${result.allowlisted} allowlisted, ${result.exceptions} documented dev-only MPL-2.0 exceptions)`,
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
