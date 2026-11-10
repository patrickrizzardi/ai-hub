import * as v from 'valibot';
import { Text } from './answers';
import { MIN_QUOTE_WORDS, wordsIn } from './checks';

/*
 * The brainstorm that opens every planning session before routing (sequences.ts, sequence
 * `brainstorm`): six probes the owner answers in their own words, one at a time, each followed by a
 * challenge the planner writes and the hub keeps as the planner's, and an optional bank of questions
 * the planner may draw on at any point of the session. The answers feed later questions (the intent,
 * the measures, the constraints and what is out of scope), so the planner quotes the owner there
 * instead of inventing (server/modules/planning/checks.ts).
 *
 * An answer is one of:
 *  - quote: the owner's words, found the way R3 finds a quote (a message the owner typed, or an
 *    earlier brainstorm answer the owner typed on a card), given with the planner's challenge;
 *  - proposal: the planner drafts the owner's answer, and the owner approves it or answers in their
 *    own words instead, on a card (server/modules/planning/owner.ts);
 *  - ask: the planner asks with no draft, and the owner answers in their own words, or asks for the
 *    planner's opinion first;
 *  - opinion: the planner's own view, given when the owner asked for it; the owner accepts it (kept
 *    as the planner's opinion, never as the owner's words) or answers in their own words instead.
 * Once the owner has answered on a card, the probe reopens for the planner's challenge alone.
 */

export interface Probe {
  key: string;
  title: string;
  ask: string;
}

export const PROBES: ReadonlyArray<Probe> = [
  {
    key: 'B1',
    title: 'End state',
    ask: 'When this is done, what is different: what do you see or do?',
  },
  { key: 'B2', title: 'Why now', ask: 'Why now: what pain or opportunity?' },
  { key: 'B3', title: "How you'll know", ask: "How you'll know: the measure." },
  { key: 'B4', title: 'Out of scope', ask: 'Out of scope: what must it not do or touch?' },
  {
    key: 'B5',
    title: 'Constraints',
    ask: "Constraints: time, money, how much risk you'll accept.",
  },
  {
    key: 'B6',
    title: 'Pre-mortem',
    ask: 'Pre-mortem: it is 3 months later and this failed; why?',
  },
];

export interface BankGroup {
  name: string;
  letter: string;
  questions: ReadonlyArray<string>;
}

// The owner's question bank, in their words and their five groups.
export const BANK_GROUPS: ReadonlyArray<BankGroup> = [
  {
    name: 'Introductory',
    letter: 'I',
    questions: [
      'What are the goals we hope to achieve today?',
      'What are the facts about this project/obstacle?',
      'What insights do we have in terms of information, figures, or data that will be helpful?',
      'What additional data or resources do we need to solve this challenge?',
      'What about this project is exciting?',
      'What are the areas of this project we perceive to present the biggest possible challenge?',
    ],
  },
  {
    name: 'Information-gathering',
    letter: 'G',
    questions: [
      'How will our lines of communication function?',
      'What will our methods of reporting be?',
      'What skills are required to reach our goal?',
      'What financial obstacles might we come across during this project?',
      'How will we raise these funds?',
      'How will we track our progress?',
      'How and when will we ensure delivery of our finished product?',
    ],
  },
  {
    name: 'Discussion',
    letter: 'D',
    questions: [
      'What are your initial impressions of this project?',
      'How would you briefly outline or pitch this project?',
      'Can you explain these obstacles as simply as possible?',
      'What makes our organization/team uniquely equipped to tackle this project?',
      'What does our organization/team lack in order to see this project succeed?',
      'How can we be prepared to account for our weaknesses?',
      'How would a different organization approach this project?',
      'What makes this product/project desirable to a customer?',
      'What is the root of our problem here?',
      'What is the best possible outcome for our project?',
    ],
  },
  {
    name: 'Problem-solving',
    letter: 'P',
    questions: [
      "Do we have ideas that we're able to combine?",
      'How can we implement our ideas in a different way?',
      "Are there solutions you've used in other projects that would be helpful here?",
      'What are three other ways of looking at this challenge?',
      'What are other examples of projects/products similar to ours that have been successful?',
      'How have similar projects/products failed?',
      'If there were no limitations, how would we approach this project?',
    ],
  },
  {
    name: 'Reflection',
    letter: 'R',
    questions: [
      'What are our next steps?',
      'What have we learned about our project?',
      'Are there other team members or unique skill sets required for us to achieve these goals?',
      'What might affect the timing of completing this project?',
      'What factor or idea deserves the most focus at this time?',
    ],
  },
];

// The bank's questions with their keys: Q, the group's letter, its place in the group from 1.
export const BANK: ReadonlyArray<Probe & { group: string }> = BANK_GROUPS.flatMap((group) =>
  group.questions.map((ask, index) => ({
    key: `Q${group.letter}${index + 1}`,
    title: `${group.name} ${index + 1}`,
    ask,
    group: group.name,
  })),
);

export const PROBE_KEYS = PROBES.map((probe) => probe.key);

const BANK_KEYS = new Set(BANK.map((question) => question.key));

export const isBankKey = (key: string): boolean => BANK_KEYS.has(key);

