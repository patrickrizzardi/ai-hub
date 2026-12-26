import * as v from 'valibot';
import { z } from 'zod';
import { SHORT_TEXT_MAX, ShortText, Text } from '../../../../shared/planning/answers';
import { issuesText } from '../../validation';

export const FACT_SOURCE_FORMS =
  '"card #123", "path/to/file.ts:42" (or ":42-60"), "note <the note title>" or "unverified"';

const INTENT_EXAMPLE =
  'intent: {"quote": "can we make it mechanical where it forces you to think", "source": "the owner, 2026-12-26"} or {"quote": "<the line of your own brief>", "source": "my brief from my dispatcher, card #4020"}';
const FACTS_EXAMPLE = `facts: [{"claim": "the input schema is in dispatchAgent.ts", "source": "server/modules/claude/tools/dispatchAgent.ts:51"}, {"claim": "the MCP page lists databases", "source": "unverified"}]`;
const FIX_ADVICE =
  'State the real intent and the real sources; filler or a made-up source defeats the check and the agent builds on it.';

const FACT_SOURCE_PATTERN = /^(?:unverified|card #\d+|note \S.*|[^\s:]+:\d+(?:-\d+)?)$/u;

const FactSourceSchema = v.pipe(
  ShortText,
  v.regex(FACT_SOURCE_PATTERN, `must be ${FACT_SOURCE_FORMS}`),
);

const IntentSchema = v.strictObject({ quote: Text, source: ShortText });
const FactsSchema = v.pipe(
  v.array(v.strictObject({ claim: Text, source: FactSourceSchema })),
  v.minLength(1, 'Required: at least one fact, or one fact marked unverified'),
);

type Intent = v.InferOutput<typeof IntentSchema>;
type Facts = v.InferOutput<typeof FactsSchema>;
export interface Brief {
  intent: Intent;
  facts: Facts;
}

export const briefFieldSchemas = {
  intent: z.strictObject({ quote: z.string(), source: z.string() }).optional(),
  facts: z.array(z.strictObject({ claim: z.string(), source: z.string() })).optional(),
};

export interface BriefInput {
  intent?: unknown;
  facts?: unknown;
}

export const parseBrief = ({
  intent,
  facts,
}: BriefInput): { brief: Brief } | { refused: string } => {
  const refusals: Array<string> = [];
  const checkedIntent = v.safeParse(v.object({ intent: IntentSchema }), { intent });
  if (!checkedIntent.success) {
    refusals.push(
      intent === undefined
        ? `intent: Required. ${INTENT_EXAMPLE}`
        : `${issuesText(checkedIntent.issues, 'intent')}. ${INTENT_EXAMPLE}`,
    );
  }
  const checkedFacts = v.safeParse(v.object({ facts: FactsSchema }), { facts });
  if (!checkedFacts.success) {
    refusals.push(
      facts === undefined
        ? `facts: Required. ${FACTS_EXAMPLE}`
        : `${issuesText(checkedFacts.issues, 'facts')}. ${FACTS_EXAMPLE}`,
    );
  }
  if (!checkedIntent.success || !checkedFacts.success) {
    return { refused: `${refusals.join(' | ')} ${FIX_ADVICE}` };
  }
  return { brief: { intent: checkedIntent.output.intent, facts: checkedFacts.output.facts } };
};

export const BRIEF_ONLY_FOR_NEW_WORK =
  'intent and facts are only for new work (a new agent without replacesSessionId): a session you continue and a replacement already have their brief.';

const factsLines = (facts: Facts): Array<string> =>
  facts.map(({ claim, source }) => `- ${claim} (source: ${source})`);

const BRIEF_HEADER_FOR_AGENT =
  'What the agent that dispatched you states about this task (its words, not the hub’s):';

export const briefMessageText = ({ intent, facts }: Brief): string =>
  [
    BRIEF_HEADER_FOR_AGENT,
    `Intent (${intent.source}):\n${intent.quote}`,
    `Facts the task relies on, each with its source:\n${factsLines(facts).join('\n')}`,
  ].join('\n\n');

const FEATURE_KINDS = ['feature', 'fix', 'scout', 'chore'] as const;
type CardKind = (typeof FEATURE_KINDS)[number];

const AlreadyExistsSchema = v.union(
  [
    v.strictObject({ scoutCardId: v.pipe(v.number(), v.integer(), v.minValue(1)) }),
    v.strictObject({ noneReason: ShortText }),
  ],
  'must be {"scoutCardId": 123} or {"noneReason": "<one line>"}',
);
type AlreadyExists = v.InferOutput<typeof AlreadyExistsSchema>;

const ALREADY_EXISTS_EXAMPLE =
  'alreadyExists: {"scoutCardId": 4019} (the card that searched for features to reuse) or {"noneReason": "new endpoint; nothing like it in the repo, grep for X found none"}';

export const alreadyExistsSchema = z
  .union([
    z.strictObject({ scoutCardId: z.number().int().positive() }),
    z.strictObject({ noneReason: z.string().max(SHORT_TEXT_MAX) }),
  ])
  .optional()
  .describe(
    'Only with kind feature: scoutCardId, a card of yours that searched for something to reuse, or noneReason, one line on why there was nothing to look for',
  );

const parseAlreadyExists = (
  kind: CardKind,
  given: unknown,
): { alreadyExists: AlreadyExists | null } | { refused: string } => {
  if (kind !== 'feature') {
    return given === undefined
      ? { alreadyExists: null }
      : { refused: 'alreadyExists is only for a card with kind "feature".' };
  }
  const checked = v.safeParse(AlreadyExistsSchema, given);
  if (checked.success) return { alreadyExists: checked.output };
  const why =
    given === undefined
      ? 'Required for kind "feature"'
      : issuesText(checked.issues, 'alreadyExists');
  return {
    refused: `alreadyExists: ${why}. ${ALREADY_EXISTS_EXAMPLE}. Look for an existing feature first (a card that searches, or a search) and say what you found; a filler reason does not count.`,
  };
};

const briefNotesText = (
  { intent, facts }: Brief,
  kind: CardKind,
  alreadyExists: AlreadyExists | null,
): string =>
  [
    `**Intent** (${intent.source}): ${intent.quote}`,
    `**Facts** (each with its source):\n${factsLines(facts).join('\n')}`,
    `**Kind:** ${kind}`,
    ...(alreadyExists === null
      ? []
      : [
          `**Already exists?** ${
            'scoutCardId' in alreadyExists
              ? `see card #${alreadyExists.scoutCardId}`
              : alreadyExists.noneReason
          }`,
        ]),
  ].join('\n\n');

export const cardKindSchema = z
  .enum(FEATURE_KINDS)
  .optional()
  .describe(
    'What the card is for; a feature also needs alreadyExists. scout: a card that searches or maps',
  );

const KIND_REQUIRED = `kind: Required, one of ${FEATURE_KINDS.join(', ')}. A card for a new feature also needs alreadyExists: ${ALREADY_EXISTS_EXAMPLE}.`;

interface NewCardFields {
  kind?: unknown;
  intent?: unknown;
  facts?: unknown;
  alreadyExists?: unknown;
}

export const parseNewCard = (
  fields: NewCardFields,
): { notesTail: string; scoutCardId: number | null } | { refused: string } => {
  const checkedKind = v.safeParse(v.picklist(FEATURE_KINDS), fields.kind);
  if (!checkedKind.success) return { refused: KIND_REQUIRED };
  const checkedBrief = parseBrief(fields);
  if ('refused' in checkedBrief) return checkedBrief;
  const checkedExists = parseAlreadyExists(checkedKind.output, fields.alreadyExists);
  if ('refused' in checkedExists) return checkedExists;
  const { alreadyExists } = checkedExists;
  return {
    notesTail: briefNotesText(checkedBrief.brief, checkedKind.output, alreadyExists),
    scoutCardId:
      alreadyExists !== null && 'scoutCardId' in alreadyExists ? alreadyExists.scoutCardId : null,
  };
};
