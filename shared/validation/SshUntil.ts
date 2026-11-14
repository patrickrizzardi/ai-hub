import * as v from 'valibot';
import { objectMessage } from './Secret';

/*
 * How long an SSH grant or a request for one lasts (SshAccess.ts describes the grants, HostCommand.ts
 * the command log that records it). Its own file because both of those carry it, and HostCommand.ts
 * is imported by SshAccess.ts.
 */

export const SSH_ACCESS_MIN_HOURS = 1;
export const SSH_ACCESS_MAX_HOURS = 720;

// 1 to 720 whole hours; `notANumber` is what a value that is not a number is told
export const hoursSchema = (notANumber: string): v.GenericSchema<number, number> =>
  v.pipe(
    v.number(notANumber),
    v.integer('Must be a whole number of hours'),
    v.minValue(
      SSH_ACCESS_MIN_HOURS,
      `Must be from ${SSH_ACCESS_MIN_HOURS} to ${SSH_ACCESS_MAX_HOURS}`,
    ),
    v.maxValue(
      SSH_ACCESS_MAX_HOURS,
      `Must be from ${SSH_ACCESS_MIN_HOURS} to ${SSH_ACCESS_MAX_HOURS}`,
    ),
  );

const BoardIdSchema = v.pipe(
  v.number('Must be a card or plan number'),
  v.integer('Must be a card or plan number'),
  v.minValue(1, 'Must be a card or plan number'),
);

export const sshAccessUntilKinds = ['hours', 'none', 'task', 'plan'] as const;
export type SshAccessUntilKind = (typeof sshAccessUntilKinds)[number];

// How long a grant or a request lasts: N hours, no limit, until one board card
// is done or cancelled, or until one board plan is.
export const SshUntilSchema = v.variant(
  'kind',
  [
    v.strictObject(
      { kind: v.literal('hours'), hours: hoursSchema('Must be a number of hours') },
      objectMessage,
    ),
    v.strictObject({ kind: v.literal('none') }, objectMessage),
    v.strictObject({ kind: v.literal('task'), taskId: BoardIdSchema }, objectMessage),
    v.strictObject({ kind: v.literal('plan'), planId: BoardIdSchema }, objectMessage),
  ],
  'Must be hours, none, task or plan',
);
export type SshUntil = v.InferOutput<typeof SshUntilSchema>;

// The older way to say it, taken where a caller has not moved to `until`: hours 1 to 720, or null
// for no limit.
export const untilOfHours = (hours: number | null): SshUntil =>
  hours === null ? { kind: 'none' } : { kind: 'hours', hours };

// The hours of an `until` that is a number of hours; null for every other kind.
export const hoursOfUntil = (until: SshUntil): number | null =>
  until.kind === 'hours' ? until.hours : null;
