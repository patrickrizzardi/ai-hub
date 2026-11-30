import type { ReactElement } from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';

import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { Icon } from '@/components/ui/Icon';
import { Spinner } from '@/components/ui/Spinner';
import { inBackground } from '@/lib/background';
import { cx } from '@/lib/cx';
import { describeFailure } from '@/lib/failure';
import type { SortState } from '@/lib/sort';

import { useLibrarySocket } from '../library/api/useLibrarySocket';
import { useAgents, useProjects, useRoles } from '../library/api/queries';
import { useBudgetOverview, useMoveNote, useNotes } from './api/queries';
import type { Note } from './api/types';
import type { Section } from './components/NotesHeader';
import { NotesHeader } from './components/NotesHeader';
import { NotePanel } from './components/NotePanel';
import type { Notice } from './components/NoticeBar';
import { NoticeBar } from './components/NoticeBar';
import type { SavedNotice } from './components/NotePanel';
import { NotesFilters } from './components/NotesFilters';
import { NotesTable } from './components/NotesTable';
import { SectionBody } from './components/SectionBody';
import { OverBanner, OverBannerFailed } from './components/OverBanner';
import { makeNames } from './logic/names';
import type { NoteFilters } from './logic/notes';
import {
  defaultSort,
  filterNotes,
  filtersFromParams,
  paramsOfFilters,
  sortNotes,
  statusCounts,
} from './logic/notes';

/*
 * The Notes page (docs/mockups/notes.html): what every agent carries from one session to the next.
 * Its three tabs are addresses (/notes, /notes/budget, /notes/how); the list's filters and the open
 * note live in the query string (?agent=3&mode=receives&project=2&status=look, ?note=12 or
 * ?note=new), so a link from the Budget tab or a reload opens the same view. On a phone the open
 * note replaces the list. The list folds its table at a container width of 900 px or less; Tailwind's
 * `@max-[N]` means width < N, so the list's classes say 901 (with the panel open on a 1440 px
 * window the list is exactly 900 wide, and the mockup folds there).
 */

const selectionOf = (word: string | null): 'new' | number | null => {
  if (word === 'new') {
    return 'new';
  }
  const id = Number(word);
  return word !== null && Number.isSafeInteger(id) && id > 0 ? id : null;
};

const sortSummary: Record<string, string> = {
  confirmed: 'oldest confirmation first',
  tokens: 'tokens',
  expires: 'soonest expiry',
  title: 'title',
  owner: 'owner',
  scope: 'sharing',
  trigger: 'trigger',
};

