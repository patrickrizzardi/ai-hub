import type { ReactElement, ReactNode } from 'react';

import { Banner } from '@/components/ui/Banner';
import { Icon } from '@/components/ui/Icon';
import { useNow } from '@/lib/clock';

import type { Agent } from '../../library/api/types';
import { useNotes } from '../../notes/api/queries';
import type { NoteCleanup, NoteCleanupChange, NoteCleanupNote } from '../../notes/api/types';
import { UnconfirmedFlag } from '../../notes/components/Atoms';
import type { Names } from '../../notes/logic/names';
import { daysSince, needsLook } from '../../notes/logic/notes';
import {
  noteCount,
  notesNamed,
  otherAgentsReached,
  tokensSaved,
  touchedIds,
} from '../logic/cleanup';

const tag = 'flex-none rounded-chip bg-surface-2 px-2 py-1 font-mono text-small text-prose';

const verbs: Record<NoteCleanupChange['kind'], string> = {
  archive: 'Archive',
  merge: 'Merge',
  narrow: 'Narrow',
};

const triggerWord = (trigger: NoteCleanupNote['trigger']): string =>
  trigger === 'ALWAYS' ? 'Always' : 'Relevance';

const tokens = (count: number | null): string =>
  count === null ? 'not measured' : `${count} tokens`;

/** The words for the agents a shared note also reaches: "A and B", "A, B and C". */
const listOf = (words: ReadonlyArray<string>): string =>
  words.length <= 1
    ? words.join('')
    : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;

const Del = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <del className="rounded-chip bg-crit-wash px-1 text-crit">{children}</del>
);
const Ins = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <ins className="rounded-chip bg-ok-wash px-1 text-ok no-underline">{children}</ins>
);

/** A narrowing as the fields it changes: before struck out, after on green; the rest "(unchanged)". */
const Narrowing = ({
  change,
  note,
  names,
}: {
  readonly change: Extract<NoteCleanupChange, { kind: 'narrow' }>;
  readonly note: NoteCleanupNote | undefined;
  readonly names: Names;
}): ReactElement => {
  const nowShare = note === undefined ? 'Private' : names.sharing(note);
  const afterShare =
    change.share === undefined
      ? null
      : names.sharing({ share: change.share, roleIds: change.roleIds ?? [] });
  return (
    <dl className="m-0 grid grid-cols-[130px_minmax(0,1fr)] gap-x-3 gap-y-2.5 py-1 text-ui max-[760px]:grid-cols-1 max-[760px]:gap-y-1">
      <dt className="text-dim">Trigger</dt>
      <dd className="m-0">
        {change.trigger === undefined ? (
          `${triggerWord(note?.trigger ?? 'ALWAYS')} (unchanged)`
        ) : (
          <>
            <Del>{triggerWord(note?.trigger ?? 'ALWAYS')}</Del> → <Ins>Relevance</Ins>
          </>
        )}
      </dd>
      <dt className="text-dim">Shared with</dt>
      <dd className="m-0">
        {afterShare === null ? (
          `${nowShare} (unchanged)`
        ) : (
          <>
            <Del>{nowShare}</Del> → <Ins>{afterShare}</Ins>
          </>
        )}
      </dd>
      <dt className="text-dim">Project</dt>
      <dd className="m-0">
        {change.projectId === undefined ? (
          `${names.where(note?.projectIds ?? [])} (unchanged)`
        ) : (
          <>
            <Del>{names.where(note?.projectIds ?? [])}</Del> →{' '}
            <Ins>{names.where([change.projectId])}</Ins>
          </>
        )}
      </dd>
    </dl>
  );
};

/**
 * The note an archive removes: where it is shared, its project, its tokens, and the amber
 * "unconfirmed" flag once no agent has confirmed it for 90 days. The cleanup view carries no
 * confirmation date, so the flag comes from the notes list, once it has loaded.
 */
const ArchiveFacts = ({
  note,
  names,
}: {
  readonly note: NoteCleanupNote | undefined;
  readonly names: Names;
}): ReactElement => {
  const notes = useNotes().data;
  const now = new Date(useNow());
  const listed = notes?.find((one) => one.id === note?.id);
  return (
    <div className="flex flex-wrap items-center gap-2">
      {note?.exists === true ? (
        <>
          <span className={tag}>{names.sharing(note)}</span>
          <span className={tag}>{names.where(note.projectIds)}</span>
          {listed !== undefined && needsLook(listed, now) ? (
            <UnconfirmedFlag days={daysSince(listed.lastConfirmedAt, now)} />
          ) : null}
          <span className="font-mono text-small text-dim">{tokens(note.headerTokens)}</span>
        </>
      ) : null}
    </div>
  );
};

