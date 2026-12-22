// Shared strict validation and comparison helpers for Katha score files.
// Each score file is a plain JSON object mapping metric names to
// { "value": finite number, "better": "higher" | "lower" }.
import { existsSync, readFileSync } from 'node:fs';

const VALID_BETTER = new Set(['higher', 'lower']);
const EPSILON = 1e-9;

export function isPlainObject(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function validateScoreEntry(metric, score, source) {
  if (!isPlainObject(score)) {
    throw new Error(`${source}: ${metric} must be a plain object with "value" and "better"`);
  }
  if (!Number.isFinite(score.value)) {
    throw new Error(`${source}: ${metric} needs a finite numeric "value"`);
  }
  if (!VALID_BETTER.has(score.better)) {
    throw new Error(`${source}: ${metric} needs "better": "higher" or "lower"`);
  }
}

export function validateScoreMap(data, source) {
  if (!isPlainObject(data)) {
    throw new Error(`${source}: expected a plain JSON object`);
  }
  for (const [metric, score] of Object.entries(data)) {
    validateScoreEntry(metric, score, source);
  }
  return data;
}

export function parseScoreJson(raw, source) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`${source}: invalid JSON (${err instanceof Error ? err.message : String(err)})`);
  }
  return validateScoreMap(parsed, source);
}

export function readScoreFile(filePath) {
  if (!existsSync(filePath)) {
    throw new Error(`${filePath}: file not found`);
  }
  const raw = readFileSync(filePath, 'utf8');
  return parseScoreJson(raw, filePath);
}

export function isWorse(currentValue, referenceValue, better) {
  return better === 'lower'
    ? currentValue > referenceValue + EPSILON
    : currentValue < referenceValue - EPSILON;
}

export function isBetter(currentValue, referenceValue, better) {
  return better === 'lower'
    ? currentValue < referenceValue - EPSILON
    : currentValue > referenceValue + EPSILON;
}
