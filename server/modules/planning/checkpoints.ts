import * as v from 'valibot';
import { UnknownsAnswerSchema } from '../../../shared/planning/answers';
import { BANK, PROBES, storedProbe } from '../../../shared/planning/brainstorm';
import type { StoredProbe } from '../../../shared/planning/brainstorm';
import { FoundationAnswerSchema, unprovenSeams } from '../../../shared/planning/rapid';
import type { MissionAnswer, SpikesAnswer } from '../../../shared/planning/rapid';
import type { Answered } from '../../../shared/planning/sequences';
import type { PlanDecidedResult, PlanWait } from '../../../shared/validation/PlanSession';
import { WAIT_NAMES } from './lookups';
import type { OwnerAsk, OwnerReply } from './owner';
import {
  StoredApproachSchema,
  approachNamed,
  ownerNotesOf,
} from '../../../shared/planning/checkpoint';
import type { ApproachAnswer } from '../../../shared/planning/checkpoint';

/*
 * What a planning session asks the owner at its brainstorm and its checkpoints (the cards askOwner
 * files, owner.ts), and how the owner's answer is taken in (sessions.ts settle):
 *  - a brainstorm probe or bank question (B1 to B6, the Q keys): sent as a draft to approve
 *    (proposal), a question with no draft (ask), or the planner's opinion the owner asked for.
 *    Approved: the draft is the owner's answer (approved), an ask asks for the planner's opinion
 *    (the question reopens for it), the opinion is accepted (kept as the planner's). A note: the
 *    owner's own words are the answer. Either way a probe reopens for the planner's challenge, and a
 *    bank question stands;
 *  - O4's intent read-back: approved, the reading stands confirmed; a note reopens O4 with the
 *    owner's words kept on it (ownerReplies), for the planner to rewrite the reading against, and
 *    the read-back goes to them again;
 *  - O7's unknowns and spikes: approved, they stand; a note reopens O7 with the owner's words kept,
 *    which a spike the owner asked for must quote (shared/planning/rapid.ts spikesProblem);
 *  - O8's approach pick: approved, the recommendation is the pick; a note naming one approach as
 *    listed makes it the pick; any other note reopens O8 with the owner's words kept;
 *  - the whole draft (O14, S8, E8): approved, it stands and the sequence commits; a note starting
 *    with a key of a question of the session's sequence that stands (such as "O8:") reopens that
 *    question, and every answer built on it, the review included; any other note reopens the
 *    review itself;
 *  - the older waits (R3, R5, S1, S2, E4): approved, the answer stands; a note reopens it.
 * A move that decides nothing (the card cancelled, say) reopens the answer that waited, with the
 * owner's reason.
 */

export interface Waiting {
  key: string;
  on: PlanWait;
  taskId: number;
  stored: Record<string, unknown>;
}

export interface Taken {
  result: PlanDecidedResult;
  // the question the result applies to: the one that waited, or the one a draft's note names
  key: string;
  // the answer `key` now holds
  answer: unknown;
  // why `key` reopened; null when it stands
  why: string | null;
}

const quoted = (text: string): string => `"${text}"`;

// The planner's words as a markdown block quote, a line at a time so a multi-line text stays one.
const blockQuote = (text: string): string =>
  text
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n');

// How to answer on the card, one line per answer; the answer to recommend first.
const onCard = (answers: ReadonlyArray<readonly [label: string, does: string]>): string =>
  ['**On this card**', '', ...answers.map(([label, does]) => `- **${label}**: ${does}`)].join('\n');

const probeOf = (key: string): { title: string; ask: string } =>
  [...PROBES, ...BANK].find((question) => question.key === key) ?? { title: key, ask: key };

const CARD_NOTE =
  'Approve, or reject with a note: on this card a note is how you answer in your own words, and it reaches the planner as yours.';

