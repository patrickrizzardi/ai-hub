import * as v from 'valibot';
import { BoardPlanViewSchema, TaskViewSchema } from './Board';
import { HubSuggestionViewSchema } from './HubSuggestion';
import { LessonViewSchema } from './Lesson';
import { NoteViewSchema } from './Note';
import { NoteCleanupViewSchema } from './NoteCleanup';
import { reactionErrorCodes } from './Reaction';
import { walkthroughErrorCodes } from './Walkthrough';
import { ruleSyncErrorCodes } from './RuleSync';
import { servicesErrorCodes } from './ServiceAttachment';
import { serversErrorCodes } from './Server';
import { SessionQuestionViewSchema } from './SessionQuestion';
import { toolchainsErrorCodes } from './Toolchains';

/*
 * The body of every error the API answers with: `error` is a message written to be shown, and
 * `issues` appears on a 400 for invalid input, one entry per failing field (`path` is the dotted
 * path into the submitted body, empty for the body as a whole), and `current` on a board 409 is the
 * fresh card, plan, lesson or hub suggestion for the client to swap in (Board.ts, Lesson.ts, HubSuggestion.ts), and on a 409 to an
 * answer the question as it stands (SessionQuestion.ts), and on a note update made on an out-of-date version the note as it is now (Note.ts NoteView), and on a refused approval of a notes cleanup the cleanup as it is now (NoteCleanup.ts NoteCleanupView). A 409 from the
 * secrets store that refuses a delete carries `reasons`, each thing that stops it as a sentence. A
 * 409 from DELETE /api/v1/worktrees/:id for a worktree holding unsaved work carries `lossToken`, which
 * the removal must send back with acknowledgeLostWork (Worktree.ts), and `lost`, what it holds in
 * words ("2 uncommitted changes and 1 commit not pushed to GitHub"). A 409 for a service start that
 * failed (code `startFailed`) carries the container's last log lines as `reasons` (Services.ts) and
 * always `instanceKept`: true when the failed instance is still there, with its lines, in Settings ›
 * Services; false when a first attach removed the instance it had made, so nothing is there. A refusal from the services
 * routes carries `code`, one stable name per state the settings, attach and edit screens show
 * (ServiceAttachment.ts ServicesErrorCode), `issues` naming the field a refused name is in, and,
 * when a database server refused a statement, `detail` with its own words, scrubbed of every
 * password, while `error` says the cause in plain words. A refusal from the toolchains routes carries
 * `code` too (Toolchains.ts ToolchainsErrorCode); the services and toolchains lists share a few names (versionNotFound,
 * versionInUse, versionNotAllowed), each meaning the same refusal of its own feature. A refusal from the
 * rule-sync card routes carries `code` and, for a refused field, `issues` (RuleSync.ts RuleSyncErrorCode). A refusal from the
 * servers routes carries `code` as well (Server.ts ServersErrorCode), names of its own, and one from the reaction routes carries `code` sessionRetired or notReactable (Reaction.ts ReactionErrorCode). The server builds these and a client can
 * parse a failed response with the same schema to show each message under its field.
 */
export const ErrorResponseSchema = v.object({
  error: v.string(),
  code: v.optional(
    v.picklist([
      ...new Set([
        ...servicesErrorCodes,
        ...toolchainsErrorCodes,
        ...serversErrorCodes,
        ...ruleSyncErrorCodes,
        ...reactionErrorCodes,
        ...walkthroughErrorCodes,
      ]),
    ]),
  ),
  detail: v.optional(v.string()),
  current: v.optional(
    v.union([
      TaskViewSchema,
      BoardPlanViewSchema,
      LessonViewSchema,
      HubSuggestionViewSchema,
      SessionQuestionViewSchema,
      NoteViewSchema,
      NoteCleanupViewSchema,
    ]),
  ),
  reasons: v.optional(v.array(v.string())),
  lossToken: v.optional(v.string()),
  lost: v.optional(v.string()),
  instanceKept: v.optional(v.boolean()),
  issues: v.optional(
    v.array(
      v.object({
        path: v.string(),
        message: v.string(),
      }),
    ),
  ),
});

export type ErrorResponseBody = v.InferOutput<typeof ErrorResponseSchema>;