export const NotesPage = (): ReactElement => {
  useLibrarySocket();
  const navigate = useNavigate();
  const { section: sectionWord } = useParams<'section'>();
  const section: Section =
    sectionWord === 'budget' || sectionWord === 'how' ? sectionWord : 'notes';
  const [params, setParams] = useSearchParams();
  const notesQuery = useNotes();
  const overview = useBudgetOverview();
  const agents = useAgents().data;
  const roles = useRoles().data;
  const projects = useProjects().data;
  const archive = useMoveNote('archive');
  const restore = useMoveNote('restore');

  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<SortState>(defaultSort);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [saved, setSaved] = useState<SavedNotice | null>(null);

  const filters: NoteFilters = { ...filtersFromParams(params), query };
  const selection = selectionOf(params.get('note'));
  const notes = notesQuery.data;
  const now = useMemo(() => new Date(), [notes]);
  const names = useMemo(() => makeNames(agents, projects, roles), [agents, projects, roles]);
  // a failed re-read keeps the notes already held (status 'error', data kept): the page keeps
  // showing them, and an open panel keeps its draft, rather than going to the error view
  const panelOpen = selection !== null && notes !== undefined;
  /** The row or button that opened the panel: closing it gives focus back there. */
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!panelOpen && opener.current?.isConnected === true) {
      opener.current.focus();
    }
    if (!panelOpen) {
      opener.current = null;
    }
  }, [panelOpen]);

  const setParam = useCallback(
    (changes: Record<string, string | null>): void => {
      setParams((current) => {
        const next = new URLSearchParams(current);
        for (const [key, value] of Object.entries(changes)) {
          if (value === null) {
            next.delete(key);
          } else {
            next.set(key, value);
          }
        }
        return next;
      });
    },
    [setParams],
  );

  const changeFilters = (next: NoteFilters): void => {
    setQuery(next.query);
    setParam(paramsOfFilters(next));
  };

  const shown = useMemo(
    () =>
      notes === undefined
        ? []
        : sortNotes(
            filterNotes(notes, filters, { agents: agents ?? [], ownerName: names.agent, now }),
            sort,
            names.agent,
            now,
          ),
    // `filters` is rebuilt every render from the address and the search box
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [notes, params, query, sort, agents, names, now],
  );
  const counts = useMemo(() => statusCounts(notes ?? [], now), [notes, now]);

  const move = (note: Note, to: 'archive' | 'restore'): void => {
    setNotice(null);
    (to === 'archive' ? archive : restore).mutate(note.id, {
      onSuccess: () => {
        setSaved(null);
        if (to === 'archive') {
          setNotice({ kind: 'archived', note });
        }
      },
      onError: (error) => setNotice({ kind: 'failed', message: describeFailure(error).message }),
    });
  };

  const open = (id: number | 'new' | null): void => {
    setSaved(null);
    // The latest opener wins: picking row B while the panel shows row A must send focus back to B.
    // Safari does not focus a button on click, so the body counts as no opener.
    if (id !== null) {
      const active = document.activeElement;
      if (active instanceof HTMLElement && active !== document.body) {
        opener.current = active;
      }
    }
    setParam({ note: id === null ? null : String(id) });
  };

  const goTo = (to: string): void => {
    const note = params.get('note');
    inBackground(
      Promise.resolve(navigate({ pathname: to, search: note === null ? '' : `?note=${note}` })),
    );
  };

  const header = (
    <NotesHeader
      section={section}
      noteCount={notes === undefined ? undefined : counts.active}
      budgetRows={overview.data}
      canCreate={section === 'notes' && notesQuery.isSuccess}
      onTab={goTo}
      onNew={() => open('new')}
    />
  );

  if (section !== 'notes') {
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-bg">
        {header}
        <SectionBody
          section={section}
          overview={overview}
          notes={notes}
          agents={agents ?? []}
          projects={projects ?? []}
          names={names}
        />
      </div>
    );
  }

  const everyNote = notes ?? [];
  const alwaysOn = shown.filter((note) => note.trigger === 'ALWAYS').length;

  const list = ((): ReactElement => {
    if (notesQuery.isPending) {
      return (
        <div
          role="status"
          className="grid flex-1 place-content-center justify-items-center gap-3 p-10 text-ui text-dim"
        >
          <Spinner label="Loading notes" />
          Loading notes…
        </div>
      );
    }
    if (notes === undefined) {
      return (
        <div className="px-[18px] py-3">
          <Banner tone="crit" role="alert">
            <b>Couldn’t load notes.</b> {describeFailure(notesQuery.error).message} Nothing was
            changed.{' '}
            <Button variant="ghost" size="sm" onClick={() => void notesQuery.refetch()}>
              Try again
            </Button>
          </Banner>
        </div>
      );
    }
    if (everyNote.length === 0) {
      return (
        <EmptyState
          className="flex-1"
          icon={<Icon name="notes" size={22} />}
          title="No notes yet"
          description="Agents write a note when they learn something a later session would need: a command that works, a fact about a project, a mistake to avoid. Notes reach later sessions on their own. You can also write one for an agent."
          action={
            <span className="flex flex-wrap justify-center gap-2">
              <Button variant="primary" onClick={() => open('new')}>
                <Icon name="plus" size={14} />
                New note
              </Button>
              <Button variant="ghost" onClick={() => goTo('/notes/how')}>
                How notes work
              </Button>
            </span>
          }
        />
      );
    }
    return (
      <>
        <NotesFilters
          filters={filters}
          onChange={changeFilters}
          agents={agents ?? []}
          projects={projects ?? []}
          counts={counts}
        />
        {shown.length === 0 ? (
          <EmptyState
            icon={<Icon name="search" size={22} />}
            title="No notes match"
            description="No note fits every filter you set. Clear them, or remove one at a time."
            action={
              <Button
                variant="ghost"
                onClick={() =>
                  changeFilters({ ...filtersFromParams(new URLSearchParams()), query: '' })
                }
              >
                Clear filters
              </Button>
            }
          />
        ) : (
          <>
            <div className="flex flex-wrap gap-x-3.5 gap-y-1 px-[18px] pb-2 text-ui text-dim @max-[901px]/list:px-3.5">
              <span>
                <b className="font-medium text-fg">{shown.length}</b>{' '}
                {shown.length === 1 ? 'note' : 'notes'}
              </span>
              <span>
                {alwaysOn} always-on · {shown.length - alwaysOn} relevance
              </span>
              <span>
                {filters.status === 'archived'
                  ? 'Archived notes reach no session. Restore puts one back as it was.'
                  : `Sorted by ${sortSummary[sort.key] ?? sort.key}`}
              </span>
            </div>
            <NotesTable
              notes={shown}
              selectedId={typeof selection === 'number' ? selection : null}
              sort={sort}
              onSortChange={setSort}
              onSelect={open}
              onRestore={(note) => move(note, 'restore')}
              restoringId={restore.isPending ? restore.variables : null}
              names={names}
              now={now}
            />
          </>
        )}
      </>
    );
  })();

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-bg">
      {header}
      {overview.isError ? (
        <OverBannerFailed error={overview.error} onRetry={() => void overview.refetch()} />
      ) : (
        <OverBanner rows={overview.data} names={names} onSeeBudget={() => goTo('/notes/budget')} />
      )}
      <div
        className={cx(
          'grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)]',
          panelOpen &&
            'grid-cols-[minmax(0,1fr)_540px] max-[1100px]:grid-cols-[minmax(0,1fr)_420px] max-[640px]:grid-cols-[minmax(0,1fr)]',
        )}
      >
        <div
          className={cx(
            '@container/list mt-1 flex min-h-0 min-w-0 flex-col overflow-y-auto',
            panelOpen && 'max-[640px]:hidden',
          )}
        >
          {notice === null ? null : (
            <NoticeBar
              notice={notice}
              undoing={restore.isPending}
              onUndo={(note) => move(note, 'restore')}
              onDismiss={() => setNotice(null)}
            />
          )}
          {notesQuery.isError && notes !== undefined ? (
            <div className="px-[18px] py-3">
              <Banner tone="crit" role="alert">
                <b>Couldn’t refresh notes.</b> {describeFailure(notesQuery.error).message} The list
                below is the last one the hub sent.{' '}
                <Button variant="ghost" size="sm" onClick={() => void notesQuery.refetch()}>
                  Try again
                </Button>
              </Banner>
            </div>
          ) : null}
          {list}
        </div>
        {panelOpen ? (
          <NotePanel
            key={selection}
            selection={selection}
            notes={notes ?? null}
            agents={agents ?? []}
            roles={roles ?? []}
            projects={projects ?? []}
            names={names}
            now={now}
            defaultAgentId={filters.agentId}
            saved={saved}
            moving={archive.isPending || restore.isPending}
            onSaved={(note, created) => {
              setSaved({ id: note.id, version: note.version, created });
              setParam({ note: String(note.id) });
            }}
            onArchive={(note) => move(note, 'archive')}
            onRestore={(note) => move(note, 'restore')}
            onClose={() => open(null)}
          />
        ) : null}
      </div>
    </div>
  );
};
