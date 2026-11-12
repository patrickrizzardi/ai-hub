import type { ReactElement } from 'react';
import { useEffect, useRef, useState } from 'react';

import type { DiffLayout } from '@/components/ui/DiffRows';
import { EmptyState } from '@/components/ui/EmptyState';
import { Panel, Regions } from '@/components/ui/Panel';
import { Spinner } from '@/components/ui/Spinner';
import { cx } from '@/lib/cx';

import {
  useAnswered,
  useChanges,
  useDismissedLessons,
  useOpenLessons,
  useSeenLessons,
  useStaleIds,
  useWaiting,
} from './api/queries';
import { useCleanupLists } from '../notes/api/cleanups';
import { ApprovalDetail } from './components/ApprovalDetail';
import { ChangeDetail } from './components/ChangeDetail';
import { CleanupDetail } from './components/CleanupDetail';
import type { InboxFilter } from './components/ChangeList';
import { ChangeList } from './components/ChangeList';
import { LessonDetail } from './components/LessonDetail';
import type { Selected } from './logic/items';
import { findApproval, findCleanup, findLesson, mergeItems } from './logic/items';

const phoneQuery = '(max-width: 760px)';

const onPhone = (): boolean =>
  typeof globalThis.matchMedia === 'function' && globalThis.matchMedia(phoneQuery).matches;

/**
 * The Inbox: what agents ask the owner to decide. The list is on the left and the selected item
 * fills the rest; at phone width the list and the item take turns, with a back button and the
 * actions pinned to the bottom. An item is a library change request an agent proposed
 * with a write tool (approve applies it, reject sends the agent the owner's note), a card blocked on
 * the owner, an approved lesson (Dismiss archives it with the owner's reason), or a notes cleanup
 * proposal (approved or rejected whole; Reject opens the chat with the cleanup session).
 *
 * The first waiting item opens by itself (on a phone the list shows first), and what is open stays
 * open: a newer request arriving does not take the screen from the one being read, and a decided
 * one stays on screen with its confirmation.
 */
export const InboxPage = (): ReactElement => {
  const changes = useChanges();
  const cards = useWaiting();
  const answered = useAnswered();
  const lessons = useOpenLessons();
  const dismissed = useDismissedLessons();
  const seenLessons = useSeenLessons();
  const cleanups = useCleanupLists();
  const entries = changes.data ?? [];
  const waitingCards = cards.data ?? [];
  const openLessons = lessons.data ?? [];
  const dismissedLessons = dismissed.data ?? [];
  const items = mergeItems(entries, waitingCards, answered, {
    lessons: { open: openLessons, dismissed: dismissedLessons },
    cleanups: { open: cleanups.open, decided: cleanups.decided },
  });
  const staleIds = useStaleIds(
    entries.filter((entry) => entry.status === 'pending').map((entry) => entry.id),
  );

  const problems = [
    cards.isError ? 'The cards waiting on you did not load.' : null,
    lessons.isError || dismissed.isError ? 'The lessons waiting on you did not load.' : null,
    cleanups.failed ? 'The notes cleanups waiting on you did not load.' : null,
  ].filter((problem) => problem !== null);
  const listProblem = problems.length === 0 ? null : problems.join(' ');

  const [selected, setSelected] = useState<Selected | null>(null);
  const [view, setView] = useState<'list' | 'detail'>('list');
  const [filter, setFilter] = useState<InboxFilter>('all');
  const [decidedOpen, setDecidedOpen] = useState(false);
  // the diff reads inline on a phone, side by side elsewhere, until the user chooses
  const [layout, setLayout] = useState<DiffLayout>(() => (onPhone() ? 'inline' : 'side'));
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

  const open = (next: Selected): void => {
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
  const lesson = findLesson([...openLessons, ...dismissedLessons], seenLessons, selected);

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
    if (selected.kind === 'lesson') {
      return lesson === undefined ? (
        <EmptyState
          className="m-auto"
          title="This lesson is not waiting on you"
          description="It was dismissed or applied elsewhere, or it is not in the Inbox any more."
        />
      ) : (
        <LessonDetail
          key={`lesson-${selected.id}`}
          lesson={lesson}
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
    return (
      <ApprovalDetail
        key={`approval-${selected.id}`}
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
            openLessons={openLessons}
            dismissedLessons={dismissedLessons}
            openCleanups={cleanups.open}
            decidedCleanups={cleanups.decided}
            cardsProblem={listProblem}
            staleIds={staleIds}
            selected={selected}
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
        {renderDetail()}
      </Panel>
    </Regions>
  );
};
