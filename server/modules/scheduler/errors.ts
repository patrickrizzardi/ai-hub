/*
 * A refusal in the scheduler module whose message is safe to show the owner. `kind` is what the
 * transport maps to a status (transport/errors.ts): 'notFound' (404) covers a job or run that does
 * not exist and one that belongs to someone else, 'invalid' (400) a body naming an agent or project
 * the owner does not have, or a schedule that has no next run, with `issues` naming the field, and
 * 'conflict' (409) an action the job's state cannot take (Run now while a run is going).
 */
export type SchedulerErrorKind = 'notFound' | 'invalid' | 'conflict';

export interface SchedulerIssue {
  path: string;
  message: string;
}

export class SchedulerError extends Error {
  readonly kind: SchedulerErrorKind;
  readonly issues: ReadonlyArray<SchedulerIssue>;

  constructor(
    message: string,
    kind: SchedulerErrorKind,
    issues: ReadonlyArray<SchedulerIssue> = [],
  ) {
    super(message);
    this.kind = kind;
    this.issues = issues;
  }
}

export const noSuchJob = (): SchedulerError =>
  new SchedulerError('No such scheduled job', 'notFound');

export const noSuchRun = (): SchedulerError =>
  new SchedulerError('No such scheduled run', 'notFound');

export const invalidField = (path: string, message: string): SchedulerError =>
  new SchedulerError('Invalid input', 'invalid', [{ path, message }]);
