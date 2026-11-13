import * as v from 'valibot';
import { isHubTool } from './Claude';

/*
 * Hub suggestions (migration 102; server/modules/board/hubSuggestions.ts): what the owner's agents
 * say the hub itself needs, one row per suggestion, owned by the signed-in user. A suggestion is
 * about the hub and not about a project's work: a missing tool (`tool`), a badly worded tool
 * description (`toolDescription`), a `feature`, a `fix`, or `other`. `targetTool` names the hub tool
 * a suggestion is about when it names one. The text is an agent's, so it is untrusted: it is stored
 * and shown as plain text, and wherever it is placed into a card it is escaped the way notes are
 * (modules/notes/promptText.ts).
 *
 * Statuses: an agent's suggest_hub_change writes a suggestion as open; an agent may hold at most
 * HUB_SUGGESTION_OPEN_CAP open ones, and a further one is refused until the owner has read some.
 * The owner may archive an open one with a reason, reopen an archived one, and make a card from an
 * open one, which files it: the card is created and the suggestion marked filed, with the card's id,
 * in one transaction. Nothing moves a filed suggestion on, and no route deletes one (a deleted user's
 * go with the user).
 * There is no admin role in the hub, so a suggestion is visible to the user whose agent wrote it
 * and to no one else (.claude/plans/parked.md).
 *
 * Routes, under /api/v1, for the owner only:
 *   GET    /hub-suggestions?status=<status>     HubSuggestionView[], newest first
 *   PATCH  /hub-suggestions/:id                 HubSuggestionView; HubSuggestionUpdateSchema
 *                                               (carries `version`)
 *   POST   /hub-suggestions/:id/card            HubSuggestionView, filed; HubSuggestionCardSchema
 *                                               (carries `version`): makes a card in the named
 *                                               project's backlog
 * Another user's suggestion answers 404 like a missing one. A stale version, a move the suggestion's
 * status cannot take, and a card made from one that is not open, answer 409 with
 * `{ error, current }`, `current` the fresh suggestion; a project that is not the user's answers 400.
 * Socket: rowUpdated kind `hubSuggestion` (HubSuggestionView) for every suggestion written or moved,
 * by an agent or the owner (RowUpdated.ts).
 */

export const hubSuggestionKinds = ['tool', 'toolDescription', 'feature', 'fix', 'other'] as const;
export const hubSuggestionStatuses = ['open', 'filed', 'archived'] as const;

export type HubSuggestionKind = (typeof hubSuggestionKinds)[number];

// How a kind reads on the Lessons page's pill and in the card made from a suggestion.
export const hubSuggestionKindLabels: Record<HubSuggestionKind, string> = {
  tool: 'Missing tool',
  toolDescription: 'Tool description',
  feature: 'Feature',
  fix: 'Fix',
  other: 'Other',
};
export type HubSuggestionStatus = (typeof hubSuggestionStatuses)[number];

// How many open suggestions one agent may hold; the next is refused until the owner reads some.
export const HUB_SUGGESTION_OPEN_CAP = 5;

// The statuses a suggestion in each status may be moved to by a PATCH; a status not listed moves
// nowhere. Filing is the card route's move, not a PATCH's.
export const OWNER_SUGGESTION_MOVES: Partial<
  Record<HubSuggestionStatus, ReadonlyArray<HubSuggestionStatus>>
> = {
  open: ['archived'],
  archived: ['open'],
};

const IdSchema = v.pipe(v.number(), v.safeInteger(), v.minValue(1));
const ReasonSchema = v.pipe(v.string(), v.trim(), v.minLength(1, 'Required'), v.maxLength(2000));

const HUB_TOOL_PREFIX = 'mcp__hub__';

// The hub tool a name stands for: `record_lesson` and `mcp__hub__record_lesson` are the same one.
const toolNameOf = (name: string): string =>
  name.startsWith(HUB_TOOL_PREFIX) ? name : `${HUB_TOOL_PREFIX}${name}`;

// A hub tool, by its short or its full name, stored by its full name; anything else is refused.
const TargetToolSchema = v.pipe(
  v.string(),
  v.trim(),
  v.transform(toolNameOf),
  v.check(isHubTool, 'targetTool must be the name of a hub tool, such as record_lesson'),
);

// What suggest_hub_change writes; the suggesting agent and session come from the run, never from
// the input.
export const HubSuggestionFileSchema = v.strictObject({
  kind: v.picklist(hubSuggestionKinds),
  title: v.pipe(v.string(), v.trim(), v.minLength(1, 'Required'), v.maxLength(120)),
  body: v.pipe(v.string(), v.trim(), v.minLength(1, 'Required'), v.maxLength(4000)),
  targetTool: v.optional(v.nullable(TargetToolSchema)),
});

export type HubSuggestionFile = v.InferOutput<typeof HubSuggestionFileSchema>;

// The owner's PATCH: archive an open suggestion with the reason that stays on it, or reopen an
// archived one.
export const HubSuggestionUpdateSchema = v.pipe(
  v.strictObject({
    version: IdSchema,
    status: v.picklist(['open', 'archived']),
    reason: v.optional(ReasonSchema),
  }),
  v.check(
    (body) => body.status !== 'archived' || body.reason !== undefined,
    'Archiving a suggestion needs a reason',
  ),
);

export type HubSuggestionUpdate = v.InferOutput<typeof HubSuggestionUpdateSchema>;

// The owner's card: the project whose board gets it, and the version of the suggestion read.
export const HubSuggestionCardSchema = v.strictObject({
  version: IdSchema,
  projectId: IdSchema,
});

export type HubSuggestionCard = v.InferOutput<typeof HubSuggestionCardSchema>;

export const HubSuggestionQuerySchema = v.object({
  status: v.optional(v.picklist(hubSuggestionStatuses)),
});

export const HubSuggestionViewSchema = v.object({
  id: v.number(),
  userId: v.number(),
  // null once the suggesting agent is deleted
  agentId: v.nullable(v.number()),
  // null when it was made outside a session, and once that session is deleted
  sessionId: v.nullable(v.string()),
  kind: v.picklist(hubSuggestionKinds),
  title: v.string(),
  body: v.string(),
  // the hub tool by its full name (`mcp__hub__record_lesson`), or null
  targetTool: v.nullable(v.string()),
  status: v.picklist(hubSuggestionStatuses),
  // why it was archived; null otherwise
  statusReason: v.nullable(v.string()),
  // the card made from it; null until filed, and once that card is deleted
  taskId: v.nullable(v.number()),
  // the project that card is on now; null with no card, or a card on no project
  taskProjectId: v.nullable(v.number()),
  version: v.number(),
  createdAt: v.string(),
  updatedAt: v.string(),
});

export type HubSuggestionView = v.InferOutput<typeof HubSuggestionViewSchema>;
