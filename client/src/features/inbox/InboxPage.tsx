import type { ReactElement } from 'react';
import { useEffect, useRef, useState } from 'react';

import type { DiffLayout } from '@/components/ui/DiffRows';
import { EmptyState } from '@/components/ui/EmptyState';
import { Panel, Regions } from '@/components/ui/Panel';
import { Spinner } from '@/components/ui/Spinner';
import { cx } from '@/lib/cx';
import { usePersistedChoice } from '@/lib/usePersistedChoice';

import { useAnswered, useChanges, useMarkOpened, useStaleIds, useWaiting } from './api/queries';
import { useRuleCards } from './api/ruleCards';
import { useRuleConflicts } from './api/ruleConflicts';
import { useCleanupLists } from '../notes/api/cleanups';
import { useScheduledLists } from '../scheduler/api/queries';
import { ScheduledDetail } from '../scheduler/components/InboxItem';
import { CardDetail } from './components/CardDetail';
import { ChangeDetail } from './components/ChangeDetail';
import { CleanupDetail } from './components/CleanupDetail';
import type { InboxFilter } from './components/ChangeList';
import { ChangeList } from './components/ChangeList';
import type { Selected } from './logic/items';
import { findApproval, findCleanup, findScheduled, mergeItems } from './logic/items';
import { canBeRefused } from './logic/present';
import { conflictOfCard, isConflictTitled } from './logic/ruleConflict';

const diffLayoutStorageKey = 'hub.inbox.diffLayout';
const diffLayouts: ReadonlyArray<DiffLayout> = ['side', 'inline'];

const phoneQuery = '(max-width: 760px)';

const onPhone = (): boolean =>
  typeof globalThis.matchMedia === 'function' && globalThis.matchMedia(phoneQuery).matches;

/**
 * The Inbox: what agents ask the owner to decide. The list is on the left and the selected item
 * fills the rest; at phone width the list and the item take turns, with a back button and the
 * actions pinned to the bottom. An item is a library change request an agent proposed
 * with a write tool (approve applies it, reject sends the agent the owner's note), a card blocked on
 * the owner, a notes cleanup
 * proposal (approved or rejected whole; Reject opens the chat with the cleanup session), or a scheduled
 * job's report (Done moves it to Read).
 *
 * The first waiting item opens by itself (on a phone the list shows first), and what is open stays
 * open: a newer request arriving does not take the screen from the one being read, and a decided
 * one stays on screen with its confirmation.
 */
