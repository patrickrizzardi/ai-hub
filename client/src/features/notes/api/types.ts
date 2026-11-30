import type { NoteCleanupView } from '@shared/validation/NoteCleanup';
import type {
  NoteBudgetOverviewRow,
  ProjectNoteBudget,
  NoteInputSchema,
  NoteUpdateSchema,
  NoteView,
} from '@shared/validation/Note';
import type * as v from 'valibot';

import type { Wire } from '../../library/api/types';

/** A note as it arrives over HTTP or the socket: every date an ISO string. */
export type Note = Wire<NoteView>;

/** One page of GET /notes: newest first, `nextBefore` the id to ask for the next page, null on the last. */
export interface NotePage {
  readonly notes: Array<Note>;
  readonly nextBefore: number | null;
}

/** One agent's always-on use in one project, as GET /notes/budget/overview answers. */
export type BudgetRow = NoteBudgetOverviewRow;

/** A project's own budget, as PUT /notes/budget/projects/:projectId answers. */
export type ProjectBudget = ProjectNoteBudget;

/** The bodies of POST /notes and PUT /notes/:id as the client sends them (an expiry is an ISO string). */
export type NoteCreateBody = v.InferInput<typeof NoteInputSchema>;
export type NoteUpdateBody = v.InferInput<typeof NoteUpdateSchema>;

/** A notes cleanup as it arrives over HTTP or the socket: every date an ISO string. */
export type NoteCleanup = Wire<NoteCleanupView>;
export type NoteCleanupChange = NoteCleanup['changes'][number];
/** A touched note as the cleanup lists it, as it is now. */
export type NoteCleanupNote = NoteCleanup['notes'][number];
