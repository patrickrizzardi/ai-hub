import type { ReactElement } from 'react';
import { useEffect, useRef, useState } from 'react';

import type { DiffLayout } from '@/components/ui/DiffRows';
import { EmptyState } from '@/components/ui/EmptyState';
import { Panel, Regions } from '@/components/ui/Panel';
import { Spinner } from '@/components/ui/Spinner';
import { cx } from '@/lib/cx';

import { useChanges, useStaleIds } from './api/queries';
import { ChangeDetail } from './components/ChangeDetail';
import type { InboxFilter } from './components/ChangeList';
import { ChangeList } from './components/ChangeList';

const phoneQuery = '(max-width: 760px)';

const onPhone = (): boolean =>
  typeof globalThis.matchMedia === 'function' && globalThis.matchMedia(phoneQuery).matches;

/**
 * The Inbox: what agents ask the owner to decide. The list is on the left and the selected item
 * fills the rest; at phone width the list and the item take turns, with a back button and the
 * actions pinned to the bottom. Today every item is a library change request an agent proposed
 * with a write tool (approve applies it, reject sends the agent the owner's note).
 *
 * The first waiting item opens by itself (on a phone the list shows first), and what is open stays
 * open: a newer request arriving does not take the screen from the one being read, and a decided
 * one stays on screen with its confirmation.
 */
export const InboxPage = (): ReactElement => {
  const changes = useChanges();
  const entries = changes.data ?? [];
  const waiting = entries.filter((entry) => entry.status === 'pending');
  const staleIds = useStaleIds(waiting.map((entry) => entry.id));

  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [view, setView] = useState<'list' | 'detail'>('list');
  const [filter, setFilter] = useState<InboxFilter>('all');
  const [decidedOpen, setDecidedOpen] = useState(false);
  // the diff reads inline on a phone, side by side elsewhere, until the user chooses
  const [layout, setLayout] = useState<DiffLayout>(() => (onPhone() ? 'inline' : 'side'));
  const [focusTitle, setFocusTitle] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const cameBack = useRef(false);

  const firstWaiting = waiting[0]?.id ?? null;
  useEffect(() => {
    setSelectedId((held) => held ?? firstWaiting);
  }, [firstWaiting]);

  useEffect(() => {
    if (view === 'list' && cameBack.current) {
      cameBack.current = false;
      listRef.current?.querySelector<HTMLElement>('[role="listbox"]')?.focus();
    }
  }, [view]);

  const open = (id: number): void => {
    setSelectedId(id);
    setView('detail');
    setFocusTitle(onPhone());
  };

  return (
    <Regions columns="320px minmax(0,1fr)" className="max-[760px]:grid-cols-[minmax(0,1fr)]">
      <Panel
        tone="rail"
        aria-label="Inbox list"
        className={cx(view === 'detail' && 'max-[760px]:hidden')}
      >
        {changes.isPending ? <Spinner className="m-auto" label="Loading the inbox" /> : null}
        {changes.isError ? (
          <EmptyState title="The inbox did not load" description={changes.error.message} />
        ) : null}
        {changes.isSuccess ? (
          <ChangeList
            entries={entries}
            staleIds={staleIds}
            selectedId={selectedId}
            onSelect={open}
            filter={filter}
            onFilterChange={setFilter}
            decidedOpen={decidedOpen}
            onDecidedOpenChange={setDecidedOpen}
            scrollRef={listRef}
          />
        ) : null}
      </Panel>
      <Panel aria-label="Selected item" className={cx(view === 'list' && 'max-[760px]:hidden')}>
        {selectedId === null ? (
          <EmptyState
            className="m-auto"
            title="Nothing is waiting on you"
            description="A change an agent proposes to an agent, rule or runbook shows up here for your approval."
          />
        ) : (
          <ChangeDetail
            key={selectedId}
            id={selectedId}
            layout={layout}
            onLayoutChange={setLayout}
            focusTitle={focusTitle}
            onBack={() => {
              cameBack.current = true;
              setView('list');
            }}
            onOpen={open}
            onDecided={() => setDecidedOpen(true)}
          />
        )}
      </Panel>
    </Regions>
  );
};
