import type { Query, SDKResultMessage, WarmQuery } from '@anthropic-ai/claude-agent-sdk';
import Session from '../../database/models/Session';
import { trackMainFrame } from './mainFrame';
import { contextEvent } from './contextTracker';
import { classifyRunError, TurnError } from './runError';
import { stallNotice, unrecordedUsageNotice } from './turnNotice';
import { isCommandLifecycle } from './commandLifecycle';
import { trackDelivery } from './turnDelivery';
import { addResult } from './runOutcome';
import { recordUsageWithRetry } from './retriedUsage';
import type { Outcome } from './runOutcome';
import type { TurnInput } from './turnInput';
import type { TurnResult, TurnRun } from './turnTypes';

const usd = (micros: number): number => micros / 1_000_000;

const finishTurn = async (
  { first: m, last, errored, cancelled, turnMicros, totalMicros, tokens, durationMs }: Outcome,
  run: TurnRun,
  undelivered: TurnResult['undelivered'],
  unrecorded: Array<string>,
): Promise<TurnResult> => {
  const { session, emit } = run;
  run.stream.close();
  const used = run.context.used();
  const max = run.context.window();
  if (used === null) {
    await Session.update({ updatedAt: new Date() }, { where: { id: session.id } });
  } else {
    await Session.update(
      { contextTokens: used, contextWindow: max },
      { where: { id: session.id } },
    );
    emit(contextEvent(used, max));
  }
  emit({ type: 'cost', turnUsd: usd(turnMicros), totalUsd: usd(totalMicros) });
  const notice = run.models.noticeFor(m);
  if (notice !== null) {
    console.warn(
      `Session ${session.id}: ${notice.kind}, requested ${notice.requestedModel ?? 'unknown'}, actual ${notice.actualModel ?? 'unknown'}`,
    );
    emit(notice);
  }
  const missNotice = await run.requests.finish();
  if (missNotice !== null) {
    console.warn(`Session ${session.id}: cacheMiss. ${missNotice.message}`);
    emit(missNotice);
  }
  if (unrecorded.length > 0) emit(unrecordedUsageNotice(unrecorded));
  const stalled = run.stalled() && cancelled;
  if (stalled) emit(stallNotice());
  const failed = !cancelled && errored !== null;
  if (failed) {
    console.error(`Session ${session.id}: run ${run.runId} ended with an error result`, {
      subtype: errored.subtype,
      terminalReason: errored.terminal_reason,
      errors: errored.subtype === 'success' ? errored.result : errored.errors,
      apiErrorStatus: errored.subtype === 'success' ? errored.api_error_status : undefined,
    });
  }
  return {
    blocks: run.stream.blocks,
    resultUuid: last.uuid,
    isError: failed,
    failure: failed ? classifyRunError({ result: errored }) : null,
    cancelled,
    terminalReason: (cancelled ? last : (errored ?? last)).terminal_reason ?? null,
    turnUsd: usd(turnMicros),
    totalUsd: usd(totalMicros),
    tokens,
    durationMs,
    contextUsed: used,
    contextMax: max,
    undelivered,
    systemPrompt: run.systemPrompt,
    stalled,
    contextNudgeTokens: run.contextNudgeTokens,
    contextNudged: run.nudgesTaken.has('context'),
  };
};

const readStream = async (response: Query, run: TurnRun): Promise<TurnResult> => {
  const results: { outcome: Outcome | null } = { outcome: null };
  const unrecorded: Array<string> = [];
  const noteResult = async (m: SDKResultMessage): Promise<void> => {
    const { spent, recorded } = await recordUsageWithRetry(
      async () => run.record(m, run.session),
      m,
      run.session.id,
      results.outcome?.totalMicros ?? 0,
    );
    if (!recorded) unrecorded.push(m.uuid);
    results.outcome = addResult(results.outcome, m, spent);
  };
  const taken: { list: TurnResult['undelivered'] | null } = { list: null };
  const settle = (): void => {
    run.control.finish();
    taken.list ??= [...run.pending].map(([id, text]) => ({ id, text }));
    run.pending.clear();
  };
  let draining = false;
  try {
    for await (const m of response) {
      run.watch.note(m);
      if (isCommandLifecycle(m)) {
        trackDelivery(m, run, draining);
        continue;
      }
      if (m.type === 'result') {
        if (draining) run.drain.close();
        await noteResult(m);
        if (run.pending.size === 0 || results.outcome?.cancelled === true) {
          settle();
          break;
        }
        draining = true;
        run.closeInput();
        continue;
      }
      if (draining) {
        run.drain.note(m);
        continue;
      }
      trackMainFrame(m, run);
    }
  } catch (error) {
    if (results.outcome === null) throw error;
    if (!run.aborted()) console.error(`Session ${run.session.id}: read after result failed`, error);
  }
  const { outcome } = results;
  if (outcome === null) {
    throw new TurnError('The query ended without a result message', { kind: 'no_result' });
  }
  settle();
  const cancelled = outcome.cancelled || (draining && run.aborted());
  return finishTurn({ ...outcome, cancelled }, run, taken.list ?? [], unrecorded);
};

export const openQuery = (warmup: WarmQuery, input: TurnInput): Query => {
  try {
    return warmup.query(input.iterable);
  } catch (e) {
    warmup.close();
    throw e;
  }
};

export const consume = async (response: Query, run: TurnRun): Promise<TurnResult> => {
  try {
    run.control.attach(response);
    return await readStream(response, run);
  } finally {
    response.close();
  }
};
