import { describe, expect, test } from 'bun:test';
import type { TaskStatus } from '../../shared/validation/Board';
import { rollUpPlans } from '../modules/board/planRollup';
import type { OwnCards, RollupPlan } from '../modules/board/planRollup';

const plan = (id: number, parentPlanId: number | null, status: TaskStatus): RollupPlan => ({
  id,
  parentPlanId,
  status,
});

const cards = (total: number, started: number, done: number): OwnCards => ({
  total,
  started,
  done,
});

describe('rollUpPlans', () => {
  test.each<[string, Array<RollupPlan>, Array<[number, OwnCards]>, unknown]>([
    [
      'a parent of a plan with a started card reads doing, counting only its descendants',
      [plan(1, null, 'backlog'), plan(2, 1, 'backlog'), plan(3, 2, 'backlog')],
      [[3, cards(2, 1, 0)]],
      [
        [1, { state: 'doing', cards: 2, cardsDone: 0 }],
        [2, { state: 'doing', cards: 2, cardsDone: 0 }],
        [3, { state: 'doing', cards: 2, cardsDone: 0 }],
      ],
    ],
    [
      'a parked plan reads not started whatever its cards say, its parent still counts them',
      [plan(1, null, 'backlog'), plan(2, 1, 'parked')],
      [[2, cards(1, 1, 1)]],
      [
        [1, { state: 'done', cards: 1, cardsDone: 1 }],
        [2, { state: 'notStarted', cards: 1, cardsDone: 1 }],
      ],
    ],
    [
      'a plan with nothing to count reads from its stored status, a done one as done',
      [plan(1, null, 'done'), plan(2, null, 'inProgress'), plan(3, null, 'cancelled')],
      [],
      [
        [1, { state: 'done', cards: 0, cardsDone: 0 }],
        [2, { state: 'doing', cards: 0, cardsDone: 0 }],
        [3, { state: 'notStarted', cards: 0, cardsDone: 0 }],
      ],
    ],
    [
      'one open card keeps a plan with a done card from reading done',
      [plan(1, null, 'inProgress'), plan(2, 1, 'done')],
      [
        [1, cards(1, 0, 0)],
        [2, cards(1, 1, 1)],
      ],
      [
        [1, { state: 'doing', cards: 2, cardsDone: 1 }],
        [2, { state: 'done', cards: 1, cardsDone: 1 }],
      ],
    ],
  ])(
    'Medium: %s (catches: a rollup reading the wrong state at a boundary)',
    (_name, plans, own, expected) => {
      expect([...rollUpPlans(plans, new Map(own))]).toEqual(expected as never);
    },
  );
});