export const isBrainstormKey = (key: string): boolean => PROBE_KEYS.includes(key) || isBankKey(key);

// The least a challenge holds: a few words cannot push back on anything.
export const CHALLENGE_MIN_WORDS = 8;

// What plan_answer takes for a probe or a bank question: exactly one of quote, proposal, ask and
// opinion; or the challenge alone, once the owner has answered on a card.
export const ProbeAnswerSchema = v.strictObject({
  quote: v.optional(Text),
  proposal: v.optional(Text),
  ask: v.optional(v.literal(true)),
  opinion: v.optional(Text),
  challenge: v.optional(Text),
});
export type ProbeAnswer = v.InferOutput<typeof ProbeAnswerSchema>;

export const probeForms = ['quote', 'ownerNote', 'approved', 'opinion'] as const;
export type ProbeForm = (typeof probeForms)[number];

export const probeSends = ['proposal', 'ask', 'opinion'] as const;

/*
 * A probe or bank answer as stored. form and words once the answer is the owner's (quote: found in
 * their messages; ownerNote: typed on its card; approved: the planner's draft they approved) or the
 * planner's opinion they accepted; sent, draft and taskId while it waits on the owner's card, kept
 * after; settled once the card's answer is taken in; pendingChallenge while the planner owes its
 * challenge; overrode is the planner's draft or opinion the owner answered over in their own words.
 */
export const StoredProbeSchema = v.object({
  form: v.optional(v.picklist(probeForms)),
  words: v.optional(v.string()),
  challenge: v.optional(v.string()),
  messageId: v.optional(v.number()),
  messageUuid: v.optional(v.string()),
  // the brainstorm answer a quote was found in, when it is not a stored message
  fromKey: v.optional(v.string()),
  sent: v.optional(v.picklist(probeSends)),
  draft: v.optional(v.string()),
  taskId: v.optional(v.number()),
  settled: v.optional(v.literal(true)),
  pendingChallenge: v.optional(v.literal(true)),
  overrode: v.optional(v.string()),
});
export type StoredProbe = v.InferOutput<typeof StoredProbeSchema>;

export const storedProbe = (value: unknown): StoredProbe | null => {
  const parsed = v.safeParse(StoredProbeSchema, value);
  return parsed.success ? parsed.output : null;
};

export const squeezedText = (text: string): string => text.replace(/\s+/g, ' ').trim();

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Whether `quote` is in `text`, whitespace squeezed, starting and ending on word boundaries; the
// same rule a quote of the owner's messages is found by (server/modules/planning/quotes.ts).
export const foundIn = (text: string, quote: string, ignoreCase = false): boolean =>
  new RegExp(
    `(?<![\\p{L}\\p{N}])${escaped(squeezedText(quote))}(?![\\p{L}\\p{N}])`,
    ignoreCase ? 'iu' : 'u',
  ).test(squeezedText(text));

// Why a challenge is refused: too short to push back, or the owner's answer said back.
export const challengeProblem = (challenge: string, words: string | undefined): string | null => {
  if (wordsIn(challenge) < CHALLENGE_MIN_WORDS) {
    return `challenge needs at least ${CHALLENGE_MIN_WORDS} words of your own pushback on the answer: what it leaves out, what could make it wrong, or what you would ask next`;
  }
  if (words !== undefined && foundIn(words, challenge, true)) {
    return "challenge repeats the owner's answer: push back on it in your own words";
  }
  return null;
};

/*
 * A probe's or bank question's answer before any lookup: exactly one of quote, proposal, ask and
 * opinion, a quote long enough, and the challenge where it belongs (with a probe's quote it is
 * required, a bank question's optional; with a proposal, ask or opinion it is refused, since it
 * comes after the owner's answer); or the challenge alone, accepted only while `pending` (the row as
 * it stands) waits for it.
 */
export const probeProblem = (
  answer: ProbeAnswer,
  { bank, pending }: { bank: boolean; pending: StoredProbe | null },
): string | null => {
  const given = (['quote', 'proposal', 'ask', 'opinion'] as const).filter(
    (field) => answer[field] !== undefined,
  );
  if (given.length === 0) {
    if (answer.challenge !== undefined && pending?.pendingChallenge === true) {
      return challengeProblem(answer.challenge, pending.words);
    }
    return answer.challenge === undefined
      ? 'Give exactly one of quote, proposal, ask or opinion'
      : 'A challenge alone answers only a question the owner has just answered on its card: give exactly one of quote, proposal, ask or opinion';
  }
  if (given.length > 1) {
    return `Give exactly one of quote, proposal, ask or opinion, not ${given.join(' and ')}`;
  }
  if (answer.quote !== undefined) {
    if (wordsIn(answer.quote) < MIN_QUOTE_WORDS) {
      return `A quote needs at least ${MIN_QUOTE_WORDS} of the owner's words, copied exactly`;
    }
    if (answer.challenge === undefined) {
      return bank
        ? null
        : "Add your challenge: your own pushback on the owner's answer, kept as yours, before the session moves on";
    }
    return challengeProblem(answer.challenge, answer.quote);
  }
  return answer.challenge === undefined
    ? null
    : "challenge comes after the owner's answer: send it once they have answered on the card";
};

