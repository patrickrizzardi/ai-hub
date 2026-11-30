import type {
  AreasAnswer,
  HardToUndoAnswer,
  IntentAnswer,
  ObjectiveAnswer,
  UnknownsAnswer,
} from './answers';
import { splitCitation } from '../validation/Citation';

/*
 * The mechanical checks on routing answers that need nothing but the answer: each says why the
 * answer is refused, or null when it passes. They run after the answer fits its shape (answers.ts).
 * The checks that read the owner's messages or the project's workspace start from these and are in
 * server/modules/planning/checks.ts. Code checks structure, order, references and quotes; whether
 * the content is any good is a reviewer's call, not these.
 */

// A quote shorter than this proves nothing: three words are found in almost any conversation.
export const MIN_QUOTE_WORDS = 3;

// The least an exit test's action can be: "run it" names no action anyone can repeat.
export const MIN_ACTION_WORDS = 3;

// The most recent messages a quote search reads: of the owner's messages holding the quote's longest
// run of characters, only the newest this many are matched (server/modules/planning/checks.ts).
export const QUOTE_CANDIDATES = 500;

export const wordsIn = (text: string): number => text.split(/\s+/).filter(Boolean).length;

const exactlyOne = (
  fields: Record<string, unknown>,
  names: readonly [string, string],
): string | null => {
  const given = names.filter((name) => fields[name] !== undefined);
  return given.length === 1 ? null : `Give exactly one of ${names.join(' or ')}`;
};

// R2: deliverables or unclear, never both; each deliverable's exit test names an action.
export const objectiveProblem = (answer: ObjectiveAnswer): string | null => {
  const one = exactlyOne(answer, ['deliverables', 'unclear']);
  if (one !== null) return one;
  const { deliverables } = answer;
  if (deliverables === undefined) return null;
  if (deliverables.length === 0) return 'Name at least one deliverable, or say what is unclear';
  const vague = deliverables.findIndex(
    (deliverable) => wordsIn(deliverable.exitTest.does) < MIN_ACTION_WORDS,
  );
  return vague === -1
    ? null
    : `Deliverable ${vague + 1}'s exit test does not name an action: say what ${deliverables[vague]?.exitTest.who ?? 'they'} does, step by step, in at least ${MIN_ACTION_WORDS} words`;
};

// R3, before the owner's messages are searched: a quote or a proposal, and a quote long enough.
export const intentProblem = (answer: IntentAnswer): string | null => {
  const one = exactlyOne(answer, ['quote', 'proposal']);
  if (one !== null) return one;
  if (answer.quote !== undefined && wordsIn(answer.quote) < MIN_QUOTE_WORDS) {
    return `A quote needs at least ${MIN_QUOTE_WORDS} of the owner's words, copied exactly`;
  }
  return null;
};

/*
 * Why `new` (a path the plan creates) is refused beside one of `items`, or null: it goes with a
 * path, and with `cited` (O9's touches, which take a recon citation) a new path has no line range,
 * because a file that does not exist has no lines to cite. `name` starts the message: "Area", "Item".
 */
export const newPathsProblem = (
  items: ReadonlyArray<{ path?: string | undefined; new?: boolean | undefined }>,
  name: string,
  { cited = false }: { cited?: boolean } = {},
): string | null => {
  for (const [index, item] of items.entries()) {
    if (item.new !== undefined && item.path === undefined) {
      return `${name} ${index + 1} marks new with no path: new goes with a path`;
    }
    if (cited && item.new === true && splitCitation(item.path ?? '').range !== null) {
      return `${name} ${index + 1} marks ${item.path ?? ''} new with a line range: a path the plan creates has no lines to cite`;
    }
  }
  return null;
};

// Why what card `key` touches is refused: each area is exactly one of path or system, a path marked
// new has no line range, and a recon citation's line range runs forward.
export const touchesProblem = (
  key: string,
  touches: ReadonlyArray<{
    path?: string | undefined;
    system?: string | undefined;
    new?: boolean | undefined;
  }>,
): string | null => {
  if (touches.some((touch) => (touch.path === undefined) === (touch.system === undefined))) {
    return `Each area card ${key} touches needs exactly one of path or system`;
  }
  const newProblem = newPathsProblem(touches, `Card ${key}'s area`, { cited: true });
  if (newProblem !== null) return newProblem;
  const backwards = touches.find((touch) => {
    const range = touch.path === undefined ? null : splitCitation(touch.path).range;
    return range !== null && (range[0] < 1 || range[1] < range[0]);
  });
  return backwards === undefined
    ? null
    : `Card ${key} touches ${backwards.path ?? ''}: a line range runs from line 1 or later up to the same line or a later one, such as server/a.ts:12-30`;
};

// R4, before the paths are looked up: at least one area, each a path (existing, or new) or a system.
export const areasProblem = (answer: AreasAnswer): string | null => {
  if (answer.areas.length === 0) return 'Name at least one area the work touches';
  const bad = answer.areas.findIndex((area) => exactlyOne(area, ['path', 'system']) !== null);
  if (bad !== -1) return `Area ${bad + 1} needs exactly one of path or system`;
  return newPathsProblem(answer.areas, 'Area');
};

// R5: a list or an explicit none.
export const hardToUndoProblem = (answer: HardToUndoAnswer): string | null => {
  const one = exactlyOne(answer, ['none', 'items']);
  if (one !== null) return `${one}: none: true, or the items that are hard to undo`;
  return answer.items?.length === 0 ? 'An empty list is not none: send none: true' : null;
};

// R6: a list or an explicit none; none names what was searched to conclude nothing is unknown, and
// each unknown is a question that names what was searched for it.
export const unknownsProblem = (answer: UnknownsAnswer): string | null => {
  const one = exactlyOne(answer, ['none', 'items']);
  if (one !== null) {
    return `${one}: none: true with searched (where you looked and what for), or the unknown questions`;
  }
  if (answer.none === true && (answer.searched ?? []).length === 0) {
    return 'none names no search. Claiming nothing is unknown needs the same evidence as naming an unknown: look in the docs, the existing code, prior plans and spikes, and the parked board cards, and list where you looked and what you searched for in searched';
  }
  if (answer.items !== undefined && answer.searched !== undefined) {
    return 'searched goes with none: true; each unknown lists its own searches';
  }
  const items = answer.items ?? [];
  if (answer.items !== undefined && items.length === 0) {
    return 'An empty list is not none: send none: true';
  }
  for (const [index, item] of items.entries()) {
    if (!item.question.trim().endsWith('?')) {
      return `Unknown ${index + 1} is not a question: write it as one, ending with a question mark`;
    }
    if (item.searched.length === 0) {
      return `Unknown ${index + 1} names no search. Finding an existing answer is cheaper than a spike: look in the docs, the existing code, prior plans and spikes, and the parked board cards, and list where you looked and what you searched for`;
    }
  }
  return null;
};
