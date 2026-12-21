import { fail, succeed, NoteError } from '../../notes/errors';
import { escapePromptText } from '../../notes/promptText';
import type { NoteResult } from '../../notes/errors';
import type { NoteShare, NoteTrigger } from '../../../../shared/validation/Note';

/*
 * The rules of the note tools that need no database (sessions/hubNotes.ts makes the calls that do):
 * how create_note's and update_note's guiding answers become a note's project, share, roles,
 * trigger and expiry, the near-duplicate title rule, and the limits. Every function answers a
 * NoteResult, never throws, and every refusal is a 'invalid' NoteError whose message the agent
 * reads, naming what failed and what to do instead.
 */

// The body's token limit, counted on the body alone with the token meter (claude/tokenMeter.ts).
export const NOTE_BODY_TOKENS_MAX = 10_000;

// The near-duplicate rule's overlap bound, see isNearDuplicate.
const DUPLICATE_OVERLAP = 0.8;

const refuse = <T>(message: string): NoteResult<T> => fail(new NoteError(message, 'invalid'));

export const neededByAnswers = ['people', 'agents'] as const;
export const howLongTrueAnswers = ['lasting', 'short-lived'] as const;
export const appliesToAnswers = ['this-project', 'any-project', 'these-projects'] as const;
// A notes cleanup proposal answers one project or none; a set of projects is the author's to write.
export const cleanupAppliesToAnswers = ['this-project', 'any-project'] as const;
export const whoElseActsAnswers = ['only-me', 'agents-sharing-my-role', 'every-agent'] as const;

export type NeededBy = (typeof neededByAnswers)[number];
export type HowLongTrue = (typeof howLongTrueAnswers)[number];
export type AppliesTo = (typeof appliesToAnswers)[number];
export type CleanupAppliesTo = (typeof cleanupAppliesToAnswers)[number];
export type WhoElseActs = (typeof whoElseActsAnswers)[number];

// A role the author holds, as the roles table has it.
export interface HeldRole {
  id: number;
  name: string;
}

// Who sees a note: the share, and for 'role' the ids of the roles it is shared with.
export interface NoteSharing {
  share: NoteShare;
  roleIds: Array<number>;
}

const PEOPLE_REFUSAL =
  'Notes are for agents only, not for people. What people need to know belongs in the ' +
  "project's own files (a README or the docs folder, committed with the work). If agents need it too, " +
  'answer neededBy "agents" and write it for them. Nothing was saved.';

// 'people' is refused; 'agents' goes on.
export const checkNeededBy = (neededBy: NeededBy): NoteResult<null> =>
  neededBy === 'people' ? refuse(PEOPLE_REFUSAL) : succeed(null);

/*
 * The expiry a note takes, as an ISO text for the notes module's schema to parse: 'lasting' has
 * none and refuses an expiresAt it would otherwise drop; 'short-lived' needs one, in the future.
 */
export const expiryOfAnswers = (
  howLongTrue: HowLongTrue,
  expiresAt: string | undefined,
  now: Date,
): NoteResult<string | null> => {
  if (howLongTrue === 'lasting') {
    return expiresAt === undefined
      ? succeed(null)
      : refuse(
          'expiresAt is only for a short-lived note. This note is lasting: leave expiresAt out, or answer howLongTrue "short-lived".',
        );
  }
  if (expiresAt === undefined) {
    return refuse(
      'A short-lived note needs expiresAt, an ISO time such as 2026-11-02T09:00:00Z, when it stops being true.',
    );
  }
  return futureExpiry(expiresAt, now);
};

// An expiry that is a time already passed would put the note out of every audience at once.
export const futureExpiry = (expiresAt: string, now: Date): NoteResult<string> => {
  const time = Date.parse(expiresAt);
  // a text that is not a time is left to the notes module's schema, which names the expected format
  return !Number.isNaN(time) && time <= now.getTime()
    ? refuse(`expiresAt ${expiresAt} is not in the future, so the note would expire at once.`)
    : succeed(expiresAt);
};

/*
 * The projects of a note, from the answer to "this project, any, or these". An empty list is a
 * global note. `projectIds` goes only with "these-projects" and is then required; it is returned
 * as a unique ascending list. Whether the agent may use those projects is the caller's to check
 * (sessions/hubNotes.ts).
 */
export const projectsOfAnswer = (
  appliesTo: AppliesTo,
  sessionProjectId: number | null,
  projectIds: ReadonlyArray<number> | undefined,
): NoteResult<Array<number>> => {
  if (appliesTo !== 'these-projects') {
    if (projectIds !== undefined) {
      return refuse(
        `projectIds is only for appliesTo "these-projects"; you answered "${appliesTo}". Leave projectIds out.`,
      );
    }
    if (appliesTo === 'any-project') return succeed([]);
    return sessionProjectId === null
      ? refuse(
          'This session has no project, so "this-project" has no project to name. Answer appliesTo "any-project" to write a global note, or "these-projects" with projectIds.',
        )
      : succeed([sessionProjectId]);
  }
  if (projectIds === undefined || projectIds.length === 0) {
    return refuse(
      'appliesTo "these-projects" needs projectIds: the ids of the projects the note applies to (list_projects shows them). Nothing was saved.',
    );
  }
  return succeed([...new Set(projectIds)].sort((first, second) => first - second));
};

const roleNames = (roles: ReadonlyArray<HeldRole>): string =>
  roles.map(({ name }) => `"${escapePromptText(name)}"`).join(', ');

