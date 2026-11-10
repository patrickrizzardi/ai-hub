import * as v from 'valibot';
import {
  ownerNotesOf,
  plannerAnswer,
  StoredApproachSchema,
} from '../../../shared/planning/checkpoint';
import { SpikesAnswerSchema } from '../../../shared/planning/rapid';
import type { Answered } from '../../../shared/planning/sequences';

/*
 * The plan paragraphs' building blocks (rapid.ts, strategicCommit.ts, experimentCommit.ts), and how
 * a plan records what the owner answered at the rapid checkpoints (checkpoints.ts): the intent
 * read-back, the cuts at the unknowns and spikes, and the approach they picked.
 */

export type Paragraph = Array<string | null>;

export const lines = (parts: Paragraph): string => parts.filter((part) => part !== null).join('\n');

export const bulleted = (items: ReadonlyArray<string>, none: string): string =>
  items.length === 0 ? none : items.map((item) => `- ${item}`).join('\n');

// How the owner answered the intent read-back (O4's card): their words, kept on the answer, and
// whether they approved the reading as it stands.
export const readBackLines = (stored: unknown): Paragraph => {
  const replies = ownerNotesOf(stored);
  const approved = (stored as { approved?: boolean } | null | undefined)?.approved === true;
  return [
    '',
    approved
      ? "**Intent read-back**: the owner confirmed the planner's reading"
      : '**Intent read-back**: not confirmed by the owner',
    ...replies.map((reply) => `> The owner, answering the read-back: ${reply}`),
  ];
};

// The unknowns and seams O7 cut instead of spiking, which the owner saw on its card.
export const cutLines = (answered: Answered): Array<string> => {
  const cut = v.parse(SpikesAnswerSchema, plannerAnswer(answered['O7'])).cut ?? [];
  return cut.length === 0
    ? []
    : [
        `**Cut, not spiked** (shown to the owner at the unknowns and spikes check):\n${bulleted(
          cut.map(
            (entry) =>
              `${entry.unknown === undefined ? `seam "${entry.seam ?? ''}"` : `unknown ${entry.unknown}`}: ${entry.why}`,
          ),
          '',
        )}`,
      ];
};

// The approach as the owner picked it at O8's card, against the planner's recommendation.
export const approachLines = (stored: unknown): Array<string> => {
  const approach = v.parse(StoredApproachSchema, stored);
  const pick = approach.pick ?? approach.recommend ?? '';
  const by = {
    owner: 'picked by the owner',
    approved: "the planner's recommendation, approved by the owner",
    none: 'not picked by the owner yet',
  }[approach.pickedBy ?? 'none'];
  return [
    `**Approach** (${by}): ${pick}`,
    ...(approach.recommend === undefined
      ? [`**Why**: ${approach.why}`]
      : [`**The planner recommended** ${approach.recommend}: ${approach.why}`]),
    ...(approach.ownerWords === undefined
      ? []
      : [`**The owner's pick, in their words**: ${approach.ownerWords}`]),
  ];
};
