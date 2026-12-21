import type { ReactElement } from 'react';

import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { ItemId } from '@/components/ui/ItemId';
import { InlineNotice } from '@/components/ui/InlineNotice';
import { Markdown } from '@/components/ui/Markdown';
import { Badge } from '@/components/ui/Badge';

import type { Agent } from '../../library/api/types';
import type { Note } from '../api/types';
import type { Names } from '../logic/names';
import { audienceOf, daysSince, needsLook, tokenCost } from '../logic/notes';
import { ageText, ArchivedTag, dayText, TriggerTag, UnconfirmedFlag } from './Atoms';
import { FooterNote, PanelFrame } from './PanelFrame';

/*
 * One note, read (docs/mockups/notes.html). Who last edited it is said in its Updated line, and who
 * archived it and why in the archive notice, as plain text: a note written or archived before the
 * hub recorded them says nothing of either.
 */

const dateTime = (iso: string): string =>
  new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' }).format(
    new Date(iso),
  );

/** Who last edited the note, in words after "by"; null when the hub did not record it. */
const editorText = (note: Note, names: Names): string | null => {
  if (note.lastEditedByKind === null) {
    return null;
  }
  if (note.lastEditedByKind === 'owner') {
    return 'you';
  }
  return note.lastEditedByAgentId === null
    ? 'a deleted agent'
    : names.agent(note.lastEditedByAgentId);
};

/** Who archived the note and why, as the archive notice's sentence parts; empty when not recorded. */
const archiverText = (note: Note, names: Names): string => {
  switch (note.archivedByKind) {
    case null:
      return '';
    case 'owner':
      return ' by you';
    case 'hub':
      return ' by the hub, as its expiry passed';
    case 'agent':
      return ` by ${note.archivedByAgentId === null ? 'a deleted agent' : names.agent(note.archivedByAgentId)}`;
    default:
      return '';
  }
};

const costMeaning = (note: Note, cost: number | null): string => {
  if (cost === null) {
    return 'not counted yet';
  }
  return note.trigger === 'ALWAYS'
    ? 'in every session it reaches (title and Read when line). The body is read only when needed.'
    : 'when a message is judged to need it';
};

const Tag = ({ children }: { readonly children: string }): ReactElement => (
  <Badge className="px-1.5 py-1 font-mono text-small text-prose">{children}</Badge>
);

export const NoteReadView = ({
  note,
  agents,
  names,
  now,
  saved,
  busy,
  onEdit,
  onArchive,
  onRestore,
  onClose,
}: {
  readonly note: Note;
  readonly agents: ReadonlyArray<Agent>;
  readonly names: Names;
  readonly now: Date;
  /** The save that brought the owner here, to say so once. */
  readonly saved: { readonly version: number; readonly created: boolean } | null;
  readonly busy: boolean;
  readonly onEdit: () => void;
  readonly onArchive: () => void;
  readonly onRestore: () => void;
  readonly onClose: () => void;
}): ReactElement => {
  const archived = note.archivedAt !== null;
  const audience = audienceOf(note, agents);
  const cost = tokenCost(note);
  const days = daysSince(note.lastConfirmedAt, now);
  return (
    <PanelFrame
      label="Note"
      title={archived ? 'Archived note' : 'Note'}
      titleId={<ItemId id={note.id} kind="note" />}
      onClose={onClose}
      footer={
        archived ? (
          <>
            <FooterNote>Restored, it loads again where it did before.</FooterNote>
            <Button variant="secondary" aria-disabled={busy} onClick={onRestore}>
              <Icon name="restore" size={14} />
              {busy ? 'Restoring…' : 'Restore'}
            </Button>
          </>
        ) : (
          <>
            <FooterNote>Archived notes stay in the list and can be restored.</FooterNote>
            <Button variant="ghost" aria-disabled={busy} onClick={onArchive}>
              <Icon name="archive" size={14} />
              {busy ? 'Archiving…' : 'Archive'}
            </Button>
            <Button variant="primary" onClick={onEdit}>
              Edit
            </Button>
          </>
        )
      }
    >
      {saved === null ? null : (
        <Banner tone="ok">
          <b>
            {saved.created ? 'Created as' : 'Saved as'} version {saved.version}.
          </b>{' '}
          The next session that loads it gets this version.
        </Banner>
      )}
      {note.archivedAt === null ? null : (
        <InlineNotice tone="info" boxed>
          <b>
            Archived {dayText(note.archivedAt, now)}
            {archiverText(note, names)}.
          </b>{' '}
          {note.archiveReason === null ? '' : `Reason: ${note.archiveReason}. `}It reaches no
          session until you restore it.
        </InlineNotice>
      )}
      <div>
        <h3 className="m-0 text-[18px] leading-[1.35] font-semibold [overflow-wrap:anywhere] text-fg">
          {note.title}
        </h3>
        <p className="mt-1.5 mb-0 text-[14px] text-prose">
          <span className="text-dim">Read when </span>
          {note.readWhen.replace(/^Read when\s*/, '')}
        </p>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {archived ? <ArchivedTag /> : <TriggerTag trigger={note.trigger} />}
        <Tag>{names.sharing(note)}</Tag>
        <Tag>{names.where(note.projectIds)}</Tag>
        {needsLook(note, now) ? <UnconfirmedFlag days={days} /> : null}
      </div>
      <dl className="m-0 grid grid-cols-[130px_minmax(0,1fr)] gap-x-3.5 gap-y-[7px] text-ui max-[640px]:grid-cols-1 max-[640px]:gap-y-0.5">
        <dt className="text-dim">Owner</dt>
        <dd className="m-0 text-prose max-[640px]:mb-2">{names.agent(note.agentId)}</dd>
        <dt className="text-dim">Tokens</dt>
        <dd className="m-0 text-prose max-[640px]:mb-2">
          <span className="font-mono">{cost ?? '—'}</span> {costMeaning(note, cost)}
        </dd>
        <dt className="text-dim">Last confirmed</dt>
        <dd className="m-0 text-prose max-[640px]:mb-2">
          {ageText(days)}, when an agent last read or updated it
        </dd>
        <dt className="text-dim">Expires</dt>
        <dd className="m-0 text-prose max-[640px]:mb-2">
          {note.expiresAt === null ? 'Never' : `${dayText(note.expiresAt, now)}; archived that day`}
        </dd>
        <dt className="text-dim">Updated</dt>
        <dd className="m-0 text-prose max-[640px]:mb-2">
          {dateTime(note.updatedAt)}
          {editorText(note, names) === null ? '' : `, by ${editorText(note, names)}`}
        </dd>
        <dt className="text-dim">Version</dt>
        <dd className="m-0 font-mono text-prose">{note.version}</dd>
      </dl>
      <div className="grid gap-1.5">
        <span className="text-small font-semibold tracking-[0.04em] text-dim uppercase">
          Reaches <span className="font-mono">{audience.length}</span>{' '}
          {audience.length === 1 ? 'agent' : 'agents'} ·{' '}
          {note.projectIds.length === 0
            ? 'in every project'
            : `in ${note.projectIds.map(names.project).join(', ')}`}
        </span>
        <div className="flex flex-wrap gap-1.5">
          {audience.map((agent) => (
            <Tag key={agent.id}>{agent.name}</Tag>
          ))}
        </div>
      </div>
      <div className="border-t border-line pt-3.5">
        <Markdown source={note.body} size="bubble" />
      </div>
    </PanelFrame>
  );
};
