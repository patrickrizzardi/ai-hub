import * as v from 'valibot';
import { duplicate } from './listChecks';

/*
 * O9's ranBefore: a card for work that finished before the plan committed (shared/planning/rapid.ts
 * cards, server planning/ranBefore.ts reads the run records and rapid.ts commits it). The planner names
 * the sessions that did the work and a commit that proves it; the hub takes the times from the
 * sessions' run records. The checks here need nothing but the answers: the sessions are named once,
 * a ranBefore card waits on no spike and depends only on ranBefore cards, and its O10 entry carries
 * claims (and no other card's does).
 */

export const RAN_BEFORE_SESSIONS_MAX = 50;

// A commit named by 7 to 40 hex digits; the server resolves it in the project's repository.
const COMMIT_SHA_PATTERN = /^[0-9a-f]{7,40}$/iu;

export const RanBeforeSchema = v.strictObject({
  sessionIds: v.pipe(
    v.array(v.pipe(v.string(), v.uuid('A session id is a uuid'))),
    v.minLength(1, 'Name at least one session that did the work'),
    v.maxLength(RAN_BEFORE_SESSIONS_MAX),
  ),
  evidence: v.pipe(
    v.string(),
    v.trim(),
    v.regex(COMMIT_SHA_PATTERN, 'evidence is a commit sha: 7 to 40 hex digits'),
  ),
});
export type RanBefore = v.InferOutput<typeof RanBeforeSchema>;

interface CardLike {
  key: string;
  ranBefore?: RanBefore | undefined;
  waitsOn?: ReadonlyArray<string> | undefined;
  dependsOn?: ReadonlyArray<{ card: string }> | undefined;
}

// The keys of the cards whose work ran before the plan committed.
export const ranBeforeKeysOf = (cards: ReadonlyArray<CardLike>): Array<string> =>
  cards.filter((card) => card.ranBefore !== undefined).map((card) => card.key);

/*
 * Why a ranBefore card of O9 is refused, or null: its sessions are named once, it waits on no spike
 * (work that is finished cannot wait on a spike, which no session has run), and it depends only on
 * cards that ran before too (finished work cannot rest on work that has not run).
 */
export const ranBeforeProblem = (cards: ReadonlyArray<CardLike>): string | null => {
  const ranBeforeKeys = ranBeforeKeysOf(cards);
  for (const card of cards) {
    if (card.ranBefore === undefined) continue;
    const sessionTwice = duplicate(card.ranBefore.sessionIds);
    if (sessionTwice !== null) {
      return `Card ${card.key} names session ${sessionTwice} twice in ranBefore`;
    }
    const [spike] = card.waitsOn ?? [];
    if (spike !== undefined) {
      return `Card ${card.key} ran before the plan, so it cannot wait on spike ${spike}: leave waitsOn out of a ranBefore card`;
    }
    const later = (card.dependsOn ?? []).find((dep) => !ranBeforeKeys.includes(dep.card));
    if (later !== undefined) {
      return `Card ${card.key} ran before the plan but depends on ${later.card}, which did not: a ranBefore card depends only on other ranBefore cards`;
    }
  }
  return null;
};

interface AcceptanceEntry {
  card: string;
  claims?: ReadonlyArray<unknown> | undefined;
}

/*
 * Why O10's claims are refused, or null: a ranBefore card carries at least one claim, as an agent
 * finishing a card with an exit test does (server board/moves.ts checkedClaims), and no other card
 * carries any.
 */
export const claimsProblem = (
  entries: ReadonlyArray<AcceptanceEntry>,
  ranBeforeKeys: ReadonlyArray<string>,
): string | null => {
  for (const entry of entries) {
    const ranBefore = ranBeforeKeys.includes(entry.card);
    if (ranBefore && (entry.claims ?? []).length === 0) {
      return `Card ${entry.card} ran before the plan, so finishing it needs claims: one { criterion, evidence } for each done criterion, the evidence being where the proof lives (a test name, a file:line, a command and its output, a log path)`;
    }
    if (!ranBefore && entry.claims !== undefined) {
      return `Card ${entry.card} did not run before the plan, so it takes no claims: claims go only on a card with ranBefore in O9`;
    }
  }
  return null;
};
