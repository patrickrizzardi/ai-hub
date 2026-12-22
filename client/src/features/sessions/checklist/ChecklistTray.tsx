import type { ReactElement } from 'react';
import { useMemo } from 'react';

import type { ChecklistItem } from '@shared/validation/SessionChecklist';

import { Spinner } from '@/components/ui/Spinner';
import { Tooltip } from '@/components/ui/Tooltip';
import { cx } from '@/lib/cx';

import { useChecklist } from './api';
import { ChecklistRow } from './ChecklistRow';
import { orderChecklist } from './order';
import { lineTextOf, waitsOnOwner } from './stand';
import { useMinuteClock } from './useMinuteClock';
import { usePersistedFlag } from './usePersistedFlag';
import { COLLAPSED_ROWS, windowOf } from './window';

const EXPANDED_MAX_HEIGHT = 'max-h-[320px]';

const TRAY_LOOK =
  'relative mx-auto flex min-h-0 w-full max-w-[760px] flex-col px-4 before:pointer-events-none before:absolute before:inset-x-0 before:-top-6 before:h-6 before:bg-gradient-to-b before:from-transparent before:to-region';

const EMPTY_EXPLANATION =
  'Nothing handed down yet. Cards this session files or leads show here as a checklist, ticked as they’re done, with the agent working each one. The board lists them all.';

const Chevron = ({ open }: { readonly open: boolean }): ReactElement => (
  <svg
    aria-hidden="true"
    viewBox="0 0 24 24"
    width={14}
    height={14}
    fill="none"
    stroke="currentColor"
    strokeWidth={2.2}
    strokeLinecap="round"
    strokeLinejoin="round"
    className={cx(!open && '-rotate-90')}
  >
    <path d="M6 9l6 6 6-6" />
  </svg>
);

const worked = (items: ReadonlyArray<ChecklistItem>): string | null => {
  const current = items.find((item) => item.status === 'inProgress');
  if (current === undefined) return null;
  return lineTextOf(current, current.line === null ? null : current.line.text) ?? current.title;
};

const HideDoneSwitch = ({
  hidden,
  onChange,
}: {
  readonly hidden: boolean;
  readonly onChange: (next: boolean) => void;
}): ReactElement => (
  <button
    type="button"
    role="switch"
    aria-checked={hidden}
    onClick={() => onChange(!hidden)}
    className="ml-auto inline-flex min-h-6 cursor-pointer items-center gap-[7px] border-0 bg-transparent px-0.5 text-label font-normal text-dim hover:text-fg"
  >
    <span
      aria-hidden="true"
      className={cx(
        'relative h-3.5 w-[26px] rounded-[7px]',
        hidden ? 'bg-acc' : 'ring-1 ring-control-edge ring-inset',
      )}
    >
      <span
        className={cx(
          'absolute top-[3px] size-2 rounded-round',
          hidden ? 'left-[15px] bg-on-acc' : 'left-[3px] bg-dim',
        )}
      />
    </span>
    Hide done
  </button>
);

const SkeletonRows = (): ReactElement => (
  <div aria-hidden="true" className="grid gap-2 py-1">
    {[0, 1, 2].map((index) => (
      <div key={index} className="grid grid-cols-[15px_1fr] items-center gap-x-2.5 px-1.5">
        <span className="size-[15px] rounded-box bg-surface-3" />
        <span className={cx('h-3 rounded-chip bg-surface-3', index === 1 ? 'w-2/5' : 'w-3/5')} />
      </div>
    ))}
  </div>
);