export const InboxPage = (): ReactElement => {
  const changes = useChanges();
  const cards = useWaiting();
  const answered = useAnswered();
  const cleanups = useCleanupLists();
  const scheduledRuns = useScheduledLists();
  const entries = changes.data ?? [];
  const waitingCards = cards.data ?? [];
  const items = mergeItems(entries, waitingCards, answered, {
    cleanups: { open: cleanups.open, decided: cleanups.decided },
    scheduled: { open: scheduledRuns.open, read: scheduledRuns.read },
  });
  // which of the waiting cards are unimportable-rule cards, which open their own view
  const ruleCards = useRuleCards(waitingCards.map((waiting) => waiting.id));
  // the diff of a rule-sync conflict card's two versions; asked only while a conflict-titled card waits
  const conflicts = useRuleConflicts(
    waitingCards.filter(isConflictTitled).map((waiting) => waiting.id),
  );
  const staleIds = useStaleIds(
    entries
      .filter((entry) => entry.status === 'pending' && canBeRefused(entry))
      .map((entry) => entry.id),
  );

  const problems = [
    cards.isError ? 'The cards waiting on you did not load.' : null,
    cleanups.failed ? 'The notes cleanups waiting on you did not load.' : null,
    scheduledRuns.failed ? 'The scheduled jobs’ reports did not load.' : null,
  ].filter((problem) => problem !== null);
  const listProblem = problems.length === 0 ? null : problems.join(' ');

  const [selected, setSelected] = useState<Selected | null>(null);
  const [view, setView] = useState<'list' | 'detail'>('list');
  const [filter, setFilter] = useState<InboxFilter>('all');
  // held here, not in the list, so it survives the list and the item taking turns on a phone
  const [query, setQuery] = useState('');
  const [decidedOpen, setDecidedOpen] = useState(false);
  // the diff reads inline on a phone, side by side elsewhere, until the user chooses
  const [layout, setLayout] = usePersistedChoice<DiffLayout>(
    diffLayoutStorageKey,
    diffLayouts,
    () => (onPhone() ? 'inline' : 'side'),
  );
  const [focusTitle, setFocusTitle] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const cameBack = useRef(false);

  const [first] = items.open;
  const firstKind = first?.kind ?? null;
  const firstId = first?.id ?? null;
  useEffect(() => {
    setSelected(
      (held) =>
        held ?? (firstKind === null || firstId === null ? null : { kind: firstKind, id: firstId }),
    );
  }, [firstKind, firstId]);

  useEffect(() => {
    if (view === 'list' && cameBack.current) {
      cameBack.current = false;
      listRef.current?.querySelector<HTMLElement>('[role="listbox"]')?.focus();
    }
  }, [view]);

  const markOpened = useMarkOpened();
  const open = (next: Selected): void => {
    if (next.kind === 'change' && entries.some((entry) => entry.id === next.id && entry.updated)) {
      markOpened.mutate(next.id);
    }
    setSelected(next);
    setView('detail');
    setFocusTitle(onPhone());
  };

  const goBack = (): void => {
    cameBack.current = true;
    setView('list');
  };
  const card = findApproval([...items.open, ...items.decided], selected);
  const cleanup = findCleanup([...cleanups.open, ...cleanups.decided], selected);
  const scheduled = findScheduled([...scheduledRuns.open, ...scheduledRuns.read], selected);

  const renderDetail = (): ReactElement => {
    if (selected === null) {
      return (
        <EmptyState
          className="m-auto"
          title="Nothing is waiting on you"
          description="A change an agent proposes to an agent, rule or runbook, or a card waiting on your answer, shows up here."
        />
      );
    }
    if (selected.kind === 'change') {
      return (
        <ChangeDetail
          key={`change-${selected.id}`}
          id={selected.id}
          layout={layout}
          onLayoutChange={setLayout}
          focusTitle={focusTitle}
          onBack={goBack}
          onOpen={(id) => open({ kind: 'change', id })}
          onDecided={() => setDecidedOpen(true)}
        />
      );
    }
    if (selected.kind === 'scheduled') {
      return scheduled === undefined ? (
        <EmptyState
          className="m-auto"
          title="This report is not in the Inbox"
          description="It was marked done long ago, or it is not in the Inbox any more."
        />
      ) : (
        <ScheduledDetail
          key={`scheduled-${selected.id}`}
          run={scheduled}
          focusTitle={focusTitle}
          onBack={goBack}
          onDone={() => setDecidedOpen(true)}
        />
      );
    }
    if (selected.kind === 'cleanup') {
      return cleanup === undefined ? (
        <EmptyState
          className="m-auto"
          title="This cleanup is not in the Inbox"
          description="It was decided, or it is not in the Inbox any more."
        />
      ) : (
        <CleanupDetail
          key={`cleanup-${selected.id}`}
          cleanup={cleanup}
          focusTitle={focusTitle}
          onBack={goBack}
          onDecided={() => setDecidedOpen(true)}
        />
      );
    }
    if (card === undefined) {
      return (
        <EmptyState
          className="m-auto"
          title="This card is not waiting on you"
          description="It was answered, or it is not in the Inbox any more."
        />
      );
    }
    const stillWaiting = card.answered === null;
    const ruleCard = ruleCards.data?.cards.find((one) => one.taskId === card.asked.id);
    // a waiting card is not opened as a generic approval until the hub has said whether it is a rule card
    if (card.answered === null && ruleCards.isLoading) {
      return <Spinner className="m-auto" label="Opening the card" />;
    }
    return (
      <CardDetail
        key={`approval-${selected.id}`}
        ruleCard={ruleCard}
        conflictDiff={{
          // the conflicts list is held across changes of the waiting cards, so a decided card's
          // conflict can still be in it: only a card still waiting on the owner shows its diff
          conflict: stillWaiting
            ? conflictOfCard(conflicts.data?.conflicts ?? [], card.asked.id)
            : undefined,
          // a held list (placeholder data) is not this card's answer: until the read for the changed
          // set of waiting cards lands, the card is still loading its diff
          loading: stillWaiting && (conflicts.isLoading || conflicts.isPlaceholderData),
          error: stillWaiting ? conflicts.error : null,
          layout,
          onLayoutChange: setLayout,
        }}
        task={card.asked}
        answered={card.answered}
        focusTitle={focusTitle}
        onBack={goBack}
        onDecided={() => setDecidedOpen(true)}
      />
    );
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
            cards={waitingCards}
            answered={answered}
            openCleanups={cleanups.open}
            decidedCleanups={cleanups.decided}
            openScheduled={scheduledRuns.open}
            readScheduled={scheduledRuns.read}
            cardsProblem={listProblem}
            staleIds={staleIds}
            selected={selected}
            onSelect={open}
            filter={filter}
            onFilterChange={setFilter}
            query={query}
            onQueryChange={setQuery}
            decidedOpen={decidedOpen}
            onDecidedOpenChange={setDecidedOpen}
            scrollRef={listRef}
          />
        ) : null}
      </Panel>
      <Panel aria-label="Selected item" className={cx(view === 'list' && 'max-[760px]:hidden')}>
        {renderDetail()}
      </Panel>
    </Regions>
  );
};
