import { describe, expect, test } from 'bun:test';
import {
  anchorOf,
  fitScale,
  initialsOf,
  shapeFromDrag,
  shiftShape,
  thinPoints,
} from './viewerMarks/geometry';
import {
  clockOf,
  editBodyOf,
  editedLabel,
  failureOf,
  secondsLeftOf,
  withAnchor,
} from './viewerMarks/editLogic';
import {
  GUEST_ID_KEY,
  GUEST_NAME_KEY,
  cleanName,
  openGuestKeeper,
} from './viewerMarks/guestStorage';
import type { StorageLike } from './viewerMarks/guestStorage';
import { parseListed } from './viewerMarks/listParse';
import { badgeText, badgeWord, nextNumber } from './viewerMarks/badgeNumbers';

const circle = {
  type: 'circle',
  points: [
    { x: 1, y: 2 },
    { x: 30, y: 40 },
  ],
};
const listed = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  source: 'external',
  author: 'verified',
  authorName: 'dana.kowalski',
  mine: false,
  email: 'dana.kowalski@northwind-legal.com',
  number: null,
  frame: 1,
  shape: circle,
  comment: 'Too tight',
  ...overrides,
});

describe('High: the shape a drag makes on a shared page', () => {
  test('a drag under 8 px makes no circle or arrow, and a click makes a pin', () => {
    const tiny = [
      { x: 0, y: 0 },
      { x: 5, y: 5 },
    ];
    expect(shapeFromDrag('circle', tiny)).toBeNull();
    expect(shapeFromDrag('arrow', tiny)).toBeNull();
    expect(shapeFromDrag('pin', [{ x: 3, y: 4 }])).toEqual({
      type: 'pin',
      points: [{ x: 3, y: 4 }],
    });
    expect(
      shapeFromDrag('circle', [
        { x: 0, y: 0 },
        { x: 20, y: 30 },
      ])?.type,
    ).toBe('circle');
  });

  test('a freehand stroke needs 3 points and a spread of 8 px', () => {
    expect(
      shapeFromDrag('freehand', [
        { x: 0, y: 0 },
        { x: 20, y: 0 },
      ]),
    ).toBeNull();
    expect(
      shapeFromDrag('freehand', [
        { x: 0, y: 0 },
        { x: 4, y: 0 },
        { x: 9, y: 1 },
      ])?.points,
    ).toHaveLength(3);
  });

  test('thinning keeps the ends and at most the limit', () => {
    const stroke = Array.from({ length: 100 }, (_unused, order) => ({ x: order, y: 0 }));
    const kept = thinPoints(stroke, 10);
    expect(kept).toHaveLength(10);
    expect(kept[0]).toEqual({ x: 0, y: 0 });
    expect(kept[9]).toEqual({ x: 99, y: 0 });
    expect(thinPoints(stroke.slice(0, 4), 10)).toHaveLength(4);
  });

  test('a page wider than its box is scaled down to fit, and never up', () => {
    expect(fitScale(720, 1440)).toBe(0.5);
    expect(fitScale(2000, 1440)).toBe(1);
    expect(fitScale(0, 1440)).toBe(1);
  });

  test('the anchor of an arrow is its head, and the initials follow the hub', () => {
    expect(
      anchorOf({
        type: 'arrow',
        points: [
          { x: 0, y: 0 },
          { x: 9, y: 9 },
        ],
      }),
    ).toEqual({
      x: 9,
      y: 9,
    });
    expect(initialsOf('dana.kowalski@northwind-legal.com')).toBe('DK');
    expect(initialsOf('sam@vpm.solutions')).toBe('SA');
  });
});

describe('High: what the viewer accepts from the marks list', () => {
  test('takes a good list, with the author email of an outside mark', () => {
    const parsed = parseListed({ setting: 'write', marks: [listed()] }, 2);
    expect(parsed?.setting).toBe('write');
    expect(parsed?.marks[0]).toMatchObject({
      source: 'external',
      email: 'dana.kowalski@northwind-legal.com',
    });
  });

  test('refuses a list with one bad mark, a frame outside the share, an unknown source or shape, or no setting', () => {
    expect(parseListed({ setting: 'read', marks: [listed(), listed({ frame: 3 })] }, 2)).toBeNull();
    expect(parseListed({ setting: 'read', marks: [listed({ source: 'admin' })] }, 2)).toBeNull();
    expect(
      parseListed(
        { setting: 'read', marks: [listed({ shape: { type: 'star', points: [{ x: 1, y: 1 }] } })] },
        2,
      ),
    ).toBeNull();
    expect(
      parseListed(
        {
          setting: 'read',
          marks: [listed({ shape: { type: 'pin', points: [{ x: 'a', y: 1 }] } })],
        },
        2,
      ),
    ).toBeNull();
    expect(parseListed({ setting: 'hidden', marks: [] }, 2)).toBeNull();
    expect(parseListed({ marks: [] }, 2)).toBeNull();
  });
});

