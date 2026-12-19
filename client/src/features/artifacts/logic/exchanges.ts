import type { RecordedBody, RecordedExchange } from '@shared/validation/ApiExchanges';
import { REDACTED } from '@shared/validation/ApiExchanges';

import { formatBytes } from './proofFrames';

export const passedWords = (summary: { readonly passed: number; readonly total: number }): string =>
  `${summary.passed} of ${summary.total} passed`;

export const isFailure = (exchange: RecordedExchange): boolean => exchange.outcome !== 'pass';

export const gotWords = (exchange: RecordedExchange): string =>
  exchange.status === null ? 'no answer' : String(exchange.status);

export const isRedacted = (value: string): boolean => value === REDACTED;

export const bodyNotice = (body: RecordedBody): string | null => {
  if (body.binary) {
    return `Binary body, ${formatBytes(body.bytes)}; not shown.`;
  }
  if (body.truncated) {
    return `Shown in part: ${formatBytes(body.bytes)} in all.`;
  }
  return null;
};
