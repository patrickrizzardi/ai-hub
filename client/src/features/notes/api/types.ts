import type {
  NoteBudgetOverviewRow,
  NoteInputSchema,
  NoteUpdateSchema,
  NoteView,
} from '@shared/validation/Note';
import type * as v from 'valibot';

import type { Wire } from '../../library/api/types';

/** A note as it arrives over HTTP or the socket: every date an ISO string. */
export type Note = Wire<NoteView>;

/** One agent's always-on use in one project, as GET /notes/budget/overview answers. */
export type BudgetRow = NoteBudgetOverviewRow;

/** The bodies of POST /notes and PUT /notes/:id as the client sends them (an expiry is an ISO string). */
export type NoteCreateBody = v.InferInput<typeof NoteInputSchema>;
export type NoteUpdateBody = v.InferInput<typeof NoteUpdateSchema>;
