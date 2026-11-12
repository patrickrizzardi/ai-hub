import type { NoteTrigger } from '@shared/validation/Note';
import type { ReactElement } from 'react';

import { Badge } from '@/components/ui/Badge';
import { Icon } from '@/components/ui/Icon';

import type { Note } from '../api/types';
import { daysSince, daysUntil, needsLook, tokenCost } from '../logic/notes';

/* The small pieces the list and the panel both draw: the trigger tag, the age, the expiry, the cost. */

const tagClass = 'px-1.5 py-1 text-small font-mono';

/** Always is the one cyan tag (as in the Library); Relevance is neutral, and amber means "needs a look". */
export const TriggerTag = ({ trigger }: { readonly trigger: NoteTrigger }): ReactElement =>
  trigger === 'ALWAYS' ? (
    <Badge
      tone="accent"
      className={tagClass}
      title="Its title and Read when line are in every session it reaches; the agent opens the body when the line matches"
    >
      Always
    </Badge>
  ) : (
    <Badge className={tagClass} title="Sent whole with a message a model judges it applies to">
      Relevance
    </Badge>
  );

export const ArchivedTag = (): ReactElement => (
  <Badge tone="outline" className={tagClass}>
    <Icon name="archive" size={12} />
    Archived
  </Badge>
);

export const ageText = (days: number): string => (days === 0 ? 'today' : `${days} d ago`);

/** The amber flag: an icon and words, never colour alone. */
export const UnconfirmedFlag = ({ days }: { readonly days: number }): ReactElement => (
  <span
    title={`No agent has read or updated this note in ${days} days`}
    className="inline-flex items-center gap-[5px] rounded-chip bg-warn-wash px-1.5 py-[3px] font-mono text-small leading-[1.2] whitespace-nowrap text-warn ring-1 ring-warn-hair ring-inset"
  >
    <Icon name="clock" size={11} />
    {days} d · unconfirmed
  </span>
);

/** The age of the last confirmation, or the flag once it reaches 90 days. */
export const ConfirmedText = ({
  note,
  now,
}: {
  readonly note: Note;
  readonly now: Date;
}): ReactElement => {
  const days = daysSince(note.lastConfirmedAt, now);
  return needsLook(note, now) ? (
    <UnconfirmedFlag days={days} />
  ) : (
    <span className="font-mono text-ui text-prose tabular-nums">{ageText(days)}</span>
  );
};

/** A day as "18 Nov", with the year once it is not this one. */
export const dayText = (iso: string, now: Date): string => {
  const date = new Date(iso);
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  }).format(date);
};

export const ExpiryText = ({
  note,
  now,
}: {
  readonly note: Note;
  readonly now: Date;
}): ReactElement =>
  note.expiresAt === null ? (
    <span aria-label="No expiry" className="font-mono text-ui text-prose">
      —
    </span>
  ) : (
    <span className="font-mono text-ui text-prose tabular-nums">
      {dayText(note.expiresAt, now)}
      <small className="block font-sans text-small text-dim">
        in {daysUntil(note.expiresAt, now)} d
      </small>
    </span>
  );

const costWhen = (note: Note, cost: number | null): string => {
  if (cost === null) {
    return 'not counted yet';
  }
  return note.trigger === 'ALWAYS' ? 'every session' : 'when picked';
};

/** What the note costs and when: the header for Always, the whole text for Relevance. */
export const TokenText = ({ note }: { readonly note: Note }): ReactElement => {
  const cost = tokenCost(note);
  return (
    <span className="font-mono text-ui text-prose tabular-nums">
      {cost ?? '—'}
      <small className="block font-sans text-small text-dim">{costWhen(note, cost)}</small>
    </span>
  );
};
