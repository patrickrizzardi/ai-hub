import type { ReactElement } from 'react';

import { cx } from '@/lib/cx';

import { clockOf } from '../logic/reactions';
import type { ReactionNote } from '../logic/reactions';
import { useReactions } from './ReactionsContext';

export const ReactionBubble = ({
  note,
  sentAt,
  fill,
}: {
  readonly note: ReactionNote;
  readonly sentAt: number | undefined;
  readonly fill: boolean;
}): ReactElement => {
  const reactions = useReactions();
  const at = sentAt === undefined ? '' : clockOf(new Date(sentAt).toISOString());
  const label = note.removal ? 'You · removed a reaction' : 'You · reaction';
  return (
    <div
      className={cx(
        'grid justify-items-end gap-1 justify-self-end',
        fill ? 'w-full' : 'max-w-[min(560px,88%)]',
      )}
    >
      <span className="text-small leading-none font-medium text-dim">
        {at === '' ? label : `${label} · ${at}`}
      </span>
      <div className="flex min-w-0 flex-wrap items-center gap-2.5 rounded-control bg-acc-tint px-2.5 py-1.5 ring-1 ring-acc-hair ring-inset">
        {note.removal ? <span className="text-small text-dim">Removed</span> : null}
        <span className="text-emoji-pick">{note.emoji}</span>
        {reactions === null ? (
          <span className="text-ui text-dim">
            {note.removal ? 'from' : 'on'} “{note.label}”
          </span>
        ) : (
          <button
            type="button"
            onClick={() => reactions.jumpTo(note.targetKey)}
            className="min-w-0 cursor-pointer border-0 bg-transparent p-0 text-left text-ui [overflow-wrap:anywhere] text-dim underline decoration-acc-dash underline-offset-[3px] hover:text-fg"
          >
            {note.removal ? 'from' : 'on'} “{note.label}”
          </button>
        )}
      </div>
    </div>
  );
};