// A brainstorm probe or bank question, sent to the owner as `stored.sent` says.
export const probeAsk = (
  sessionId: number,
  key: string,
  stored: Pick<StoredProbe, 'sent' | 'draft'>,
): OwnerAsk => {
  const probe = probeOf(key);
  const on: PlanWait = PROBES.some((entry) => entry.key === key) ? 'probe' : 'bank';
  const asked = `**${key} ${probe.title}**\n\n${probe.ask}`;
  const draft = stored.draft ?? '';
  const sent = stored.sent ?? 'ask';
  const detail = {
    proposal: `${asked}\n\n**The planner's draft of your answer**\n\n${blockQuote(draft)}`,
    ask: asked,
    opinion: `${asked}\n\n**The planner's opinion, which you asked for**\n\n${blockQuote(draft)}`,
  }[sent];
  const answers = {
    proposal: onCard([
      ['Approve', 'make the draft your answer'],
      ['Reject with a note', 'answer in your own words instead; your note is your answer'],
    ]),
    ask: onCard([
      ['Reject with a note', 'answer in your own words; your note is your answer'],
      ['Approve', "hear the planner's opinion first"],
    ]),
    opinion: onCard([
      ['Approve', "accept it; it is kept as the planner's opinion, never as your words"],
      ['Reject with a note', 'answer in your own words instead; your note is your answer'],
    ]),
  }[sent];
  return {
    on,
    title: `Brainstorm ${key}, ${probe.title}: ${probe.ask}`,
    notes: [
      `Planning session ${sessionId} asks you this before it plans anything, one question at a time, and waits on your answer. What you answer is this card's blocked reason, which the hub wrote from the answer the session stored.`,
      '',
      CARD_NOTE,
      'Once you have answered, the planner writes its own challenge to your answer, kept as its words, not yours.',
    ].join('\n'),
    reason: `${detail}\n\n${answers}`,
    detail,
    approve: {
      proposal: 'Use the draft',
      ask: "Ask for the planner's opinion",
      opinion: 'Accept the opinion',
    }[sent],
  };
};

const planName = (planId: number | null): string =>
  planId === null ? 'the plan' : `plan #${planId}`;

// O4: the planner's reading of the intent and what it is unsure of.
export const readBackAsk = (
  sessionId: number,
  planId: number | null,
  mission: MissionAnswer,
): OwnerAsk => {
  const detail = [
    `**The planner's reading of your intent**\n\n${blockQuote(mission.reading)}`,
    mission.unsure.length === 0
      ? 'It is unsure of nothing.'
      : [
          '**It is unsure of**',
          '',
          ...mission.unsure.map((question, index) => `${index + 1}. ${question}`),
        ].join('\n'),
  ].join('\n\n');
  return {
    on: 'readBack',
    title: `Intent read-back for ${planName(planId)}: is this what you meant?`,
    notes: [
      `Planning session ${sessionId} reads your intent back to you before it measures or plans anything, and waits on your answer. The reading and its questions are this card's blocked reason, written by the hub from the stored answer.`,
      '',
      `Who: ${mission.who}`,
      `What: ${mission.what}`,
      `Why: ${mission.why}`,
      `End state: ${mission.endState}`,
      '',
      CARD_NOTE,
    ].join('\n'),
    reason: `${detail}\n\n${onCard([
      [
        'Approve',
        mission.unsure.length === 0
          ? 'the reading is right'
          : 'the reading is right and its questions can be left to the planner',
      ],
      [
        'Reject with a note',
        `${mission.unsure.length === 0 ? 'correct it' : 'answer its questions or correct the reading'}; your note is kept as your answer, and the planner rewrites the reading against it and asks you again`,
      ],
    ])}`,
    detail,
    approve: 'The reading is right',
  };
};

// O7: the unknowns R6 named, the unproven seams of O6, and the spikes and cuts proposed.
export const spikesAsk = (
  sessionId: number,
  planId: number | null,
  answered: Answered,
  answer: SpikesAnswer,
): OwnerAsk => {
  const unknowns = v.safeParse(UnknownsAnswerSchema, answered['R6']);
  const items = unknowns.success ? (unknowns.output.items ?? []) : [];
  const searched = unknowns.success ? (unknowns.output.searched ?? []) : [];
  const foundation = v.safeParse(FoundationAnswerSchema, answered['O6']);
  const seams = unprovenSeams(foundation.success ? foundation.output : undefined);
  const covered = (spike: SpikesAnswer['spikes'][number]): string => {
    if (spike.covers.unknown !== undefined) return `unknown ${spike.covers.unknown}`;
    if (spike.covers.seam !== undefined) return `seam "${spike.covers.seam}"`;
    return `your request: ${quoted(spike.covers.owner ?? '')}`;
  };
  const bullets = (lines: ReadonlyArray<string>): string =>
    lines.map((line) => `- ${line}`).join('\n');
  const detail = [
    items.length === 0
      ? `**Unknowns (R6)** — none. The planner searched:\n\n${bullets(
          searched.length === 0
            ? ['nothing named']
            : searched.map((entry) => `**${entry.where}** — ${entry.what}`),
        )}`
      : `**Unknowns (R6)**\n\n${items.map((item, index) => `${index + 1}. ${item.question}`).join('\n')}`,
    seams.length === 0
      ? '**Unproven seams (O6)** — none.'
      : `**Unproven seams (O6)**\n\n${bullets(seams)}`,
    answer.spikes.length === 0
      ? '**Spikes** — none.'
      : `**Spikes**\n\n${answer.spikes
          .map(
            (spike) =>
              `- **${spike.key}** ${spike.title}\n  - covers ${covered(spike)}\n  - ${spike.timeBoxMinutes} minutes\n  - predicted: ${spike.predicted}`,
          )
          .join('\n')}`,
    ...((answer.cut ?? []).length === 0
      ? []
      : [
          `**Cut, not spiked**\n\n${bullets(
            (answer.cut ?? []).map(
              (cut) =>
                `${cut.unknown === undefined ? `seam "${cut.seam ?? ''}"` : `unknown ${cut.unknown}`}: ${cut.why}`,
            ),
          )}`,
        ]),
  ].join('\n\n');
  return {
    on: 'spikes',
    title: `Unknowns and spikes for ${planName(planId)}: add or cut before they stand`,
    notes: [
      `Planning session ${sessionId} shows you what it does not know and what it will spike to find out, and waits on your answer. The list is this card's blocked reason, written by the hub from the stored answers.`,
      '',
      CARD_NOTE,
    ].join('\n'),
    reason: `${detail}\n\n${onCard([
      ['Approve', 'let them stand'],
      [
        'Reject with a note',
        'add or cut; the planner answers again against your words and you see the list again',
      ],
    ])}`,
    detail,
    approve: 'They stand',
  };
};