export const ChecklistTray = ({ sessionId }: { readonly sessionId: string }): ReactElement => {
  const checklist = useChecklist(sessionId);
  const now = useMinuteClock();
  const [open, setOpen] = usePersistedFlag('hub.sessions.checklist.open', true);
  const [expanded, setExpanded] = usePersistedFlag('hub.sessions.checklist.expanded', false);
  const [hideDone, setHideDone] = usePersistedFlag('hub.sessions.checklist.hideDone', false);
  const ordered = useMemo(
    () => orderChecklist(checklist.data === undefined ? [] : checklist.data.items),
    [checklist.data],
  );
  const view = windowOf(ordered, { hideDone, expanded });
  const needYou = ordered.filter(waitsOnOwner).length;
  const nowWorking = worked(ordered);
  let summary: string | null = null;
  if (checklist.data !== undefined) {
    summary = ordered.length === 0 ? 'nothing yet' : `${view.done} of ${view.counted}`;
  }

  let body: ReactElement | null = null;
  if (open) {
    if (checklist.isError) {
      body = (
        <div className="flex items-center gap-2.5 py-1.5 text-label text-warn" role="alert">
          <span aria-hidden="true">⚠</span>
          <span>
            Couldn’t read this session’s cards: {checklist.error.message}. The conversation and
            agents still update.
          </span>
          <button
            type="button"
            onClick={() => void checklist.refetch()}
            className="ml-auto cursor-pointer rounded-control bg-surface-2 px-2.5 py-1.5 text-label font-medium text-fg ring-1 ring-line ring-inset"
          >
            Try again
          </button>
        </div>
      );
    } else if (checklist.isPending) {
      body = <SkeletonRows />;
    } else {
      body = (
        <>
          <ul
            className={cx(
              'm-0 -mx-1.5 list-none overflow-hidden p-0',
              expanded ? 'min-h-20' : 'shrink-0',
              expanded &&
                `${EXPANDED_MAX_HEIGHT} [scrollbar-width:thin] [scrollbar-color:var(--color-surface-3)_transparent] overflow-y-auto overscroll-contain hover:[scrollbar-color:var(--color-faint)_transparent] [&::-webkit-scrollbar]:h-0 [&::-webkit-scrollbar]:w-2 [&::-webkit-scrollbar-thumb]:rounded-[4px] [&::-webkit-scrollbar-thumb]:bg-surface-3 hover:[&::-webkit-scrollbar-thumb]:bg-faint [&::-webkit-scrollbar-track]:bg-transparent`,
            )}
          >
            {view.rows.map((item) => (
              <ChecklistRow key={item.id} item={item} now={now} />
            ))}
          </ul>
          {view.listed > COLLAPSED_ROWS ? (
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
              className="mt-0.5 -ml-0.5 inline-flex min-h-6 flex-none cursor-pointer items-center gap-1 border-0 bg-transparent px-0.5 text-label font-normal text-dim underline decoration-line-strong underline-offset-[3px] hover:text-fg"
            >
              {expanded ? `Show ${COLLAPSED_ROWS} ▴` : `Show all ${view.listed} ▾`}
            </button>
          ) : null}
        </>
      );
    }
  }

  if (checklist.data !== undefined && ordered.length === 0) {
    return (
      <section aria-label="Checklist" className={TRAY_LOOK}>
        <Tooltip content={EMPTY_EXPLANATION} align="start">
          <div
            tabIndex={0}
            className="-mx-0.5 flex h-8 flex-none items-center gap-1.5 rounded-control px-0.5 text-label font-medium text-dim"
          >
            <Chevron open={false} />
            Checklist
            <span className="font-mono text-meta">nothing yet</span>
          </div>
        </Tooltip>
      </section>
    );
  }

  return (
    <section aria-label="Checklist" className={cx(TRAY_LOOK, 'pb-1')}>
      <div className="flex h-7 flex-none items-center gap-2 text-label font-medium text-dim">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="-ml-0.5 inline-flex min-h-6 cursor-pointer items-center gap-1.5 rounded-control border-0 bg-transparent py-1 pr-1.5 pl-0.5 font-[inherit] text-dim hover:bg-hover hover:text-fg"
        >
          <Chevron open={open} />
          Checklist
          {summary === null ? null : <span className="font-mono text-meta">{summary}</span>}
        </button>
        {checklist.isPending && open ? (
          <span className="inline-flex items-center gap-1.5 font-normal">
            <Spinner size={12} label="Reading the cards" />
            Reading the cards…
          </span>
        ) : null}
        {needYou > 0 ? <span className="text-warn">· {needYou} needs you</span> : null}
        {!open && nowWorking !== null ? (
          <span className="min-w-0 truncate font-normal text-dim">· {nowWorking}</span>
        ) : null}
        {open && ordered.length > 0 ? (
          <HideDoneSwitch hidden={hideDone} onChange={setHideDone} />
        ) : null}
      </div>
      {body}
    </section>
  );
};
