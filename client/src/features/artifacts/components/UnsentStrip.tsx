import { plural } from '@/lib/words';
import type { ReactElement } from 'react';

import { Icon } from '@/components/ui/Icon';
import { Spinner } from '@/components/ui/Spinner';
import { cx } from '@/lib/cx';

import type { ArtifactMark } from '../api/types';
import type { ChangeCounts } from '../logic/marks';
import { changeCountsOf, changesLabelOf, isGuest, isOutside, sendLabelOf } from '../logic/marks';
import { MarkBadge } from './Atoms';

interface StripSend {
  readonly sending: boolean;
  readonly failure: string | null;
  readonly blockedReason: string | null;
  readonly agentName: string | null;
  readonly typing: boolean;
  readonly onSend: () => void;
}

interface StripProps {
  readonly marks: ReadonlyArray<ArtifactMark>;
  readonly send: StripSend;
  readonly onSelectMark: (frameId: string, markId: number) => void;
}

const KINDS = [
  { kind: 'new', word: 'new', icon: null },
  { kind: 'changed', word: 'changed', icon: 'edit' },
  { kind: 'deleted', word: 'deleted', icon: 'trash' },
] as const;

const headOf = (counts: ChangeCounts): string => {
  if (counts.changed === 0 && counts.deleted === 0) {
    return `${counts.new} new ${counts.new === 1 ? 'mark' : 'marks'}`;
  }
  return changesLabelOf(counts);
};

const buttonLabel = (counts: ChangeCounts, send: StripSend, retry: boolean): string => {
  if (send.sending) {
    const total = counts.new + counts.changed + counts.deleted;
    return `Sending ${plural(total, 'change')}…`;
  }
  const label = sendLabelOf(counts);
  if (!retry) return label;
  return `Try again: ${label.charAt(0).toLowerCase()}${label.slice(1)}`;
};

const Group = ({
  kind,
  marks,
  onSelectMark,
}: {
  readonly kind: (typeof KINDS)[number];
  readonly marks: ReadonlyArray<ArtifactMark>;
  readonly onSelectMark: StripProps['onSelectMark'];
}): ReactElement => (
  <span
    role="group"
    aria-label={`${kind.word} marks`}
    className="inline-flex max-w-full items-center gap-1 rounded-chip py-0.5 pr-1 pl-[7px] text-small text-fg ring-1 ring-mark-edge ring-inset"
  >
    <span className="mr-0.5 inline-flex items-center gap-1 text-meta text-prose">
      {kind.icon === null ? null : <Icon name={kind.icon} size={12} />}
      {kind.word}
    </span>
    {marks.map((mark) => (
      <button
        key={mark.id}
        type="button"
        aria-label={`Show mark ${mark.number}`}
        onClick={() => onSelectMark(mark.frameId, mark.id)}
        className="cursor-pointer rounded-[10px] border-0 bg-transparent p-0"
      >
        <MarkBadge number={mark.number} outside={isOutside(mark)} gone={kind.kind === 'deleted'} />
      </button>
    ))}
  </span>
);

const toLine = (send: StripSend): ReactElement => {
  if (send.blockedReason !== null) {
    return <span className="text-dim">{send.blockedReason}</span>;
  }
  return (
    <span className="text-dim">
      to {send.agentName ?? 'the agent'} ·{' '}
      {send.typing ? (
        <b className="font-medium text-prose">your message will take them too</b>
      ) : (
        'or write a message below and they go with it'
      )}
    </span>
  );
};

export const UnsentStrip = ({ marks, send, onSelectMark }: StripProps): ReactElement => {
  const counts = changeCountsOf(marks);
  const blocked = send.blockedReason !== null;
  const retry = send.failure !== null;
  const outsideInStrip = marks.filter(isOutside).length;
  const guestsInStrip = marks.filter(isGuest).length;
  return (
    <div
      role="status"
      className="mx-3 flex flex-wrap items-center gap-x-2 gap-y-1.5 rounded-control bg-mark-soft px-[9px] py-2 text-small text-prose ring-1 ring-mark-edge ring-inset"
    >
      <b className="font-semibold text-fg">{headOf(counts)}</b>
      <span>not sent yet</span>
      {KINDS.map((kind) => {
        const inKind = marks.filter((mark) => mark.change === kind.kind);
        return inKind.length === 0 ? null : (
          <Group key={kind.kind} kind={kind} marks={inKind} onSelectMark={onSelectMark} />
        );
      })}
      {outsideInStrip === 0 ? null : (
        <span className="inline-flex basis-full items-center gap-1.5 text-small text-dim">
          <Icon name="userPlus" size={12} className="text-mark-ext" />
          {outsideInStrip} outside{guestsInStrip === 0 ? '' : ` · ${guestsInStrip} guest`}
        </span>
      )}
      <span className="basis-full" />
      <button
        type="button"
        aria-disabled={blocked || send.sending}
        title={send.blockedReason ?? undefined}
        onClick={() => {
          if (!blocked && !send.sending) send.onSend();
        }}
        className={cx(
          'inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-control border-0 bg-surface-2 px-3.5 py-1.5 text-center text-label leading-tight font-medium text-fg ring-1 ring-mark ring-inset hover:bg-[#2a1a27] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acc max-sm:min-h-11 max-sm:w-full',
          blocked && 'cursor-not-allowed opacity-40 hover:bg-surface-2',
          send.sending && 'cursor-progress',
        )}
      >
        {send.sending ? (
          <Spinner size={12} label="Sending" />
        ) : (
          <Icon name="send" size={13} className="text-mark" />
        )}
        {buttonLabel(counts, send, retry)}
      </button>
      {toLine(send)}
      {send.failure === null ? null : (
        <span role="alert" className="flex basis-full items-start gap-1.5 text-crit">
          <Icon name="crossCircle" size={13} className="mt-px flex-none" />
          <span>Not sent: {send.failure}</span>
        </span>
      )}
    </div>
  );
};

export const SentLine = ({
  counts,
  agentName,
  at,
  queued,
}: {
  readonly counts: ChangeCounts;
  readonly agentName: string;
  readonly at: string;
  readonly queued: boolean;
}): ReactElement => {
  const parts = KINDS.filter((kind) => counts[kind.kind] > 0).map(
    (kind) => `${counts[kind.kind]} ${kind.word}`,
  );
  return queued ? (
    <div
      role="status"
      className="mx-3 flex items-start gap-2 rounded-control bg-surface px-2.5 py-2 text-label text-prose ring-1 ring-line-strong ring-inset"
    >
      <Icon name="clock" size={14} className="mt-px flex-none text-dim" />
      <span>
        <b className="font-semibold text-fg">{changesLabelOf(counts)} queued</b> · reach {agentName}{' '}
        after its current step
      </span>
    </div>
  ) : (
    <div
      role="status"
      className="mx-3 flex items-start gap-2 rounded-control bg-ok-soft px-2.5 py-2 text-label text-prose ring-1 ring-ok-edge ring-inset"
    >
      <Icon name="check" size={14} className="mt-px flex-none text-ok" />
      <span>
        <b className="font-semibold text-fg">Sent to {agentName}</b> · {at} · {parts.join(', ')}
      </span>
    </div>
  );
};