// O8: the approaches, their tradeoffs and the planner's recommendation.
export const approachAsk = (
  sessionId: number,
  planId: number | null,
  answer: ApproachAnswer,
): OwnerAsk => {
  const detail = [
    `**The planner recommends ${quoted(answer.recommend)}**\n\n${blockQuote(answer.why)}`,
    [
      '**The approaches**',
      '',
      ...answer.approaches.map(
        (approach, index) => `${index + 1}. **${approach.name}** — ${approach.tradeoffs ?? ''}`,
      ),
    ].join('\n'),
  ].join('\n\n');
  return {
    on: 'approach',
    title: `Pick the approach for ${planName(planId)}`,
    notes: [
      `Planning session ${sessionId} lays out its approaches and its recommendation, and waits for your pick. They are this card's blocked reason, written by the hub from the stored answer.`,
      '',
      CARD_NOTE,
    ].join('\n'),
    reason: `${detail}\n\n${onCard([
      ['Approve', 'take the recommendation'],
      [
        'Reject with a note',
        'name another approach as listed to pick it; a note naming none of them, or several, sends the planner back to the approach with your words',
      ],
    ])}`,
    detail,
    approve: 'Take the recommendation',
  };
};

// The whole draft, before anything commits: `draft` is the plan as it would be written, and
// `sections` which questions each part comes from.
export const draftAsk = (
  sessionId: number,
  { name, sections, draft }: { name: string; sections: string; draft: string },
): OwnerAsk => ({
  on: 'draft',
  title: `Review the whole draft of ${name} before it commits`,
  notes: [
    `Planning session ${sessionId} shows you the whole draft before anything commits or any card is made, and waits on your answer. The draft below is written by the hub from the stored answers.`,
    '',
    `Where each part comes from: ${sections}`,
    '',
    draft,
  ].join('\n'),
  reason: `The whole draft of ${name} is in this card's notes, each part with the questions it comes from.\n\n${onCard(
    [
      ['Approve', 'commit it'],
      [
        'Reject with a note',
        'send it back; start the note with the key of the question it is about (such as O8:) and that question reopens with your words, and so does everything built on it; a note with no key goes back to the planner to place',
      ],
    ],
  )}`,
  // the draft is long: the chat points at the card's notes, where each part is written out
  detail: `The whole draft of ${name} is in the notes of the card, each part with the questions it comes from. Any answer but approving sends it back.`,
  approve: 'Commit it',
});

const LEGACY: ReadonlyArray<PlanWait> = ['intent', 'risk', 'mission', 'cap', 'round'];

