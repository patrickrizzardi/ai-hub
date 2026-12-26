export interface QueryLimits {
  deadlineMs: number;
  maxRows: number;
  maxBytes: number;
  maxCellChars: number;
  connectTimeoutMs: number;
}

export const DEFAULT_LIMITS: QueryLimits = {
  deadlineMs: 60_000,
  maxRows: 500,
  maxBytes: 256 * 1024,
  maxCellChars: 4000,
  connectTimeoutMs: 15_000,
};

export const STATEMENT_GRACE_MS = 10_000;

export const STOP_TIMEOUT_MS = 5000;
