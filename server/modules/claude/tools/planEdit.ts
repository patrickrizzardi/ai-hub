import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import {
  intentSources,
  measureKinds,
  opordParagraphs,
  planLevels,
  planRigors,
  planStyles,
} from '../../../../shared/validation/Board';
import type { BoardPlanPageView } from '../../../../shared/validation/Board';
import { AGENT_PLAN_CAPS, CANCELLED_MARK, cancelNoteOf } from '../../board/agentPlans';
import { escapePromptText, neutralizePromptTags } from '../../notes/promptText';
import { failure, toolText } from './contract';
import type { HubOps } from './contract';
import { OWNER_MARKDOWN, OWNER_MARKDOWN_FIELD, PLAN_SHAPE } from '../../../../shared/ownerText';

/*
 * edit_plan, archive_plan and read_cancelled_plans: an agent changing a plan it leads, cancelling
 * it, and listing the cancelled plans read_board leaves out (board/agentPlans.ts decides who may and
 * what is refused). Granted by attaching each to the agent (shared/validation/Claude.ts
 * attachedHubTools).
 */

const PARAGRAPH_KEYS = opordParagraphs.map(([key]) => key).join(', ');

const WHO = `Only the plan's leader (the agent whose planning session made the plan) or an agent that leads its leader may call it; a plan no planning session made has no leader, and only the owner changes it. A plan still being planned (its planning session open or waiting on the owner) is refused until that session commits or is abandoned. Another user's plan, or a missing one, answers "Plan <id> not found".`;

const EDIT_PLAN_DESCRIPTION = `Change a plan: its title, project, level, style and styleFields, rigor, parent plan, the plan it supersedes, its OPORD paragraphs (or its hand-written body), its measures and its own verifier list. Everything but the intent and the status. The intent paragraph is the owner's words, so no agent changes, adds or drops it, and intentSource and intentMessageId cannot be sent: when the intent is wrong, cancel the plan with archive_plan and plan the work again with plan_start. The status is moved by archive_plan (cancel) and by the owner, not here; cards move with move_task. ${WHO} Name the plan by planId (read_board lists plans with their ids and versions) and send version, the plan's version as you last read it: if the plan changed since, nothing is written and the refusal shows the current plan whole, its version and its paragraphs, to merge your change into and send again. Send only the fields you change: a field left out keeps its value, and at least one is needed. paragraphs replaces every paragraph at once (${PARAGRAPH_KEYS}): send each paragraph you keep, and the intent exactly as the plan holds it, character for character, copied from the paragraphs this tool's reply or refusal shows; an intent that differs, or one left out while the plan has one, is refused, and a plan with no intent paragraph takes none. While a plan has paragraphs its body is rendered from them and body is refused. Paragraphs and body: ${OWNER_MARKDOWN} ${PLAN_SHAPE} Answers at once with the plan as saved, with its new version and paragraphs; the owner's open board shows the change. It does not cancel the plan (archive_plan), move cards (move_task) or write cards (create_task, update_task).`;

const ARCHIVE_PLAN_DESCRIPTION = `Archive a plan by cancelling it: its status becomes cancelled, the board's word for a plan nobody will carry out. A cancelled plan drops out of read_board's plan list and out of the owner's plan lists; read_cancelled_plans lists cancelled plans, and read_board with the plan's planId still shows it. reason (required, 1 to ${AGENT_PLAN_CAPS.reason} characters) says why: the hub appends a line "${CANCELLED_MARK} by agent <your name> #<your id>: <reason>" to the plan's command and signal paragraph, or to its body when the plan has no paragraphs, so the owner reads it on the plan. ${WHO} Refused while any card on the plan is open (any status but done and cancelled): the refusal names those cards, and you cancel or finish each with move_task first. Refused for a plan that is cancelled already. A done plan can be cancelled, to archive it. An agent cannot undo it: only the owner moves a cancelled plan back. Answers at once with the plan as saved and its new version; the sessions watching the plan are woken with the news. It changes no card, deletes nothing and edits nothing else (edit_plan edits).`;