describe('High: a mark follows the element it was drawn on', () => {
  const plain = { ...circle, type: 'circle' as const };
  const anchored = { ...plain, anchor: { x: 100, y: 50 } };

  // Bug: a centred page moves under a mark drawn at another window width, so the mark floats off
  // its target.
  test('moves every point by how far the element moved, and keeps the new place as its anchor', () => {
    expect(shiftShape(anchored, { x: 40, y: 70 })).toEqual({
      type: 'circle',
      points: [
        { x: -59, y: 22 },
        { x: -30, y: 60 },
      ],
      anchor: { x: 40, y: 70 },
    });
  });

  test('leaves a mark with no anchor, or whose element was not found, where it was drawn', () => {
    expect(shiftShape(plain, { x: 40, y: 70 })).toBe(plain);
    expect(shiftShape(anchored, undefined)).toBe(anchored);
    expect(shiftShape(anchored, { x: 100, y: 50 })).toBe(anchored);
  });

  test('the list keeps an anchor and the element it names, and refuses one that is not a point', () => {
    const parsed = parseListed(
      {
        setting: 'read',
        marks: [listed({ shape: anchored, elementSelector: 'h2.ph', elementSnippet: 'Insights' })],
      },
      1,
    );
    expect(parsed?.marks[0]).toMatchObject({
      shape: anchored,
      elementSelector: 'h2.ph',
      elementSnippet: 'Insights',
    });
    expect(
      parsed?.marks[0] && parseListed({ setting: 'read', marks: [listed()] }, 1)?.marks[0],
    ).toMatchObject({
      elementSelector: null,
      elementSnippet: null,
    });
    expect(
      parseListed(
        { setting: 'read', marks: [listed({ shape: { ...circle, anchor: { x: 'a', y: 1 } } })] },
        1,
      ),
    ).toBeNull();
  });
});

describe('High: what a viewer may change about their own mark', () => {
  const redrawn = { ...circle, type: 'circle' as const };

  test('an edit with the same text and no new shape sends nothing, so no empty PATCH is refused with 400', () => {
    expect(editBodyOf('Too tight', 'Too tight', null)).toBeNull();
    expect(editBodyOf('Too tight', '  Too tight \n', null)).toBeNull();
  });

  test('a changed text goes trimmed, a redraw goes with its anchor, and either alone is enough', () => {
    expect(editBodyOf('Too tight', ' Looser ', null)).toEqual({ comment: 'Looser' });
    expect(editBodyOf('Too tight', 'Too tight', redrawn)).toEqual({ shape: redrawn });
    expect(editBodyOf('Too tight', 'Looser', redrawn)).toEqual({
      comment: 'Looser',
      shape: redrawn,
    });
    expect(withAnchor(redrawn, { x: 4, y: 5 })).toEqual({ ...redrawn, anchor: { x: 4, y: 5 } });
    expect(withAnchor(redrawn, null)).toBe(redrawn);
  });

  test.each([
    [200, 'basic', 'failed'],
    [401, 'basic', 'signin'],
    [0, 'opaqueredirect', 'signin'],
    [404, 'basic', 'off'],
    [409, 'basic', 'deleted'],
    [429, 'basic', 'failed'],
    [503, 'basic', 'failed'],
  ] as const)('status %i (%s) is told to the viewer as %s', (status, type, failure) => {
    expect(failureOf(status, type)).toBe(failure);
  });

  test('the list keeps the id of the viewer’s own mark and who edited it, and shows no id on others', () => {
    const parsed = parseListed(
      {
        setting: 'write',
        marks: [
          listed({ id: 'abcd-efgh', editedAt: '2026-12-21T19:04:00.000Z', editedByOwner: true }),
          listed({ id: null }),
        ],
      },
      1,
    );
    expect(parsed?.marks[0]).toMatchObject({
      id: 'abcd-efgh',
      editedAt: '2026-12-21T19:04:00.000Z',
      editedByOwner: true,
    });
    expect(parsed?.marks[1]).toMatchObject({ id: null, editedAt: null, editedByOwner: false });
  });

  test('the edited line names the owner when Chief changed it, and says nothing when never edited', () => {
    const at = new Date(2026, 11, 21, 19, 4).toISOString();
    expect(clockOf(at)).toBe('19:04');
    expect(editedLabel(at, false)).toBe('Edited 19:04');
    expect(editedLabel(at, true)).toBe('Edited by Owner 19:04');
    expect(editedLabel(null, true)).toBeNull();
    expect(editedLabel('not a time', false)).toBeNull();
  });

  test('the undo count runs from 10 s down to 0 and never goes below', () => {
    expect(secondsLeftOf(10_000, 0)).toBe(10);
    expect(secondsLeftOf(10_000, 9_001)).toBe(1);
    expect(secondsLeftOf(10_000, 10_000)).toBe(0);
    expect(secondsLeftOf(10_000, 20_000)).toBe(0);
  });
});

