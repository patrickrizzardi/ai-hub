import type { ReactElement } from 'react';
import { useCallback, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';

import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { Icon } from '@/components/ui/Icon';
import { Spinner } from '@/components/ui/Spinner';
import { cx } from '@/lib/cx';
import { describeFailure } from '@/lib/failure';
import type { SortState } from '@/lib/sort';

import { useLibrarySocket } from '../library/api/useLibrarySocket';
import { useAgents, useProjects, useRoles } from '../library/api/queries';
import { useMoveNote, useNotes } from './api/queries';
import type { Note } from './api/types';
import { NotePanel } from './components/NotePanel';
import type { SavedNotice } from './components/NotePanel';
import { NotesFilters } from './components/NotesFilters';
import { NotesTable } from './components/NotesTable';
import { SectionPlaceholder } from './components/SectionPlaceholder';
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
 * note replaces the list.
 */

type Section = 'notes' | 'budget' | 'how';

const tabs: ReadonlyArray<{
  readonly section: Section;
  readonly label: string;
  readonly to: string;
}> = [
  { section: 'notes', label: 'Notes', to: '/notes' },
  { section: 'budget', label: 'Budget', to: '/notes/budget' },
  { section: 'how', label: 'How notes work', to: '/notes/how' },
];

const tabClass = (on: boolean): string =>
  cx(
    'inline-flex min-h-[26px] cursor-pointer items-center gap-1.5 rounded-chip border-0 px-[11px] py-1.5 text-label leading-none font-medium whitespace-nowrap max-[640px]:flex-1 max-[640px]:justify-center',
    on
      ? 'bg-hover text-fg shadow-[inset_0_0_0_1px_var(--color-line-strong)]'
      : 'bg-transparent text-dim hover:text-fg',
  );

const selectionOf = (word: string | null): 'new' | number | null => {
  if (word === 'new') {
    return 'new';
  }
  const id = Number(word);
  return word !== null && Number.isSafeInteger(id) && id > 0 ? id : null;
};

type Notice =
  | { readonly kind: 'archived'; readonly note: Note }
  | { readonly kind: 'failed'; readonly message: string };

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
    setParam({ note: id === null ? null : String(id) });
  };

  const goTo = (to: string): void => {
    navigate({
      pathname: to,
      search: params.get('note') === null ? '' : `?note=${params.get('note')}`,
    });
  };

  const header = (
    <div className="flex flex-none flex-wrap items-center gap-x-[18px] gap-y-2.5 border-b border-line bg-region px-[18px] py-2.5 max-[640px]:px-3.5">
      <h1 className="m-0 text-[16px] leading-[1.2] font-semibold text-fg">Notes</h1>
      <div
        role="tablist"
        aria-label="Notes sections"
        className="inline-flex gap-0.5 rounded-control bg-surface p-0.5 shadow-[inset_0_0_0_1px_var(--color-line)] max-[640px]:w-full"
      >
        {tabs.map((tab) => (
          <button
            key={tab.section}
            type="button"
            role="tab"
            aria-selected={section === tab.section}
            className={tabClass(section === tab.section)}
            onClick={() => goTo(tab.to)}
          >
            {tab.label}
            {tab.section === 'notes' && notes !== undefined ? (
              <em className="font-mono text-micro leading-none text-faint not-italic">
                {counts.active}
              </em>
            ) : null}
          </button>
        ))}
      </div>
      <span className="flex-1" />
      {section === 'notes' && notesQuery.isSuccess ? (
        <Button variant="primary" onClick={() => open('new')}>
          <Icon name="plus" size={14} />
          New note
        </Button>
      ) : null}
    </div>
  );

  if (section !== 'notes') {
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-bg">
        {header}
        <SectionPlaceholder title={section === 'budget' ? 'Budget' : 'How notes work'} />
      </div>
    );
  }

  const panelOpen = selection !== null && notesQuery.isSuccess;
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
    if (notesQuery.isError) {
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
            <div className="flex flex-wrap gap-x-3.5 gap-y-1 px-[18px] pb-2 text-ui text-dim @max-[900px]/list:px-3.5">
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
              restoringId={restore.isPending ? (restore.variables ?? null) : null}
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
            <div className="px-[18px] pt-2 pb-2 @max-[900px]/list:px-3.5">
              {notice.kind === 'archived' ? (
                <div className="flex items-start gap-2.5">
                  <div className="min-w-0 flex-1">
                    <Banner tone="ok">
                      <b>Archived “{notice.note.title}”.</b> It reaches no session now; Undo puts it
                      back as it was.
                    </Banner>
                  </div>
                  <Button
                    variant="ghost"
                    aria-disabled={restore.isPending}
                    onClick={() => move(notice.note, 'restore')}
                  >
                    <Icon name="restore" size={14} />
                    Undo
                  </Button>
                  <Button
                    variant="ghost"
                    iconOnly
                    aria-label="Dismiss"
                    onClick={() => setNotice(null)}
                  >
                    <Icon name="close" size={14} />
                  </Button>
                </div>
              ) : (
                <div className="flex items-start gap-2.5">
                  <div className="min-w-0 flex-1">
                    <Banner tone="crit" role="alert">
                      <b>Not done.</b> {notice.message}
                    </Banner>
                  </div>
                  <Button
                    variant="ghost"
                    iconOnly
                    aria-label="Dismiss"
                    onClick={() => setNotice(null)}
                  >
                    <Icon name="close" size={14} />
                  </Button>
                </div>
              )}
            </div>
          )}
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