/*
 * The share and roles from the answers to "who else would act on it". Sharing by role uses a role
 * the author holds: the only one it has, or the one the `role` answer names (by name, case
 * ignored) when it has several; an author with no role cannot share by role. A `role` answer with
 * any other share is refused, not ignored.
 */
export const shareOfAnswers = (
  whoElseActs: WhoElseActs,
  role: string | undefined,
  authorRoles: ReadonlyArray<HeldRole>,
): NoteResult<NoteSharing> => {
  if (whoElseActs !== 'agents-sharing-my-role') {
    return role === undefined
      ? succeed({ share: whoElseActs === 'every-agent' ? 'all' : 'none', roleIds: [] })
      : refuse(
          `role is only for whoElseActs "agents-sharing-my-role"; you answered "${whoElseActs}". Leave role out.`,
        );
  }
  if (authorRoles.length === 0) {
    return refuse(
      'You hold no role, so there are no agents "sharing your role" to share with. Answer whoElseActs "only-me" (a private note) or "every-agent" (every agent sees it).',
    );
  }
  if (role === undefined) {
    const [only] = authorRoles;
    return authorRoles.length === 1 && only !== undefined
      ? succeed({ share: 'role', roleIds: [only.id] })
      : refuse(
          `You hold several roles, so name one in role: ${roleNames(authorRoles)}. Agents holding that role will see the note.`,
        );
  }
  const wanted = role.trim().toLowerCase();
  const named = authorRoles.find((held) => held.name.toLowerCase() === wanted);
  return named === undefined
    ? refuse(`You do not hold a role named "${role}". Your roles: ${roleNames(authorRoles)}.`)
    : succeed({ share: 'role', roleIds: [named.id] });
};

// ALWAYS when the note must never be missed, else RELEVANCE.
export const triggerOfAnswer = (mustNeverBeMissed: boolean): NoteTrigger =>
  mustNeverBeMissed ? 'ALWAYS' : 'RELEVANCE';

// The title as words: lower case, accents removed, anything that is not a letter or digit a break.
const wordsOfTitle = (title: string): Array<string> =>
  title
    .normalize('NFKD')
    .replaceAll(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== '');

/*
 * The near-duplicate rule, deterministic and decided on the title alone: two titles are the same
 * note when their words, joined, are equal (so case, accents, punctuation and spacing make no
 * difference: "Deploy-steps!" is "deploy steps"), or when the sets of their distinct words overlap
 * by at least 80% of the words of both together (shared over total, so "How to deploy the API" and "How to
 * deploy the API?" and "How to deploy API" match, while "Deploy the API" and "Deploy the web app"
 * do not). Wording that merely says the same thing differently is not caught: the rule is a cheap
 * guard against a second copy, not a judge of meaning. O(n) time and memory in the titles' words.
 */
export const isNearDuplicate = (first: string, second: string): boolean => {
  const firstWords = wordsOfTitle(first);
  const secondWords = wordsOfTitle(second);
  if (firstWords.length === 0 || secondWords.length === 0) return first === second;
  if (firstWords.join('') === secondWords.join('')) return true;
  const firstSet = new Set(firstWords);
  const secondSet = new Set(secondWords);
  const shared = [...firstSet].filter((word) => secondSet.has(word)).length;
  const together = firstSet.size + secondSet.size - shared;
  return shared / together >= DUPLICATE_OVERLAP;
};

/*
 * The first note (lowest id) whose title duplicates `title` among `visible` (the agent's audience),
 * leaving out `exceptId`, the note being updated. O(n·m) time for n notes of m words, O(m) memory.
 */
export const findDuplicateTitle = <Visible extends { id: number; title: string }>(
  title: string,
  visible: ReadonlyArray<Visible>,
  exceptId?: number,
): Visible | undefined =>
  [...visible]
    .sort((first, second) => first.id - second.id)
    .find((note) => note.id !== exceptId && isNearDuplicate(title, note.title));

export const duplicateRefusal = (title: string, existing: { id: number; title: string }): string =>
  `A note you can see already has this title: note ${existing.id} "${escapePromptText(existing.title)}" (yours is "${escapePromptText(title)}"). Update that note instead (update_note, if it is yours) rather than writing a second copy, or give this one a title that tells them apart. Titles count as the same when they differ only in case, punctuation or spacing, or share at least 80% of their words. Nothing was saved.`;

export const bodyTokensRefusal = (bodyTokens: number): string =>
  `The note body is ${bodyTokens} tokens, over the limit of ${NOTE_BODY_TOKENS_MAX}. Compress it (answer first, drop what the reader can look up), or split it into several notes. Nothing was saved.`;

/*
 * The refusal of an always-on note over the budget. A global note counts in every project the agent
 * works in, so when it is over in a project other than the session's, `projectName` names that
 * project (narrowing the note to the session's project is still a way out).
 */
export const budgetRefusal = (budget: {
  budgetTokens: number;
  usedTokens: number;
  headerTokens: number;
  projectName?: string;
}): string => {
  const where =
    budget.projectName === undefined
      ? ''
      : ` in the project "${budget.projectName}" (a global note counts in every project you work in)`;
  return `An always-on note is loaded into every session, and your always-on notes already use ${budget.usedTokens} of your ${budget.budgetTokens}-token budget${where}; this note's title and readWhen would add ${budget.headerTokens}. Ways out: make it a relevance note (mustNeverBeMissed false), narrow it (a shorter title and readWhen, or only this project), update or archive an existing always-on note (list_notes shows them; delete_note archives), or ask the owner to raise the budget. Nothing was saved.`;
};