const READ_CANCELLED_PLANS_DESCRIPTION = `List the owner's cancelled plans, the ones read_board leaves out of its plan list: newest first, up to ${AGENT_PLAN_CAPS.listed} (the reply says how many more matched; filter by project to narrow), each with its id, title, project, level, style, parent plan, version and the reason it was cancelled when archive_plan recorded one (a plan the owner or an abandoned planning session cancelled has none recorded). Filter by projectId; leave it out for every project. It lists every cancelled plan of the owner in the filter, as read_board lists plans: which cards you can see does not hide a plan. To read one plan's cards, call read_board with its planId. Read-only: it changes nothing.`;

const id = z.number().int().positive();

const styleNames = Object.keys(planStyles) as [
  keyof typeof planStyles,
  ...Array<keyof typeof planStyles>,
];

const paragraphText = z.string().max(50_000);

const editInput = {
  planId: id.describe('The plan, by its id (read_board lists them)'),
  version: id.describe(
    "The plan's version as you last read it (read_board, or this tool's reply); a stale one is refused with the current plan",
  ),
  title: z.string().min(1).max(300).optional().describe('The new title, 1 to 300 characters'),
  projectId: id
    .optional()
    .describe(
      "One of the owner's projects (list_projects); every plan belongs to one, so it cannot be cleared",
    ),
  body: z
    .string()
    .max(200_000)
    .optional()
    .describe(
      `The body, up to 200000 characters, only for a plan with no paragraphs (refused while it has them). ${OWNER_MARKDOWN_FIELD}; ${PLAN_SHAPE}`,
    ),
  level: z.enum(planLevels).nullable().optional().describe('The level; null clears it'),
  style: z
    .enum(styleNames)
    .nullable()
    .optional()
    .describe(
      'The style; null clears it. Changing the style without sending styleFields clears the styleFields',
    ),
  styleFields: z
    .record(z.string(), z.unknown())
    .nullable()
    .optional()
    .describe(
      "The style's own record, checked against that style's schema (only the strategic and experiment styles take one); sent with style in the same call. null clears it",
    ),
  rigor: z.enum(planRigors).optional().describe('The rigor'),
  parentPlanId: id
    .nullable()
    .optional()
    .describe(
      "The parent plan: one of the owner's plans, not this one and not one whose own parents lead back to it; null clears it",
    ),
  supersedesPlanId: id
    .nullable()
    .optional()
    .describe(
      "The plan this one supersedes: one of the owner's plans, not this one and not one whose own superseded chain leads back to it; null clears it",
    ),
  paragraphs: z
    .object({
      situation: paragraphText.optional(),
      mission: paragraphText.optional(),
      intent: paragraphText
        .optional()
        .describe("The plan's intent exactly as it stands; left out only when the plan has none"),
      execution: paragraphText.optional(),
      support: paragraphText.optional(),
      commandSignal: paragraphText.optional(),
    })
    .nullable()
    .optional()
    .describe(
      `Every paragraph the plan keeps, each up to 50000 characters; it replaces all of them, and a paragraph left out is dropped (except the intent, which must come back unchanged). The body is rendered from them. Each paragraph: ${OWNER_MARKDOWN_FIELD}; ${PLAN_SHAPE} null turns the paragraphs off and keeps the last rendered body as a hand-written one; refused when the plan has an intent paragraph`,
    ),
  measures: z
    .array(
      z.object({
        kind: z.enum(measureKinds),
        text: z.string().min(1).max(2000),
      }),
    )
    .max(50)
    .optional()
    .describe(
      'The measures of effectiveness and performance, up to 50, each 1 to 2000 characters; replaces the whole list, and [] clears it',
    ),
  verifierAgentIds: z
    .array(id)
    .max(50)
    .nullable()
    .optional()
    .describe(
      "The plan's own allowed verifier agents, up to 50 distinct ids of the owner's agents (view_org shows them); replaces the whole list. [] allows none, null goes back to the org's list",
    ),
};

const archiveInput = {
  planId: id.describe('The plan to cancel, by its id (read_board lists them)'),
  reason: z
    .string()
    .min(1)
    .max(AGENT_PLAN_CAPS.reason)
    .describe(
      `Why the plan is cancelled, 1 to ${AGENT_PLAN_CAPS.reason} characters; written on the plan`,
    ),
};

