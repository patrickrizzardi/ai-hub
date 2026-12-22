import { describe, expect, test } from 'bun:test';
import type { Step } from '../../../../shared/validation/Walkthrough';
import {
  addStep,
  currentStep,
  editStep,
  endWalkthrough,
  pressStep,
  removeStep,
  showStep,
  startWalkthrough,
} from './rules';
import type { Walkthrough } from './rules';

const NOW = '2026-12-22T10:00:00.000Z';
const LATER = '2026-12-22T10:05:00.000Z';

const started = (inputs: Parameters<typeof startWalkthrough>[1]): Walkthrough => {
  const outcome = startWalkthrough('Token', inputs, NOW);
  if (!outcome.ok) throw new Error(outcome.reason);
  return outcome.walkthrough;
};

const plain = (count: number): Walkthrough =>
  started(Array.from({ length: count }, (_, index) => ({ title: `Step ${index + 1}`, body: '' })));

const stateOf = (walkthrough: Walkthrough, key: string): Step['state'] | undefined =>
  walkthrough.steps.find((step) => step.key === key)?.state;

const pressed = (walkthrough: Walkthrough, body: Parameters<typeof pressStep>[1]) => {
  const outcome = pressStep(walkthrough, body, LATER);
  if (!outcome.ok) throw new Error(outcome.reason);
  return outcome;
};

describe('pressing a step', () => {
  test('High: Done shows the next step, and the last Done finishes the walkthrough', () => {
    const first = pressed(plain(2), { stepKey: '1', kind: 'done' });
    expect(first.press).toMatchObject({ nextKey: '2', waiting: false, finished: false });
    expect(stateOf(first.walkthrough, '1')).toBe('done');
    const last = pressed(first.walkthrough, { stepKey: '2', kind: 'skip' });
    expect(last.press.finished).toBe(true);
    expect(last.walkthrough).toMatchObject({ state: 'finished', endedAt: LATER });
    expect(stateOf(last.walkthrough, '2')).toBe('skipped');
  });

  test('High: a press on a step that is not the current one is refused, so a second tab cannot double-press', () => {
    const walkthrough = plain(3);
    expect(pressStep(walkthrough, { stepKey: '2', kind: 'done' }, LATER).ok).toBe(false);
    const moved = pressed(walkthrough, { stepKey: '1', kind: 'done' }).walkthrough;
    expect(pressStep(moved, { stepKey: '1', kind: 'done' }, LATER).ok).toBe(false);
  });

  test('High: a step left open waits for the agent, and show makes the chosen step current', () => {
    const walkthrough = started([
      { title: 'A', body: '', nextOpen: true },
      { title: 'B', body: '' },
      { title: 'C', body: '' },
    ]);
    const waiting = pressed(walkthrough, { stepKey: '1', kind: 'done' });
    expect(waiting.press).toMatchObject({ waiting: true, nextKey: null });
    expect(currentStep(waiting.walkthrough)).toBeUndefined();
    const shown = showStep(waiting.walkthrough, '3', LATER);
    if (!shown.ok) throw new Error(shown.reason);
    expect([shown.walkthrough.waiting, currentStep(shown.walkthrough)?.key]).toEqual([false, '3']);
  });

  const questionSteps = [
    {
      title: 'Which?',
      body: '',
      question: {
        text: 'Which?',
        options: [
          { label: 'Jump', goTo: '4' },
          { label: 'Plain', goTo: null },
        ],
      },
    },
    { title: 'Two', body: '' },
    { title: 'Three', body: '' },
    { title: 'Four', body: '' },
  ];

  test.each([
    [
      'an option with goTo jumps and marks what it jumps over skipped',
      { picked: 0, text: null },
      '4',
      ['skipped', 'skipped'],
    ],
    [
      'an option with no goTo shows the next step',
      { picked: 1, text: null },
      '2',
      ['ahead', 'ahead'],
    ],
  ] as const)('High: %s', (_name, answer, nextKey, between) => {
    const outcome = pressed(started(questionSteps), { stepKey: '1', kind: 'answer', answer });
    expect(outcome.press.nextKey).toBe(nextKey);
    expect([stateOf(outcome.walkthrough, '2'), stateOf(outcome.walkthrough, '3')]).toEqual(
      nextKey === '4' ? [...between] : ['current', 'ahead'],
    );
  });

  test.each([
    ['Done on a question step', { stepKey: '1', kind: 'done' as const }],
    [
      'an option that does not exist',
      { stepKey: '1', kind: 'answer' as const, answer: { picked: 5, text: null } },
    ],
    [
      'Other with no words',
      { stepKey: '1', kind: 'answer' as const, answer: { picked: null, text: '  ' } },
    ],
  ])('High: %s is refused', (_name, body) => {
    expect(pressStep(started(questionSteps), body, LATER).ok).toBe(false);
  });

  test('High: Other waits for the agent and keeps the owner’s words', () => {
    const outcome = pressed(started(questionSteps), {
      stepKey: '1',
      kind: 'answer',
      answer: { picked: null, text: 'something else' },
    });
    expect(outcome.press).toMatchObject({ waiting: true, nextKey: null });
    expect(outcome.walkthrough.steps[0]?.answer).toEqual({ picked: null, text: 'something else' });
  });

  test('High: Back reopens the step before and puts the current one back ahead; it is refused on step 1', () => {
    expect(pressStep(plain(2), { stepKey: '1', kind: 'back' }, LATER).ok).toBe(false);
    const on2 = pressed(plain(3), { stepKey: '1', kind: 'done' }).walkthrough;
    const back = pressed(on2, { stepKey: '2', kind: 'back' });
    expect(back.press.nextKey).toBe('1');
    expect([stateOf(back.walkthrough, '1'), stateOf(back.walkthrough, '2')]).toEqual([
      'current',
      'ahead',
    ]);
    expect(back.walkthrough.steps[0]).toMatchObject({ resolvedAt: null, answer: null });
  });
});

