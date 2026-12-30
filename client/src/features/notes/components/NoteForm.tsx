import { plural } from '@/lib/words';
import type { FormEvent, ReactElement } from 'react';

import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { ItemId } from '@/components/ui/ItemId';

import type { Agent, Project, Role } from '../../library/api/types';
import { useBudgetOverview } from '../api/queries';
import type { Note } from '../api/types';
import { impactOf } from '../logic/budget';
import { fieldLabels, readWhenLine } from '../logic/draft';
import type { Names } from '../logic/names';
import { BudgetImpact } from './BudgetImpact';
import { ConflictPanel } from './ConflictPanel';
import {
  AgentField,
  BodyField,
  ExpiryField,
  fieldIds,
  ReadWhenField,
  SharingField,
  TitleField,
  TriggerField,
  WhereField,
} from './FormFields';
import type { FormTarget, NoteForm as NoteFormState } from './useNoteForm';
import { useNoteForm } from './useNoteForm';
import { FooterNote, PanelFrame } from './PanelFrame';

/*
 * The create and edit form (docs/mockups/notes.html). It edits its own draft, copied from the note
 * when it opens (useNoteForm). Errors show on submit, all at once with a summary on top; after that
 * they follow the fields. The hub still decides: its 400 shows under the field it names, and its
 * 409 opens the conflict with the draft kept.
 */

const timeOf = (iso: string): string =>
  new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' }).format(new Date(iso));

const things = (count: number): string => plural(count, 'thing');

const footerText = (form: NoteFormState): string => {
  if (form.conflict !== null) {
    return `Saves your picks as version ${(form.base?.version ?? 0) + 1}.`;
  }
  if (form.failing.length > 0) {
    return `${things(form.failing.length)} to fix: see the list at the top.`;
  }
  if (!form.editing) {
    return 'Saved notes reach the next session that loads them.';
  }
  return form.dirty ? 'Unsaved changes' : 'No changes yet';
};

const submitLabel = (form: NoteFormState): string => {
  if (form.pending) {
    return form.editing ? 'Saving…' : 'Creating…';
  }
  if (form.conflict !== null && form.base !== null) {
    return `Save as version ${form.base.version + 1}`;
  }
  return form.editing ? 'Save' : 'Create note';
};

const ErrorSummary = ({ form }: { readonly form: NoteFormState }): ReactElement => (
  <div ref={form.summary} tabIndex={-1} className="outline-none">
    <Banner tone="crit" role="alert">
      <b>
        {things(form.failing.length)} to fix before this note can be{' '}
        {form.editing ? 'saved' : 'created'}:
      </b>{' '}
      {form.failing.map((field, at) => (
        <span key={field}>
          {at === 0 ? '' : ' · '}
          <a
            href={`#${fieldIds[field]}`}
            className="text-acc underline"
            onClick={(event) => {
              event.preventDefault();
              document.getElementById(fieldIds[field])?.focus();
            }}
          >
            {fieldLabels[field]}
          </a>
        </span>
      ))}
    </Banner>
  </div>
);

interface NoteFormProps {
  readonly target: FormTarget;
  readonly agents: ReadonlyArray<Agent>;
  readonly roles: ReadonlyArray<Role>;
  readonly projects: ReadonlyArray<Project>;
  readonly names: Names;
  readonly onSaved: (note: Note, created: boolean) => void;
  readonly onCancel: () => void;
}

export const NoteForm = ({
  target,
  agents,
  roles,
  projects,
  names,
  onSaved,
  onCancel,
}: NoteFormProps): ReactElement => {
  const form = useNoteForm(target, onSaved);
  const { draft, errors, change, conflict } = form;
  const overview = useBudgetOverview().data;
  const impact = impactOf(
    { ...draft, readWhenLine: readWhenLine(draft) },
    form.base,
    overview ?? [],
    agents,
  );
  const wasAlwaysOn = form.base?.trigger === 'ALWAYS' && form.base.archivedAt === null;
  const showsImpact = draft.trigger === 'ALWAYS' || wasAlwaysOn;
  const title = form.editing ? 'Edit note' : 'New note';
  return (
    <PanelFrame
      label={title}
      title={title}
      {...(form.base === null ? {} : { titleId: <ItemId id={form.base.id} kind="note" /> })}
      onClose={onCancel}
      footer={
        <>
          <FooterNote>{footerText(form)}</FooterNote>
          <Button variant="ghost" onClick={onCancel}>
            {conflict === null ? 'Cancel' : 'Discard mine'}
          </Button>
          <Button type="submit" form="note-form" variant="primary" aria-disabled={form.pending}>
            {submitLabel(form)}
          </Button>
        </>
      }
    >
      <form
        id="note-form"
        noValidate
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          form.submit();
        }}
        className="grid gap-[18px]"
      >
        {form.failing.length > 0 ? <ErrorSummary form={form} /> : null}
        {form.failure === null ? null : (
          <Banner tone="crit" role="alert">
            <b>Not saved.</b> {form.failure}
          </Banner>
        )}
        {conflict === null ? null : (
          <ConflictPanel
            state={conflict}
            onPick={form.pick}
            names={names}
            timeText={timeOf(conflict.current.updatedAt)}
          />
        )}
        {form.editing ? (
          <dl className="m-0 grid grid-cols-[130px_minmax(0,1fr)] gap-x-3.5 gap-y-[7px] text-ui max-[640px]:grid-cols-1 max-[640px]:gap-y-0.5">
            <dt className="text-dim">Owner</dt>
            <dd className="m-0 text-prose max-[640px]:mb-2">
              {draft.agentId === null ? '' : names.agent(draft.agentId)}
            </dd>
            <dt className="text-dim">Version</dt>
            <dd className="m-0 font-mono text-prose">
              {form.base?.version}
              {conflict === null ? '' : ` (you opened ${conflict.baseVersion})`}
            </dd>
          </dl>
        ) : (
          <AgentField draft={draft} errors={errors} change={change} agents={agents} />
        )}
        <TitleField draft={draft} errors={errors} change={change} />
        <ReadWhenField draft={draft} errors={errors} change={change} />
        <BodyField draft={draft} errors={errors} change={change} />
        <SharingField draft={draft} errors={errors} change={change} roles={roles} agents={agents} />
        <WhereField draft={draft} errors={errors} change={change} projects={projects} />
        <ExpiryField draft={draft} errors={errors} change={change} />
        <TriggerField draft={draft} errors={errors} change={change} />
        {showsImpact ? (
          <BudgetImpact
            impact={impact}
            editing={form.editing}
            movesToRelevance={wasAlwaysOn && draft.trigger === 'RELEVANCE'}
            hasHeaderText={draft.title.trim() !== '' || draft.readWhenText.trim() !== ''}
            names={names}
          />
        ) : null}
      </form>
    </PanelFrame>
  );
};