// The key a draft review's note starts with: letters then digits, such as O8 or S5.
const keyOf = (note: string): string | null =>
  /^\s*\[?([A-Z]{1,2}\d{1,2})\b/u.exec(note)?.[1] ?? null;

type Replied = Exclude<OwnerReply, { state: 'waiting' }>;

const withdrawnWhy = (on: PlanWait, note: string | null): string =>
  `The owner moved the ${LEGACY.includes(on) ? 'approval card' : `${WAIT_NAMES[on]} card`} on without ${LEGACY.includes(on) ? 'deciding' : 'answering'}${note === null ? '' : `: ${note}`}`;

const replies = (stored: Record<string, unknown>, words: string): Array<string> => [
  ...ownerNotesOf(stored),
  words,
];

// A probe's or bank question's answer taken in.
const takeProbe = (wait: Waiting, reply: Exclude<Replied, { state: 'withdrawn' }>): Taken => {
  const stored = storedProbe(wait.stored) ?? {};
  const bank = wait.on === 'bank';
  const settled = (fields: Partial<StoredProbe>): Taken => {
    const answer = { ...wait.stored, ...fields, settled: true };
    return bank
      ? { result: 'stands', key: wait.key, answer, why: null }
      : {
          result: 'challenge',
          key: wait.key,
          answer: { ...answer, pendingChallenge: true },
          why: `The owner answered ${wait.key} on its card: record your challenge, your own pushback on their answer, with {"challenge": "..."}`,
        };
  };
  if (reply.state === 'replied') {
    return settled({
      form: 'ownerNote',
      words: reply.words,
      ...(stored.draft === undefined ? {} : { overrode: stored.draft }),
    });
  }
  if (stored.sent === 'ask') {
    return {
      result: 'opinion',
      key: wait.key,
      answer: { ...wait.stored, settled: true },
      why: `The owner asked for your opinion on ${wait.key}: answer it with {"opinion": "..."}, which goes to them to accept or override`,
    };
  }
  return settled({
    form: stored.sent === 'opinion' ? 'opinion' : 'approved',
    words: stored.draft ?? '',
  });
};

// A checkpoint's answer taken in: the read-back, the unknowns and spikes, the approach pick.
const takeCheckpoint = (wait: Waiting, reply: Exclude<Replied, { state: 'withdrawn' }>): Taken => {
  if (reply.state === 'approved') {
    if (wait.on === 'approach') {
      const approach = v.parse(StoredApproachSchema, wait.stored);
      return {
        result: 'stands',
        key: wait.key,
        answer: { ...wait.stored, pick: approach.recommend, pickedBy: 'approved', approved: true },
        why: null,
      };
    }
    return {
      result: 'stands',
      key: wait.key,
      answer: { ...wait.stored, approved: true },
      why: null,
    };
  }
  if (wait.on === 'approach') {
    const picked = approachNamed(v.parse(StoredApproachSchema, wait.stored), reply.words);
    if (picked !== null) {
      return {
        result: 'stands',
        key: wait.key,
        answer: {
          ...wait.stored,
          pick: picked,
          pickedBy: 'owner',
          ownerWords: reply.words,
          settled: true,
        },
        why: null,
      };
    }
  }
  const redo = {
    readBack: 'rewrite your reading against their words; the read-back goes to them again',
    spikes: 'answer again against their words; the list goes to them again',
    approach:
      'their note names none of the approaches, or several: answer again against it; the pick goes to them again',
  }[wait.on as 'readBack' | 'spikes' | 'approach'];
  return {
    result: 'reopened',
    key: wait.key,
    answer: { ...wait.stored, ownerReplies: replies(wait.stored, reply.words) },
    why: `The owner answered the ${WAIT_NAMES[wait.on]} in their own words: ${quoted(reply.words)}. ${wait.key} is reopened: ${redo}`,
  };
};

/*
 * The owner's answer to what `wait` asked, taken in (see the header). `reopenable` says whether a
 * key a draft's note names may reopen: a question of the session's sequence that stands.
 */
export const takeIn = (
  wait: Waiting,
  reply: Replied,
  reopenable: (key: string) => boolean,
): Taken => {
  if (reply.state === 'withdrawn') {
    return {
      result: 'reopened',
      key: wait.key,
      answer: wait.stored,
      why: withdrawnWhy(wait.on, reply.note),
    };
  }
  if (LEGACY.includes(wait.on)) {
    return reply.state === 'approved'
      ? { result: 'stands', key: wait.key, answer: { ...wait.stored, approved: true }, why: null }
      : {
          result: 'reopened',
          key: wait.key,
          answer: wait.stored,
          why: `The owner rejected the ${WAIT_NAMES[wait.on]}: ${reply.words}`,
        };
  }
  if (wait.on === 'probe' || wait.on === 'bank') return takeProbe(wait, reply);
  if (wait.on !== 'draft') return takeCheckpoint(wait, reply);
  if (reply.state === 'approved') {
    return {
      result: 'stands',
      key: wait.key,
      answer: { ...wait.stored, approved: true },
      why: null,
    };
  }
  const named = keyOf(reply.words);
  if (named !== null && named !== wait.key && reopenable(named)) {
    return {
      result: 'reopened',
      key: named,
      answer: null,
      why: `The owner reviewed the whole draft and sent ${named} back: ${quoted(reply.words)}`,
    };
  }
  return {
    result: 'reopened',
    key: wait.key,
    answer: wait.stored,
    why: `The owner reviewed the whole draft and sent it back: ${quoted(reply.words)}${named === null ? '' : ` (${named} is not a question of this sequence that stands)`}. Find the question it is about, revisit it with plan_revisit and answer it again, or send the draft again as it is`,
  };
};
