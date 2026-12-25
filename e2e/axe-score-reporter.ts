import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { FullResult, Reporter, TestCase, TestResult } from '@playwright/test/reporter';

export const AXE_VIOLATIONS_ATTACHMENT = 'axe-violations';

interface AxeIncompleteSummary {
  nodes: number;
  ruleIds: string[];
}

interface AxeAttachmentPayload {
  violations?: unknown;
  incomplete?: unknown;
  unexpectedIncomplete?: unknown;
}

export interface AxeScoreReporterOptions {
  outputPath?: string;
  minScans?: number;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseIncompleteSummary(
  value: unknown,
  fieldName: 'incomplete' | 'unexpectedIncomplete',
  testTitle: string,
): { summary: AxeIncompleteSummary } | { error: string } {
  if (!isPlainObject(value)) {
    return {
      error: `${AXE_VIOLATIONS_ATTACHMENT} attachment for "${testTitle}" has invalid ${fieldName} field: expected object`,
    };
  }

  const { nodes, ruleIds } = value;
  if (typeof nodes !== 'number' || !Number.isInteger(nodes) || nodes < 0) {
    return {
      error: `${AXE_VIOLATIONS_ATTACHMENT} attachment for "${testTitle}" has invalid ${fieldName}.nodes value: ${String(nodes)}`,
    };
  }

  if (!Array.isArray(ruleIds) || !ruleIds.every((id): id is string => typeof id === 'string' && id.length > 0)) {
    return {
      error: `${AXE_VIOLATIONS_ATTACHMENT} attachment for "${testTitle}" has invalid ${fieldName}.ruleIds value`,
    };
  }

  if ((nodes === 0 && ruleIds.length > 0) || (nodes > 0 && (ruleIds.length === 0 || nodes < ruleIds.length))) {
    return {
      error: `${AXE_VIOLATIONS_ATTACHMENT} attachment for "${testTitle}" has inconsistent ${fieldName} counts (nodes=${nodes}, ruleIds=${ruleIds.length})`,
    };
  }

  return { summary: { nodes, ruleIds } };
}

export default class AxeScoreReporter implements Reporter {
  private readonly outputPath: string;
  private readonly minScans: number;
  private totalViolations = 0;
  private recordedCount = 0;
  private invalidReasons: string[] = [];

  constructor(options: AxeScoreReporterOptions = {}) {
    const minScans = options.minScans ?? 1;
    if (!Number.isInteger(minScans) || minScans < 1) {
      throw new Error(`AxeScoreReporter minScans must be a positive integer, received: ${String(minScans)}`);
    }
    this.outputPath = resolve(options.outputPath ?? '.scores/axe.json');
    this.minScans = minScans;
  }