const cancelledInput = {
  projectId: id.optional().describe('Only plans of this project; leave out for every project'),
};

const verifiersText = (ids: ReadonlyArray<number> | null): string => {
  if (ids === null) return "the org's list";
  return ids.length === 0 ? 'none allowed' : ids.map((each) => `#${each}`).join(', ');
};

const headLine = (plan: BoardPlanPageView): string =>
  `Plan #${plan.id} "${escapePromptText(plan.title)}": ${plan.status}, version ${plan.version}, project ${plan.projectId}, level ${plan.level ?? 'none'}, style ${plan.style ?? 'none'}, rigor ${plan.rigor}, parent ${plan.parentPlanId === null ? 'none' : `#${plan.parentPlanId}`}, supersedes ${plan.supersedesPlanId === null ? 'none' : `#${plan.supersedesPlanId}`}.`;

// One plan whole, as edit_plan answers it and a refused edit shows it: what a merge needs.
export const planPageText = (plan: BoardPlanPageView): string =>
  [
    headLine(plan),
    `Intent source: ${plan.intentSource ?? 'none'} (${intentSources.join(' or ')}; not editable).`,
    plan.measures.length === 0
      ? 'Measures: none.'
      : `Measures:\n${plan.measures.map((measure) => `- ${measure.kind}: ${neutralizePromptTags(measure.text)}`).join('\n')}`,
    `Verifier agents: ${verifiersText(plan.verifierAgentIds)}.`,
    `styleFields: ${plan.styleFields === null ? 'none' : neutralizePromptTags(JSON.stringify(plan.styleFields))}`,
    plan.paragraphs === null
      ? `No paragraphs. Body:\n${plan.body === '' ? '(empty)' : neutralizePromptTags(plan.body)}`
      : `Paragraphs (JSON; send the intent back exactly as here):\n${neutralizePromptTags(JSON.stringify(plan.paragraphs))}`,
  ].join('\n');

// Only the fields the agent sent: a field left out is not one set to undefined.
const sentFields = (input: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined));

export const editPlanTool = (ops: HubOps): ReturnType<typeof tool<typeof editInput>> =>
  tool('edit_plan', EDIT_PLAN_DESCRIPTION, editInput, async ({ planId, ...fields }) => {
    try {
      const plan = await ops.planEdit({ planId, fields: sentFields(fields) });
      return toolText(`Saved.\n${planPageText(plan)}`);
    } catch (error) {
      return failure('Edit refused', error);
    }
  });

export const archivePlanTool = (ops: HubOps): ReturnType<typeof tool<typeof archiveInput>> =>
  tool('archive_plan', ARCHIVE_PLAN_DESCRIPTION, archiveInput, async (input) => {
    try {
      const plan = await ops.planArchive(input);
      return toolText(
        `Plan #${plan.id} "${escapePromptText(plan.title)}" is cancelled, now at version ${plan.version}; your reason is written on it. read_board no longer lists it; read_cancelled_plans does.`,
      );
    } catch (error) {
      return failure('Cancel refused', error);
    }
  });

export const readCancelledPlansTool = (
  ops: HubOps,
): ReturnType<typeof tool<typeof cancelledInput>> =>
  tool(
    'read_cancelled_plans',
    READ_CANCELLED_PLANS_DESCRIPTION,
    cancelledInput,
    async (filter) => {
      try {
        const { plans, more } = await ops.plansCancelled(filter);
        if (plans.length === 0) return toolText('No cancelled plans match.');
        return toolText(
          [
            `Cancelled plans (${plans.length}), newest first:`,
            ...plans.map(
              (plan) =>
                `- ${headLine(plan)} Reason: ${neutralizePromptTags(cancelNoteOf(plan) ?? 'none recorded')}`,
            ),
            ...(more === 0
              ? []
              : [`${more} more cancelled plans not listed; filter by projectId to narrow.`]),
          ].join('\n'),
        );
      } catch (error) {
        return failure('Read refused', error);
      }
    },
    { annotations: { readOnlyHint: true } },
  );
