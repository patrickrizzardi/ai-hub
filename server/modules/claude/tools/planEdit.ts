import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import {
  intentSources,
  measureKinds,
  planLevels,
  planRigors,
  planStyles,
} from '../../../../shared/validation/Board';
import type { BoardPlanPageView } from '../../../../shared/validation/Board';
import { AGENT_PLAN_CAPS, CANCELLED_MARK, cancelNoteOf } from '../../board/agentPlans';
import { escapePromptText, neutralizePromptTags } from '../../notes/promptText';
import { failure, reasonField, toolText, readOnly } from './contract';
import type { HubOps } from './contract';
import { OWNER_READS } from '../../../../shared/ownerText';

/*
 * edit_plan, archive_plan and read_cancelled_plans: an agent changing a plan it leads, cancelling
 * it, and listing the cancelled plans read_board leaves out (board/agentPlans.ts decides who may and
 * what is refused). Granted by attaching each to the agent (shared/validation/Claude.ts
 * attachedHubTools).
 */

const EDIT_PLAN_DESCRIPTION = `Change a plan: its title, project, level, style and styleFields, rigor, parent plan and its line, the plan it supersedes, its OPORD paragraphs (or its hand-written body), its measures and its own verifier list: everything but the intent and the status. The intent is the owner's words, so no agent changes, adds or drops it, and intentSource and intentMessageId cannot be sent; when the intent is wrong, cancel the plan with archive_plan and plan the work again with plan_start. The status moves with archive_plan (cancel) or by the owner; cards move with move_task and are written with create_task and update_task. A plan's place under a strategic plan is its parent and the line of that parent's lines of effort it is planned on, kept together: attaching sets both (the line is added to the parent's record of that line's child plans), moving to another line sends lineKey, and detaching (parentPlanId null) takes the plan off the line it was on. Send only the fields you change, at least one, and version: if the plan changed since you read it, nothing is written and the refusal shows the current plan whole, its version and paragraphs, to merge your change into and send again. While a plan has paragraphs its body is rendered from them and body is refused. A paragraph sits under its section heading already. Answers at once with the plan as saved, its new version and paragraphs; the owner's open board shows the change.`;

const ARCHIVE_PLAN_DESCRIPTION = `Archive a plan by cancelling it: its status becomes cancelled, so it drops out of read_board's plan list and the owner's plan lists (read_cancelled_plans lists cancelled plans, and read_board with the plan's planId still shows it). The hub appends a line "${CANCELLED_MARK} by agent <your name> #<your id>: <reason>" to the plan's command and signal paragraph, or to its body when the plan has no paragraphs, so the owner reads it on the plan. Refused while any card on the plan is open (any status but done and cancelled): the refusal names those cards, and you cancel or finish each with move_task first. Refused for a plan cancelled already; a done plan can be cancelled. Only the owner moves a cancelled plan back. Answers at once with the plan as saved and its new version; the sessions watching the plan are woken. It changes no card and deletes nothing.`;

const READ_CANCELLED_PLANS_DESCRIPTION = `List the owner's cancelled plans, which read_board leaves out of its plan list; read-only. Newest first, up to ${AGENT_PLAN_CAPS.listed} (the reply says how many more matched), each with its id, title, project, level, style, parent plan, version and the reason archive_plan recorded (none for a plan the owner or an abandoned planning session cancelled). It lists every cancelled plan of the owner in the filter: which cards you can see does not hide a plan.`;

const id = z.number().int().positive();

const styleNames = Object.keys(planStyles) as [
  keyof typeof planStyles,
  ...Array<keyof typeof planStyles>,
];

const paragraphText = z.string().max(50_000);

