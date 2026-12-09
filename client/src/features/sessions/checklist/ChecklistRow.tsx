import type { ReactElement } from 'react';
import { Link } from 'react-router';

import type { ChecklistItem } from '@shared/validation/SessionChecklist';

import { Tooltip } from '@/components/ui/Tooltip';
import { cx } from '@/lib/cx';

import { StatusBox } from './StatusBox';
import {
  hoverText,
  lineHoverText,
  lineTextOf,
  lineViewOf,
  STATUS_WORD,
  waitsOnOwner,
} from './stand';

const titleTone: Record<ChecklistItem['status'], string> = {
  backlog: 'text-prose',
  queued: 'text-prose',
  needsReview: 'text-prose',
  inProgress: 'text-fg',
  inReview: 'text-fg',
  blocked: 'text-fg',
  done: 'text-dim line-through',
  parked: 'text-dim',
  cancelled: 'text-dim',
};

const RowTip = ({
  item,
  now,
}: {
  readonly item: ChecklistItem;
  readonly now: Date;
}): ReactElement => {
  const standing = lineHoverText(item, now);
  return (
    <>
      <span className="block">{hoverText(item, now)}</span>
      {standing === null ? null : (
        <span className="mt-1 block [overflow-wrap:anywhere] text-prose">{standing}</span>
      )}
    </>
  );
};

const ScreenReaderOnly = ({ children }: { readonly children: string }): ReactElement => (
  <span className="sr-only">{children}</span>
);

const StandingLine = ({
  item,
  now,
}: {
  readonly item: ChecklistItem;
  readonly now: Date;
}): ReactElement | null => {
  const view = item.line === null ? null : lineViewOf(item, item.line, now);
  const text = lineTextOf(item, view === null ? null : view.text);
  if (text === null) return null;
  const toOwner = waitsOnOwner(item);
  return (
    <span
      className={cx(
        'col-start-2 flex min-w-0 gap-x-1.5 text-label leading-[17px] whitespace-nowrap',
        toOwner ? 'text-warn' : 'text-dim',
      )}
    >
      <span className="min-w-0 truncate">{text}</span>
      {toOwner ? (
        <Link
          to="/inbox"
          className="flex-none text-acc underline decoration-acc-dash underline-offset-2"
        >
          Open in Inbox ›
        </Link>
      ) : null}
      {view === null ? null : (
        <>
          {view.progress === null ? null : (
            <span className="flex-none font-mono text-meta leading-[17px]">{view.progress}</span>
          )}
          <span className={cx('flex-none', view.stale && 'text-prose')}>{view.age}</span>
        </>
      )}
    </span>
  );
};

export const ChecklistRow = ({
  item,
  now,
}: {
  readonly item: ChecklistItem;
  readonly now: Date;
}): ReactElement => (
  <Tooltip content={<RowTip item={item} now={now} />} side="top" align="start">
    <li
      tabIndex={0}
      className="grid grid-cols-[15px_minmax(0,1fr)] gap-x-2.5 rounded-control px-1.5 py-1 hover:bg-hover focus-visible:-outline-offset-2"
    >
      <StatusBox status={item.status} />
      <span
        className={cx('text-row leading-[19px] [overflow-wrap:anywhere]', titleTone[item.status])}
      >
        <ScreenReaderOnly>
          {`${waitsOnOwner(item) ? 'Waits on you' : STATUS_WORD[item.status]}: `}
        </ScreenReaderOnly>
        {item.title}
      </span>
      <StandingLine item={item} now={now} />
    </li>
  </Tooltip>
);