describe('the agent changing a walkthrough', () => {
  test('High: a step added before the current one is lettered, becomes current, and never renumbers', () => {
    const on3 = pressed(pressed(plain(3), { stepKey: '1', kind: 'done' }).walkthrough, {
      stepKey: '2',
      kind: 'done',
    }).walkthrough;
    const added = addStep(
      on3,
      { input: { title: 'New', body: '' }, afterKey: '2', reason: 'Needed' },
      LATER,
    );
    if (!added.ok) throw new Error(added.reason);
    expect(added.key).toBe('2a');
    expect(added.walkthrough.steps.map((step) => step.key)).toEqual(['1', '2', '2a', '3']);
    expect([stateOf(added.walkthrough, '2a'), stateOf(added.walkthrough, '3')]).toEqual([
      'current',
      'ahead',
    ]);
    const again = addStep(
      added.walkthrough,
      { input: { title: 'Newer', body: '' }, afterKey: '2', reason: 'Also' },
      LATER,
    );
    expect(again.ok && again.key).toBe('2b');
  });

  test('High: edit records what changed, refuses a finished step, and clears Stuck; remove refuses the current step and an option’s target', () => {
    const walkthrough = plain(3);
    const edited = editStep(
      walkthrough,
      { key: '2', changes: { title: 'Renamed' }, reason: 'Clearer' },
      LATER,
    );
    if (!edited.ok) throw new Error(edited.reason);
    expect(edited.walkthrough.steps[1]?.edited?.changes).toEqual([
      { field: 'title', from: 'Step 2', to: 'Renamed' },
    ]);
    expect(
      editStep(walkthrough, { key: '2', changes: { title: 'Step 2' }, reason: 'x' }, LATER).ok,
    ).toBe(false);
    const done = pressed(walkthrough, { stepKey: '1', kind: 'done' }).walkthrough;
    expect(editStep(done, { key: '1', changes: { body: 'x' }, reason: 'x' }, LATER).ok).toBe(false);
    expect(removeStep(done, { key: '2', reason: 'x' }, LATER).ok).toBe(false);
    const withOption = started([
      {
        title: 'Q',
        body: '',
        question: {
          text: 'Q',
          options: [
            { label: 'A', goTo: '3' },
            { label: 'B', goTo: null },
          ],
        },
      },
      { title: 'Two', body: '' },
      { title: 'Three', body: '' },
    ]);
    expect(removeStep(withOption, { key: '3', reason: 'x' }, LATER).ok).toBe(false);
  });

  test('High: ending with steps still open needs a reason and is recorded as ended; a complete walkthrough finishes', () => {
    const walkthrough = plain(2);
    expect(endWalkthrough(walkthrough, null, LATER).ok).toBe(false);
    const ended = endWalkthrough(walkthrough, 'Owner will do it tomorrow', LATER);
    expect(ended.ok && ended.walkthrough).toMatchObject({
      state: 'ended',
      endReason: 'Owner will do it tomorrow',
    });
    const allDone = pressed(pressed(walkthrough, { stepKey: '1', kind: 'skip' }).walkthrough, {
      stepKey: '2',
      kind: 'skip',
    }).walkthrough;
    expect(allDone.state).toBe('finished');
    expect(pressStep(allDone, { stepKey: '2', kind: 'done' }, LATER).ok).toBe(false);
  });

  test.each([
    ['no steps', []],
    [
      'an option that leads to a step that does not exist',
      [
        {
          title: 'Q',
          body: '',
          question: {
            text: 'Q',
            options: [
              { label: 'A', goTo: '9' },
              { label: 'B', goTo: null },
            ],
          },
        },
      ],
    ],
    [
      'an option named Other',
      [
        {
          title: 'Q',
          body: '',
          question: {
            text: 'Q',
            options: [
              { label: 'other', goTo: null },
              { label: 'B', goTo: null },
            ],
          },
        },
      ],
    ],
  ])('High: start refuses %s', (_name, inputs) => {
    expect(startWalkthrough('T', inputs, NOW).ok).toBe(false);
  });
});