const editInput = {
  planId: id.describe('The plan to change (read_board lists plans with their ids and versions)'),
  version: id.describe("The plan's version as you last read it (read_board, or this tool's reply)"),
  title: z.string().min(1).max(300).optional().describe('The new title'),
  projectId: id
    .optional()
    .describe(
      "One of the owner's projects (list_projects); every plan belongs to one, so it cannot be cleared",
    ),
  body: z.string().max(200_000).optional().describe(`The hand-written body. ${OWNER_READS}`),
  level: z.enum(planLevels).nullable().optional().describe('The level; null clears it'),
  style: z
    .enum(styleNames)
    .nullable()
    .optional()
    .describe('The style; null clears it. Changing it without styleFields clears the styleFields'),
  styleFields: z
    .record(z.string(), z.unknown())
    .nullable()
    .optional()
    .describe(
      "The style's own record, checked against that style's schema (only the strategic and experiment styles take one); send it with style in the same call; null clears it",
    ),
  rigor: z.enum(planRigors).optional().describe('The rigor'),
  parentPlanId: id
    .nullable()
    .optional()
    .describe(
      "The parent plan: one of the owner's plans, not this one and not one whose own parents lead back to it; null clears it, and with it the line. Setting a different parent needs lineKey; clearing the parent of an operational plan needs noParentReason",
    ),
  lineKey: z
    .string()
    .min(1)
    .max(32)
    .nullable()
    .optional()
    .describe(
      "The key of the line of the parent plan's lines of effort this plan is planned on (a strategic plan's lines); the parent must be a committed strategic plan with that line, sent with parentPlanId or already set. Left out, the line stays when the parent does and clears when the parent changes; null clears it",
    ),
  noParentReason: z
    .string()
    .min(1)
    .max(2000)
    .nullable()
    .optional()
    .describe(
      'One sentence on why this plan belongs under no strategic plan; sent with parentPlanId null, refused while the plan has a parent. Setting a parent clears it',
    ),
  supersedesPlanId: id
    .nullable()
    .optional()
    .describe(
      'The plan this one supersedes, under the same limits (its superseded chain must not lead back here); null clears it',
    ),
  paragraphs: z
    .object({
      situation: paragraphText.optional(),
      mission: paragraphText.optional(),
      intent: paragraphText
        .optional()
        .describe(
          "The plan's intent character for character as the plan holds it, copied from the paragraphs this tool's reply or refusal shows; a changed intent, or one left out while the plan has one, is refused. Leave it out when the plan has none",
        ),
      execution: paragraphText.optional(),
      support: paragraphText.optional(),
      commandSignal: paragraphText.optional(),
    })
    .nullable()
    .optional()
    .describe(
      `Every paragraph the plan keeps: it replaces all of them, and a paragraph left out is dropped (except the intent, which must come back unchanged). Each paragraph: ${OWNER_READS}. null turns the paragraphs off and keeps the last rendered body as a hand-written one; refused when the plan has an intent paragraph`,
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
      'The measures of effectiveness and performance; replaces the whole list, and [] clears it',
    ),
  verifierAgentIds: z
    .array(id)
    .max(50)
    .nullable()
    .optional()
    .describe(
      "The plan's own allowed verifier agents, distinct ids of the owner's agents (view_org shows them); replaces the whole list. [] allows none, null goes back to the org's list",
    ),
};

const archiveInput = {
  planId: id.describe('The plan to cancel (read_board lists plans with their ids)'),
  reason: reasonField({
    max: AGENT_PLAN_CAPS.reason,
    describe: 'Why the plan is cancelled; written on the plan',
  }),
};

const cancelledInput = {
  projectId: id
    .optional()
    .describe('Only plans of this project (list_projects); leave out for every project'),
};

const verifiersText = (ids: ReadonlyArray<number> | null): string => {
  if (ids === null) return "the org's list";
  return ids.length === 0 ? 'none allowed' : ids.map((each) => `#${each}`).join(', ');
};

const headLine = (plan: BoardPlanPageView): string =>
  `Plan #${plan.id} "${escapePromptText(plan.title)}": ${plan.status}, version ${plan.version}, project ${plan.projectId}, level ${plan.level ?? 'none'}, style ${plan.style ?? 'none'}, rigor ${plan.rigor}, parent ${plan.parentPlanId === null ? 'none' : `#${plan.parentPlanId}`}, line ${plan.lineKey ?? 'none'}, supersedes ${plan.supersedesPlanId === null ? 'none' : `#${plan.supersedesPlanId}`}.`;

// One plan whole, as edit_plan answers it and a refused edit shows it: what a merge needs.
export const planPageText = (plan: BoardPlanPageView): string =>
  [
    headLine(plan),
    `Intent source: ${plan.intentSource ?? 'none'} (${intentSources.join(' or ')}; not editable).`,
    ...(plan.noParentReason === null
      ? []
      : [`No parent because: ${neutralizePromptTags(plan.noParentReason)}`]),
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
export const sentFields = (input: Record<string, unknown>): Record<string, unknown> =>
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
    readOnly,
  );