// The words a later question may quote or cite from a brainstorm answer that stands: the owner's
// (quoted, typed on its card, or their approval of a draft), or null for none or the planner's opinion.
export interface OwnerAnswer {
  key: string;
  form: ProbeForm;
  words: string;
}

export const answerOf = (
  answered: Readonly<Record<string, unknown>>,
  key: string,
): OwnerAnswer | null => {
  const stored = storedProbe(answered[key]);
  if (stored?.form === undefined || stored.words === undefined) return null;
  return { key, form: stored.form, words: stored.words };
};

export const ownerAnswerOf = (
  answered: Readonly<Record<string, unknown>>,
  key: string,
): OwnerAnswer | null => {
  const found = answerOf(answered, key);
  return found === null || found.form === 'opinion' ? null : found;
};

// Whether the owner typed the answer: quoted from their messages or written on its card.
export const ownerTyped = (answer: OwnerAnswer | null): boolean =>
  answer !== null && (answer.form === 'quote' || answer.form === 'ownerNote');

// Every brainstorm answer standing in the owner's typed words, which a later quote may come from.
export const typedAnswers = (answered: Readonly<Record<string, unknown>>): Array<OwnerAnswer> =>
  [...PROBE_KEYS, ...BANK.map((question) => question.key)].flatMap((key) => {
    const found = ownerAnswerOf(answered, key);
    return found !== null && ownerTyped(found) ? [found] : [];
  });

/*
 * Why the words a later answer cites from a brainstorm answer are refused: each must be found in
 * that answer (at least MIN_QUOTE_WORDS words, on word boundaries), and when the owner gave that
 * answer (not the planner's opinion they accepted) at least one is required. A session with no
 * such answer (one opened before the brainstorm existed, or one the owner left to the planner's
 * opinion) needs none, and any cited is refused, since there is nothing of the owner's to cite.
 */
export const citeProblem = (
  answered: Readonly<Record<string, unknown>>,
  key: string,
  cited: ReadonlyArray<string>,
  field: string,
): string | null => {
  const owner = ownerAnswerOf(answered, key);
  const title = PROBES.find((probe) => probe.key === key)?.title ?? key;
  if (owner === null) {
    return cited.length === 0
      ? null
      : `${field}: ${key} (${title}) holds no answer in the owner's words to cite; leave ${field} out`;
  }
  if (cited.length === 0) {
    return `${field}: the owner answered ${key} (${title}) in their own words: copy the part this answer rests on into ${field} instead of writing your own (${key}: "${owner.words}")`;
  }
  const short = cited.find((text) => wordsIn(text) < MIN_QUOTE_WORDS);
  if (short !== undefined) {
    return `${field}: "${short}" is too short to be a quote: copy at least ${MIN_QUOTE_WORDS} words of the owner's ${key} answer`;
  }
  const stray = cited.find((text) => !foundIn(owner.words, text));
  return stray === undefined
    ? null
    : `${field}: "${stray}" is not in the owner's ${key} answer: copy their words exactly (only whitespace may differ): "${owner.words}"`;
};

// The workspace paths an answer names (anything shaped a/b), which the cards may not touch when the
// answer is what is out of scope.
export const pathsNamed = (text: string): Array<string> =>
  [...text.matchAll(/(?<![\w./-])([\w.-]+(?:\/[\w.-]+)+)\/?/gu)].flatMap((match) =>
    match[1] === undefined ? [] : [match[1].replace(/[.]+$/u, '')],
  );

const sourceText: Record<ProbeForm, string> = {
  quote: "the owner's words",
  ownerNote: "the owner's words, on its card",
  approved: "the planner's draft, approved by the owner",
  opinion: "the planner's opinion, which the owner accepted; not the owner's words",
};

// One brainstorm answer as a plan or a card shows it: whose words, and the planner's challenge.
export const answerLines = (key: string, title: string, stored: StoredProbe): Array<string> =>
  stored.form === undefined || stored.words === undefined
    ? []
    : [
        `- ${key} ${title} (${sourceText[stored.form]}): ${stored.words}`,
        ...(stored.challenge === undefined
          ? []
          : [`  The planner's challenge (the planner's, not the owner's): ${stored.challenge}`]),
      ];

// The brainstorm as a plan's situation shows it, or null when the session had none.
export const brainstormText = (answered: Readonly<Record<string, unknown>>): string | null => {
  const shown = [...PROBES, ...BANK].flatMap((question) => {
    const stored = storedProbe(answered[question.key]);
    return stored === null ? [] : answerLines(question.key, question.title, stored);
  });
  return shown.length === 0 ? null : `**Brainstorm** (asked before routing):\n${shown.join('\n')}`;
};

export const ReviewAnswerSchema = v.strictObject({ ready: v.literal(true) });

// The most passages of the owner's words a later answer cites from one brainstorm answer.
export const CITED_MAX = 10;

// The owner's words a later answer cites from a brainstorm answer.
export const CitedSchema = v.pipe(v.array(Text), v.maxLength(CITED_MAX));