  onBegin(): void {
    this.totalViolations = 0;
    this.recordedCount = 0;
    this.invalidReasons = [];
    rmSync(this.outputPath, { force: true });
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    const axeAttachments = result.attachments.filter((attachment) => attachment.name === AXE_VIOLATIONS_ATTACHMENT);
    const isExpectedFailure = test.expectedStatus === 'failed' && result.status === 'failed';

    if (result.status !== 'passed') {
      if (!isExpectedFailure || axeAttachments.length > 0) {
        this.invalidReasons.push(`test "${test.title}" ended with status "${result.status}"`);
      }
    } else if (test.expectedStatus === 'failed') {
      this.invalidReasons.push(`test "${test.title}" unexpectedly passed`);
    }

    for (const attachment of axeAttachments) {
      let raw: string | null = null;
      if (attachment.body !== undefined) {
        raw = attachment.body.toString('utf8');
      } else if (attachment.path !== undefined) {
        try {
          raw = readFileSync(attachment.path, 'utf8');
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          this.invalidReasons.push(`failed to read ${AXE_VIOLATIONS_ATTACHMENT} attachment for "${test.title}": ${message}`);
          continue;
        }
      }

      if (raw === null) {
        this.invalidReasons.push(`${AXE_VIOLATIONS_ATTACHMENT} attachment for "${test.title}" has no body or path`);
        continue;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        this.invalidReasons.push(`${AXE_VIOLATIONS_ATTACHMENT} attachment for "${test.title}" contains invalid JSON`);
        continue;
      }

      if (!isPlainObject(parsed)) {
        this.invalidReasons.push(`${AXE_VIOLATIONS_ATTACHMENT} attachment for "${test.title}" must be a JSON object`);
        continue;
      }

      const payload = parsed as AxeAttachmentPayload;
      if (typeof payload.violations !== 'number' || !Number.isInteger(payload.violations) || payload.violations < 0) {
        this.invalidReasons.push(
          `${AXE_VIOLATIONS_ATTACHMENT} attachment for "${test.title}" has invalid violations value: ${String(payload.violations)}`,
        );
        continue;
      }

      let incompleteSummary: AxeIncompleteSummary | undefined;
      if (payload.incomplete !== undefined) {
        const incompleteResult = parseIncompleteSummary(payload.incomplete, 'incomplete', test.title);
        if ('error' in incompleteResult) {
          this.invalidReasons.push(incompleteResult.error);
          continue;
        }
        incompleteSummary = incompleteResult.summary;
      }

      let unexpectedSummary: AxeIncompleteSummary | undefined;
      if (payload.unexpectedIncomplete !== undefined) {
        const unexpectedResult = parseIncompleteSummary(
          payload.unexpectedIncomplete,
          'unexpectedIncomplete',
          test.title,
        );
        if ('error' in unexpectedResult) {
          this.invalidReasons.push(unexpectedResult.error);
          continue;
        }
        unexpectedSummary = unexpectedResult.summary;
      }

      if (incompleteSummary !== undefined && incompleteSummary.nodes > 0 && unexpectedSummary === undefined) {
        this.invalidReasons.push(
          `${AXE_VIOLATIONS_ATTACHMENT} attachment for "${test.title}" reported incomplete checks without unexpectedIncomplete metadata`,
        );
        continue;
      }

      if (
        incompleteSummary !== undefined &&
        unexpectedSummary !== undefined &&
        unexpectedSummary.nodes > incompleteSummary.nodes
      ) {
        this.invalidReasons.push(
          `${AXE_VIOLATIONS_ATTACHMENT} attachment for "${test.title}" has unexpectedIncomplete.nodes (${unexpectedSummary.nodes}) exceeding incomplete.nodes (${incompleteSummary.nodes})`,
        );
        continue;
      }

      if (unexpectedSummary !== undefined && unexpectedSummary.nodes > 0) {
        this.invalidReasons.push(
          `${AXE_VIOLATIONS_ATTACHMENT} attachment for "${test.title}" reported ${unexpectedSummary.nodes} unexpected incomplete node(s): ${unexpectedSummary.ruleIds.join(', ')}`,
        );
        continue;
      }

      this.totalViolations += payload.violations;
      this.recordedCount += 1;
    }
  }

  onEnd(result: FullResult): void {
    const reasons: string[] = [];
    if (result.status !== 'passed') {
      reasons.push(`test run ended with status "${result.status}"`);
    }
    reasons.push(...this.invalidReasons);
    if (this.recordedCount < this.minScans) {
      reasons.push(`recorded ${this.recordedCount} axe scan(s), below required minimum of ${this.minScans}`);
    }

    // Withhold .scores/axe.json on any incomplete, failed, skipped, or malformed run so
    // scripts/check-scores.mjs fails on a missing metric instead of reporting a false-green 0.
    if (reasons.length > 0) {
      console.error(`AxeScoreReporter: withholding ${this.outputPath} (${reasons.join('; ')})`);
      return;
    }

    mkdirSync(dirname(this.outputPath), { recursive: true });
    const score = {
      'axe.violations': {
        value: this.totalViolations,
        better: 'lower',
      },
      'axe.scans': {
        value: this.recordedCount,
        better: 'higher',
      },
    };
    writeFileSync(this.outputPath, JSON.stringify(score, null, 2) + '\n');
  }
}
