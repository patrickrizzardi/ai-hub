import * as RadixDialog from '@radix-ui/react-dialog';
import type { ReactElement, ReactNode } from 'react';

import { cx } from '@/lib/cx';

import type { BarCounts } from '../logic/pauseView';
import type { Capacity } from '../logic/runningCopy';
import { sheetLines, totalCopyOf } from '../logic/runningCopy';

const Row = ({
  label,
  children,
}: {
  readonly label: ReactNode;
  readonly children: ReactNode;
}): ReactElement => (
  <div className="flex min-h-11 items-start gap-2.5 border-t border-line py-[9px] text-label leading-[1.45] text-prose">
    <span className="flex min-w-[84px] flex-none items-center gap-1.5 font-mono text-fg">
      {label}
    </span>
    <span>{children}</span>
  </div>
);

const Square = ({ tone }: { readonly tone: 'lead' | 'agent' }): ReactElement => (
  <i
    aria-hidden="true"
    className={cx('size-2 flex-none rounded-[1px]', tone === 'lead' ? 'bg-acc' : 'bg-acc-deep')}
  />
);

export const RunningSheet = ({
  open,
  onOpenChange,
  counts,
  capacity,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly counts: BarCounts;
  readonly capacity: Capacity;
}): ReactElement => {
  const { rest } = totalCopyOf(counts.running, capacity);
  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fixed inset-x-0 top-0 bottom-11 z-20 bg-scrim" />
        <RadixDialog.Content
          aria-describedby={undefined}
          className="fixed right-0 bottom-11 left-0 z-[21] max-h-[88dvh] overflow-auto rounded-t-sheet border-t border-line-strong bg-surface-2 px-3.5 pt-3 pb-1.5"
        >
          <RadixDialog.Title className="sr-only">Running now</RadixDialog.Title>
          <p className="m-0 mb-1 text-ui font-semibold">
            <span className="font-mono">
              {counts.running} of {capacity.limit}
            </span>{' '}
            running
            {capacity.state === 'over' ? (
              <>
                {' · '}
                <span className="text-warn">{capacity.over} over</span>
              </>
            ) : null}
          </p>
          <p className="m-0 min-h-11 py-[9px] text-label leading-[1.45] text-prose">{rest}</p>
          {capacity.state === 'nothing' ? null : (
            <>
              <Row
                label={
                  <>
                    <Square tone="lead" />
                    {counts.leads} {counts.leads === 1 ? 'lead' : 'leads'}
                  </>
                }
              >
                {sheetLines.leads}
              </Row>
              <Row
                label={
                  <>
                    <Square tone="agent" />
                    {counts.agents} {counts.agents === 1 ? 'agent' : 'agents'}
                  </>
                }
              >
                {sheetLines.agents}
              </Row>
            </>
          )}
          <Row label={`${counts.paused} paused`}>{sheetLines.paused}</Row>
          {counts.stopped === 0 ? null : (
            <Row label={`${counts.stopped} stopped`}>{sheetLines.stopped}</Row>
          )}
          <Row label={`${counts.waiting} waiting`}>
            {counts.waiting === 0 ? sheetLines.noWaiting : sheetLines.waiting}
          </Row>
          <div className="flex justify-end pt-1 pb-1.5">
            <RadixDialog.Close className="inline-flex h-11 items-center rounded-control border border-control-edge px-3.5 text-label text-fg hover:bg-hover">
              Close
            </RadixDialog.Close>
          </div>
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
};
