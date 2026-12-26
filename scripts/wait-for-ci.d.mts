export const DEFAULT_CHECK_NAME: string;
export const DEFAULT_INTERVAL_MS: number;
export const DEFAULT_TIMEOUT_MS: number;

export interface CheckRunLike {
  readonly id?: number;
  readonly name?: string;
  readonly status?: string;
  readonly conclusion?: string | null;
}

export interface CheckRunEvaluation {
  readonly state: 'pending' | 'passed' | 'failed';
  readonly detail: string;
}

export interface WaitForCiCheckOptions {
  readonly repository: string;
  readonly sha: string;
  readonly token?: string;
  readonly checkName?: string;
  readonly intervalMs?: number;
  readonly timeoutMs?: number;
  readonly fetchFn?: (
    url: string,
    init?: { readonly headers?: Record<string, string> },
  ) => Promise<{ readonly ok: boolean; readonly status: number; json(): Promise<unknown> }>;
  readonly sleepFn?: (ms: number) => Promise<void>;
  readonly nowFn?: () => number;
  readonly logFn?: (message: string) => void;
}

export function evaluateCheckRuns(
  checkRuns: readonly CheckRunLike[] | undefined,
  checkName?: string,
): CheckRunEvaluation;

export function waitForCiCheck(options: WaitForCiCheckOptions): Promise<CheckRunEvaluation>;
