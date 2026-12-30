import { capitalise } from '@/lib/words';
import type { ReactElement } from 'react';

import { Icon } from '@/components/ui/Icon';
import { cx } from '@/lib/cx';

import type { ArtifactMark } from '../api/types';
import { isGuest } from '../logic/marks';
import { clockTime, dayStamp } from '../share/logic/expiry';

const clockOf = (iso: string): string => clockTime(new Date(iso));

export const madeAt = (iso: string): string => {
  const at = new Date(iso);
  return `${dayStamp(at)} ${clockTime(at)}`;
};

const firstNameOf = (email: string): string => {
  const first = (email.split('@')[0] ?? '').split(/[._+-]+/u)[0] ?? '';
  return first === '' ? email : capitalise(first);
};

const GUEST_ACTOR = 'guest: ';

const changerOf = (by: string | null): string | null => {
  if (by === null || by === 'owner') return null;
  return by.startsWith(GUEST_ACTOR) ? `${by.slice(GUEST_ACTOR.length)} (guest)` : firstNameOf(by);
};

export const OutsideTag = (): ReactElement => (
  <span className="inline-flex items-center gap-1 rounded-chip px-[5px] py-[3px] text-meta text-mark-ext ring-1 ring-mark-ext-edge ring-inset">
    <Icon name="userPlus" size={12} />
    Outside
  </span>
);

export const VersionChip = ({
  version,
  earlier,
}: {
  readonly version: number;
  readonly earlier: boolean;
}): ReactElement => (
  <span
    title={earlier ? 'Made on an earlier version' : 'Made on this version'}
    className={cx(
      'rounded-chip px-[5px] py-[3px] font-mono text-meta ring-1 ring-inset',
      earlier ? 'text-warn ring-warn-hair' : 'text-prose ring-line-strong',
    )}
  >
    v{version}
  </span>
);

export const Status = ({ mark }: { readonly mark: ArtifactMark }): ReactElement => {
  if (mark.change === 'deleted' && mark.deletedAt !== null) {
    const by = changerOf(mark.deletedBy);
    return (
      <span className="inline-flex items-center gap-1 text-dim">
        <Icon name="trash" size={12} />
        Deleted{by === null ? '' : ` by ${by}`} {clockOf(mark.deletedAt)} · not sent
      </span>
    );
  }
  if (mark.change === 'changed') {
    const by =
      mark.source === 'external' && !mark.editedByOwner
        ? changerOf(isGuest(mark) ? `${GUEST_ACTOR}${mark.authorName}` : mark.authorEmail)
        : null;
    return (
      <span className="inline-flex items-center gap-1 text-mark">
        <Icon name="edit" size={12} />
        Changed{by === null ? '' : ` by ${by}`} · not sent
      </span>
    );
  }
  if (mark.sentAt === null) {
    return (
      <span className="inline-flex items-center gap-[5px] text-mark">
        <span className="size-[7px] rounded-round ring-[1.5px] ring-mark ring-inset" />
        Not sent
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-ok">
      <Icon name="check" size={12} />
      Sent {clockOf(mark.sentAt)}
    </span>
  );
};

export const EditedNote = ({ mark }: { readonly mark: ArtifactMark }): ReactElement | null => {
  if (mark.editedAt === null || mark.change === 'changed' || mark.change === 'deleted') {
    return null;
  }
  return (
    <span className="text-dim italic">
      Edited{mark.editedByOwner ? ' by Owner' : ''} {clockOf(mark.editedAt)}
    </span>
  );
};

export const SentBlock = ({ mark }: { readonly mark: ArtifactMark }): ReactElement | null => {
  if (mark.change !== 'changed' || mark.sent === null || mark.sentAt === null) {
    return null;
  }
  const commentKept = mark.sent.comment.trim() === mark.comment.trim();
  return (
    <div className="col-start-2 mt-1 grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 rounded-chip bg-crit-wash px-2 py-1.5 text-small text-prose ring-1 ring-crit-edge ring-inset">
      <span className="font-mono text-meta text-dim">sent {clockOf(mark.sentAt)}</span>
      <span className="break-words">
        {commentKept ? 'Same comment; the shape was redrawn since.' : mark.sent.comment}
      </span>
    </div>
  );
};
