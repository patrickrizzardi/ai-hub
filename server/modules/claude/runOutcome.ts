import type { SDKResultMessage } from '@anthropic-ai/claude-agent-sdk';
import { isCancelledResult, isErrorResult } from './usage';
import type { RecordedUsage, TurnTokens } from './usage';

/*
 * What a run's results add up to. A run is the turn's own result and, when a message was pushed as
 * it ended and the CLI ran it as a turn of its own, that turn's result after it; every result is
 * recorded as usage as it arrives (usage.ts trackUsage) and then taken in here. `first` is the
 * turn's own result, the one the model notice is read from; `last` decides resultUuid; any errored
 * one makes the run an error (`errored` is the latest of them, so a clean result after it does not
 * hide it) and any cancelled one cancels it. The spend and duration are the results' added up, so
 * a turn's duration pairs with its tokens; `totalMicros` is the session's running total after the
 * latest result.
 */
export interface Outcome {
  first: SDKResultMessage;
  last: SDKResultMessage;
  errored: SDKResultMessage | null;
  cancelled: boolean;
  turnMicros: number;
  totalMicros: number;
  tokens: TurnTokens;
  durationMs: number;
}

// The outcome after one more result, which has been recorded as `spent`; `outcome` is null for the
// run's first result.
export const addResult = (
  outcome: Outcome | null,
  m: SDKResultMessage,
  spent: RecordedUsage,
): Outcome => {
  const before: Outcome = outcome ?? {
    first: m,
    last: m,
    errored: null,
    cancelled: false,
    turnMicros: 0,
    totalMicros: 0,
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    durationMs: 0,
  };
  return {
    first: before.first,
    last: m,
    errored: isErrorResult(m) ? m : before.errored,
    cancelled: before.cancelled || isCancelledResult(m),
    turnMicros: before.turnMicros + spent.turnMicros,
    totalMicros: spent.totalMicros,
    tokens: {
      input: before.tokens.input + spent.turnTokens.input,
      output: before.tokens.output + spent.turnTokens.output,
      cacheRead: before.tokens.cacheRead + spent.turnTokens.cacheRead,
      cacheWrite: before.tokens.cacheWrite + spent.turnTokens.cacheWrite,
    },
    durationMs: before.durationMs + m.duration_ms,
  };
};