/** What a change does, by its kind: the notes it archives, the one it writes, or the fields it moves. */
const ChangeBody = ({
  change,
  cleanup,
  names,
}: {
  readonly change: NoteCleanupChange;
  readonly cleanup: NoteCleanup;
  readonly names: Names;
}): ReactElement => {
  const noteById = (id: number): NoteCleanupNote | undefined =>
    cleanup.notes.find((note) => note.id === id);
  if (change.kind === 'narrow') {
    return <Narrowing change={change} note={noteById(change.noteId)} names={names} />;
  }
  if (change.kind === 'archive') {
    return <ArchiveFacts note={noteById(change.noteId)} names={names} />;
  }
  return (
    <div className="grid gap-2.5">
      <ul className="m-0 grid list-none gap-1.5 p-0">
        {change.noteIds.map((id) => {
          const note = noteById(id);
          return (
            <li key={id} className="flex flex-wrap items-center gap-2 text-ui">
              {note?.exists === true ? <span className={tag}>{names.sharing(note)}</span> : null}
              <span>{notesNamed(cleanup, [id])[0]?.title}</span>
              <span className="font-mono text-small text-dim">{note?.headerTokens ?? ''}</span>
            </li>
          );
        })}
      </ul>
      <span className="text-label text-dim">
        becomes one note, and the {noteCount(change.noteIds.length)} above are archived
      </span>
      <div className="grid gap-0.5 border-l-2 border-ok py-1 pl-3">
        <b className="text-body font-semibold">{change.title}</b>
        <small className="text-label text-dim">
          Read when {change.readWhen} · {names.sharing(change)} ·{' '}
          {names.where(change.projectId === null ? [] : [change.projectId])} ·{' '}
          {triggerWord(change.trigger)} ·{' '}
          <span className="font-mono">{tokens(change.headerTokens)}</span>
        </small>
      </div>
    </div>
  );
};

/** The title a change carries in the list: the note it touches, or how many notes a merge joins. */
const titleOf = (change: NoteCleanupChange, cleanup: NoteCleanup): string =>
  change.kind === 'merge'
    ? `${change.noteIds.length} notes into one`
    : (notesNamed(cleanup, [change.noteId])[0]?.title ?? '');

/**
 * One change of a proposal as a block: the verb, the note or notes, what it saves, how it changes
 * them, the session's one-line why, which other agents a shared note moves, and, for a note that
 * changed since the proposal, an amber notice saying so (docs/mockups/notes.html, Inbox item).
 */
export const ChangeBlock = ({
  change,
  cleanup,
  names,
  agents,
}: {
  readonly change: NoteCleanupChange;
  readonly cleanup: NoteCleanup;
  readonly names: Names;
  readonly agents: ReadonlyArray<Agent>;
}): ReactElement => {
  const saved = tokensSaved(change, (id) => cleanup.notes.find((note) => note.id === id));
  const reached = otherAgentsReached(change, cleanup.notes, agents, cleanup.agentId);
  const changedNotes = notesNamed(
    cleanup,
    touchedIds(change).filter((id) => cleanup.staleNoteIds.includes(id)),
  );
  const title = titleOf(change, cleanup);
  return (
    <section
      aria-label={`${verbs[change.kind]}: ${title}`}
      className="overflow-hidden rounded-control ring-1 ring-line ring-inset"
    >
      <header className="flex items-center gap-2.5 border-b border-line px-3.5 py-2.5">
        <span className="flex-none rounded-chip bg-surface-2 px-2 py-1 font-mono text-small tracking-[0.04em] uppercase">
          {verbs[change.kind]}
        </span>
        <b className="min-w-0 flex-1 text-body font-medium [overflow-wrap:anywhere]">{title}</b>
        {saved > 0 ? (
          <span className="flex-none font-mono text-small text-ok">−{saved} tok</span>
        ) : null}
      </header>
      <div className="grid gap-2.5 px-3.5 py-3">
        <ChangeBody change={change} cleanup={cleanup} names={names} />
        <p className="m-0 text-ui text-dim">“{change.reason}”</p>
        {reached.length === 0 ? null : (
          <p className="m-0 flex items-start gap-2 text-ui text-prose">
            <Icon name="agent" size={14} className="mt-0.5 flex-none text-dim" />
            <span>
              Shared notes: {listOf(reached.map((agent) => agent.name))} load{' '}
              {reached.length === 1 ? 'it' : 'them'} too
              {saved > 0 ? ` (each −${saved} tokens)` : ''}.
            </span>
          </p>
        )}
        {changedNotes.length === 0 ? null : (
          <Banner tone="warn" role="note">
            <b>Changed since the proposal.</b> {listOf(changedNotes.map((note) => note.title))}{' '}
            {changedNotes.length === 1 ? 'was' : 'were'} written against an older version, or no
            longer {changedNotes.length === 1 ? 'exists' : 'exist'}.
          </Banner>
        )}
      </div>
    </section>
  );
};
