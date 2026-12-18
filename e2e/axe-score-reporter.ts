import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { FullResult, Reporter, TestCase, TestResult } from '@playwright/test/reporter';

export const AXE_VIOLATIONS_ATTACHMENT = 'axe-violations';

interface AxeAttachmentPayload {
  violations?: unknown;
}

interface AxeScoreReporterOptions {
  outputPath?: string;
}

export default class AxeScoreReporter implements Reporter {
  private readonly outputPath: string;
  private totalViolations = 0;
  private recordedCount = 0;

  constructor(options: AxeScoreReporterOptions = {}) {
    this.outputPath = resolve(options.outputPath ?? '.scores/axe.json');
  }

  onBegin(): void {
    this.totalViolations = 0;
    this.recordedCount = 0;
    rmSync(this.outputPath, { force: true });
  }

  onTestEnd(_test: TestCase, result: TestResult): void {
    for (const attachment of result.attachments) {
      if (attachment.name !== AXE_VIOLATIONS_ATTACHMENT) {
        continue;
      }

      const raw =
        attachment.body !== undefined
          ? attachment.body.toString('utf8')
          : attachment.path !== undefined
            ? readFileSync(attachment.path, 'utf8')
            : null;
      if (raw === null) {
        continue;
      }

      let parsed: AxeAttachmentPayload;
      try {
        parsed = JSON.parse(raw) as AxeAttachmentPayload;
      } catch {
        continue;
      }

      if (typeof parsed.violations === 'number' && Number.isFinite(parsed.violations) && parsed.violations >= 0) {
        this.totalViolations += parsed.violations;
        this.recordedCount += 1;
      }
    }
  }

  onEnd(_result: FullResult): void {
    // Skip writing .scores/axe.json if no axe attachments were recorded so
    // scripts/check-scores.mjs fails on a missing metric instead of reporting 0.
    if (this.recordedCount === 0) {
      return;
    }

    mkdirSync(dirname(this.outputPath), { recursive: true });
    const score = {
      'axe.violations': {
        value: this.totalViolations,
        better: 'lower',
      },
    };
    writeFileSync(this.outputPath, JSON.stringify(score, null, 2) + '\n');
  }
}
