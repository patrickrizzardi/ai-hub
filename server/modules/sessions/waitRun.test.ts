import { describe, expect, test } from 'bun:test';
import { openQuestion } from './questions';
import type { Question } from './questions';
import { runWait } from './waitRun';

const waitOf = async (sessionId: string, signal: AbortSignal | undefined) =>
  runWait(
    { userId: 1, sessionId },
    { ids: [], observed: new Set(), until: 'all', signal, waitMs: 1000 },
  );

describe('a question a wait returns', () => {
  // Medium tier (the ask flow). Bug caught (Card #1090): a wait cut off by its caller's cancel
  // marked the question it returned as delivered, so the asker was told its question had reached the
  // dispatcher when the result never did.
  const rows: Array<[string, boolean, Question['state']]> = [
    ['is delivered once the wait returned it', false, 'delivered'],
    ['stays open when the wait was cut off', true, 'open'],
  ];
  test.each(rows)('%s', async (_name, cutOff, state) => {
    const answererId = crypto.randomUUID();
    const opened = openQuestion({
      askerId: crypto.randomUUID(),
      askerName: 'Worker',
      answererId,
      text: 'which file?',
      attachmentIds: [],
    });
    const cancel = new AbortController();
    if (cutOff) cancel.abort();
    const entries = await waitOf(answererId, cancel.signal);
    expect(entries.map((entry) => entry.state)).toEqual(['question']);
    expect(opened?.question.state).toBe(state);
  });
});
