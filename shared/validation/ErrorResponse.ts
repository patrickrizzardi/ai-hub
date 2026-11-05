import * as v from 'valibot';
import { BoardPlanViewSchema, TaskViewSchema } from './Board';
import { LessonViewSchema } from './Lesson';
import { servicesErrorCodes } from './ServiceAttachment';
import { serviceSettingsErrorCodes } from './Services';

/*
 * The body of every error the API answers with: `error` is a message written to be shown, and
 * `issues` appears on a 400 for invalid input, one entry per failing field (`path` is the dotted
 * path into the submitted body, empty for the body as a whole), and `current` on a board 409 is the
 * fresh card, plan or lesson for the client to swap in (Board.ts, Lesson.ts). A 409 from the
 * secrets store that refuses a delete carries `reasons`, each thing that stops it as a sentence. A
 * 409 from DELETE /api/v1/worktrees/:id for a worktree holding unsaved work carries `lossToken`, which
 * the removal must send back with acknowledgeLostWork (Worktree.ts). A 409 for a service start that
 * failed carries the container's last log lines as `reasons` (Services.ts). A refusal from the service
 * attachments carries `code`, one stable name per state the attach and edit dialogs show
 * (ServiceAttachment.ts ServicesErrorCode), `issues` naming the field a refused name is in, and,
 * when a database server refused a statement, `detail` with its own words, scrubbed of every
 * password, while `error` says the cause in plain words. The server builds these and a client can
 * parse a failed response with the same schema to show each message under its field.
 */
export const ErrorResponseSchema = v.object({
  error: v.string(),
  code: v.optional(v.picklist(servicesErrorCodes)),
  detail: v.optional(v.string()),
  current: v.optional(v.union([TaskViewSchema, BoardPlanViewSchema, LessonViewSchema])),
  reasons: v.optional(v.array(v.string())),
  lossToken: v.optional(v.string()),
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

/*
 * The error body of PATCH /api/v1/services/:service: the same, with `code` also one of the
 * settings' own refusals (Services.ts serviceSettingsErrorCodes, versionNotFound), which no
 * attachment route answers.
 */
export const ServiceSettingsErrorResponseSchema = v.object({
  ...ErrorResponseSchema.entries,
  code: v.optional(v.picklist([...servicesErrorCodes, ...serviceSettingsErrorCodes])),
});

export type ServiceSettingsErrorResponseBody = v.InferOutput<
  typeof ServiceSettingsErrorResponseSchema
>;
