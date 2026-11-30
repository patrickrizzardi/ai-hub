import type {
  ScheduledJobUpdate,
  ScheduledJobView,
  ScheduleInput,
} from '@shared/validation/Scheduler';
import { useState } from 'react';

import { describeFailure } from '@/lib/failure';
import { ApiError } from '../../library/api/http';
import { useCreateJob, useUpdateJob } from '../api/queries';
import type { JobDraft, ScheduleProblem, JobField } from '../logic/draft';
import {
  changesOf,
  emptyJobDraft,
  jobDraftOf,
  missingOf,
  NO_PROJECT,
  scheduleOf,
} from '../logic/draft';

/** The words under "Not saved": the hub's message, and what it found wrong with each field. */
const refusalWords = (error: unknown): string => {
  const base = describeFailure(error).message;
  const issues =
    error instanceof ApiError ? [...new Set(error.issues.map((issue) => issue.message))] : [];
  return issues.length === 0 ? base : `${base} ${issues.join(' ')}`;
};

/** The fields a PATCH sends: only what changed, and the schedule always with the time zone. */
const updateFieldsOf = (
  draft: JobDraft,
  changes: ReadonlyArray<JobField>,
  schedule: ScheduleInput,
  timeZone: string,
): ScheduledJobUpdate => ({
  ...(changes.includes('name') ? { name: draft.name.trim() } : {}),
  ...(changes.includes('agentId') ? { agentId: Number(draft.agentId) } : {}),
  ...(changes.includes('projectId')
    ? { projectId: draft.projectId === NO_PROJECT ? null : Number(draft.projectId) }
    : {}),
  ...(changes.includes('brief') ? { brief: draft.brief.trim() } : {}),
  ...(changes.includes('schedule') ? { schedule, timeZone } : {}),
});

export interface JobForm {
  readonly draft: JobDraft;
  readonly changes: ReadonlyArray<JobField>;
  /** What a new job still needs, as short phrases. */
  readonly missing: ReadonlyArray<string>;
  /** The draft's schedule as the contract's, or null while it has a problem. */
  readonly schedule: ScheduleInput | null;
  readonly problem: ScheduleProblem | null;
  readonly saving: boolean;
  readonly canSave: boolean;
  /** Why the hub refused the last save; the fields are kept. */
  readonly refusal: string | null;
  readonly edit: (changed: Partial<JobDraft>) => void;
  readonly save: () => void;
  readonly discard: () => void;
}

/**
 * The job form's state: a draft copied from the saved job when the form opens, which only the
 * owner's typing changes. When the saved job moves (a save, a push) a draft with no edits follows
 * it and one with edits keeps them; a save's answer becomes the draft, so a trimmed name does not
 * read as a change. A new job (`job` null) is created by `save`.
 */
export const useJobForm = (
  job: ScheduledJobView | null,
  now: Date,
  timeZone: string,
  onCreated: (job: ScheduledJobView) => void,
): JobForm => {
  const create = useCreateJob();
  const update = useUpdateJob();
  const [saved, setSaved] = useState<JobDraft>(() =>
    job === null ? emptyJobDraft(now) : jobDraftOf(job, now),
  );
  const [draft, setDraft] = useState<JobDraft>(saved);
  const [seenVersion, setSeenVersion] = useState(job?.updatedAt ?? null);
  const [refusal, setRefusal] = useState<string | null>(null);

  if (job !== null && seenVersion !== job.updatedAt) {
    const next = jobDraftOf(job, now);
    setSeenVersion(job.updatedAt);
    setSaved(next);
    if (changesOf(saved, draft).length === 0) {
      setDraft(next);
    }
  }

  const changes = job === null ? [] : changesOf(saved, draft);
  const missing = missingOf(draft);
  const result = scheduleOf(draft.schedule, now);
  const saving = create.isPending || update.isPending;
  const canSave =
    !saving && missing.length === 0 && result.ok && (job === null || changes.length > 0);

  const save = (): void => {
    if (!result.ok || !canSave) {
      return;
    }
    setRefusal(null);
    if (job === null) {
      create.mutate(
        {
          name: draft.name.trim(),
          agentId: Number(draft.agentId),
          projectId: draft.projectId === NO_PROJECT ? null : Number(draft.projectId),
          brief: draft.brief.trim(),
          schedule: result.schedule,
          timeZone,
          enabled: true,
        },
        { onSuccess: onCreated, onError: (error) => setRefusal(refusalWords(error)) },
      );
      return;
    }
    update.mutate(
      { id: job.id, fields: updateFieldsOf(draft, changes, result.schedule, timeZone) },
      {
        onSuccess: (answered) => {
          const next = jobDraftOf(answered, now);
          setSeenVersion(answered.updatedAt);
          setSaved(next);
          setDraft(next);
        },
        onError: (error) => setRefusal(refusalWords(error)),
      },
    );
  };

  return {
    draft,
    changes,
    missing,
    schedule: result.ok ? result.schedule : null,
    problem: result.ok ? null : result.problem,
    saving,
    canSave,
    refusal,
    edit: (changed) => {
      setRefusal(null);
      setDraft((held) => ({ ...held, ...changed }));
    },
    save,
    discard: () => {
      setRefusal(null);
      setDraft(saved);
    },
  };
};