describe('High: a mark badge shows the hub’s number, and never a guessed one', () => {
  test('a mark the hub has not numbered yet shows a pending dot, not a number', () => {
    expect(badgeText(4)).toBe('4');
    expect(badgeText(null)).toBe('…');
    expect(badgeWord(null)).toBe('not yet numbered');
  });

  test('a new mark is drawn after the highest hub number, and numbers pending marks do not count', () => {
    expect(nextNumber([])).toBe(1);
    expect(nextNumber([4, null, 9])).toBe(10);
    expect(nextNumber([null, null])).toBe(1);
  });
});

describe('High: the guest id and name a visitor keeps in the browser', () => {
  const fillWithOnes = (bytes: Uint8Array<ArrayBuffer>): void => {
    bytes.fill(1);
  };
  const memoryStorage = (
    start: Record<string, string> = {},
  ): StorageLike & { held: Map<string, string> } => {
    const held = new Map(Object.entries(start));
    return {
      held,
      getItem: (key) => held.get(key) ?? null,
      setItem: (key, value) => void held.set(key, value),
    };
  };
  const blockedStorage: StorageLike = {
    getItem: () => {
      throw new Error('blocked');
    },
    setItem: () => {
      throw new Error('blocked');
    },
  };

  test('a new browser makes a valid id and keeps it with the name, a later page reads both back', () => {
    const storage = memoryStorage();
    const first = openGuestKeeper(storage, fillWithOnes);
    expect(first.id).toMatch(/^[A-Za-z0-9_-]{22,64}$/u);
    expect(first.name()).toBeNull();
    first.rememberName('  Ross   Mackay ');
    const later = openGuestKeeper(storage, () => {
      throw new Error('a stored id is never remade');
    });
    expect([later.id, later.name(), later.keepsAcrossPages()]).toEqual([
      first.id,
      'Ross Mackay',
      true,
    ]);
  });

  test('a stored id that the server would refuse is replaced, and a blank stored name is no name', () => {
    const storage = memoryStorage({ [GUEST_ID_KEY]: 'short', [GUEST_NAME_KEY]: '   ' });
    const keeper = openGuestKeeper(storage, fillWithOnes);
    expect(keeper.id).not.toBe('short');
    expect(storage.held.get(GUEST_ID_KEY)).toBe(keeper.id);
    expect(keeper.name()).toBeNull();
  });

  test('blocked or missing storage keeps the id and name for the open page only', () => {
    for (const storage of [blockedStorage, null]) {
      const keeper = openGuestKeeper(storage, fillWithOnes);
      keeper.rememberName('Ross');
      expect([keeper.name(), keeper.keepsAcrossPages(), keeper.id.length]).toEqual([
        'Ross',
        false,
        32,
      ]);
    }
  });

  test('a name is trimmed, collapsed and cut at 40 characters', () => {
    expect(cleanName(`  ${'é'.repeat(45)}  `)).toBe('é'.repeat(40));
    expect(cleanName('a \n\t b')).toBe('a b');
  });
});
