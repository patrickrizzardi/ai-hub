import * as v from 'valibot';
import { BoardPlanViewSchema, TaskViewSchema } from './Board';
import { LessonViewSchema } from './Lesson';

/*
 * The body of every error the API answers with: `error` is a message written to be shown, and
 * `issues` appears on a 400 for invalid input, one entry per failing field (`path` is the dotted
 * path into the submitted body, empty for the body as a whole), and `current` on a board 409 is the
 * fresh card, plan or lesson for the client to swap in (Board.ts, Lesson.ts). The server builds these and a client
 * can parse a failed response with the same schema to show each message under its field.
 */
export const ErrorResponseSchema = v.object({
  error: v.string(),
  current: v.optional(v.union([TaskViewSchema, BoardPlanViewSchema, LessonViewSchema])),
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
