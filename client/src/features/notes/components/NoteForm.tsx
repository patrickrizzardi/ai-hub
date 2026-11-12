import type { NoteShare, NoteTrigger } from '@shared/validation/Note';
import { NOTE_BODY_MAX, NOTE_TITLE_MAX } from '@shared/validation/Note';
import type { FormEvent, ReactElement } from 'react';
import { useEffect, useRef, useState } from 'react';

import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Checkbox';
import { Markdown } from '@/components/ui/Markdown';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import type { SelectOption } from '@/components/ui/Select';
import { Select } from '@/components/ui/Select';
import { fieldSurface, TextInput } from '@/components/ui/TextInput';
import { cx } from '@/lib/cx';
import { describeFailure } from '@/lib/failure';

import type { ApiError } from '../../library/api/http';
import type { Agent, Project, Role } from '../../library/api/types';
import { noteConflict, useCreateNote, useSaveNote } from '../api/queries';
import type { Note } from '../api/types';
import type { ConflictField, Side } from '../logic/conflict';
import { resolveConflict, withField } from '../logic/conflict';
import type { DraftErrors, DraftField, NoteDraft } from '../logic/draft';
import {
  approximateTokens,
  draftFromNote,
  emptyDraft,
  fieldLabels,
  issuesToErrors,
  prepareCreate,
  prepareUpdate,
  readWhenLength,
  sameDraft,
  validateDraft,
  withoutPrefix,
} from '../logic/draft';
import type { Names } from '../logic/names';
import type { ConflictState } from './ConflictPanel';
import { ConflictPanel } from './ConflictPanel';
import { describedBy, FormField, FormGroup } from './FormParts';
import { FooterNote, PanelFrame } from './PanelFrame';

/*
 * The create and edit form (docs/mockups/notes.html). It edits its own draft, copied from the note
 * when it opens: a list refresh or a push never reaches what the owner typed (Frontend Server State
 * SOP). Errors show on submit, all at once with a summary on top; after that they follow the
 * fields. The hub still decides: its 400 shows under the field it names, and its 409 opens the
 * conflict with the draft kept.
 */

const fieldIds: Record<DraftField, string> = {
  agentId: 'note-agent',
  title: 'note-title',
  readWhen: 'note-read-when',
  body: 'note-body',
  roleIds: 'note-roles',
  projectId: 'note-project',
  expiresAt: 'note-expires',
};

const fieldOrder: ReadonlyArray<DraftField> = [
  'agentId',
  'title',
  'readWhen',
  'body',
  'roleIds',
  'projectId',
  'expiresAt',
];

const shareSegments: ReadonlyArray<{ value: NoteShare; label: string }> = [
  { value: 'none', label: 'Only this agent' },
  { value: 'role', label: 'A role' },
  { value: 'all', label: 'Every agent' },
];

const triggerSegments: ReadonlyArray<{ value: NoteTrigger; label: string }> = [
  { value: 'ALWAYS', label: 'Always' },
  { value: 'RELEVANCE', label: 'Relevance' },
];

type WhereMode = 'every' | 'one';

const textareaClass = cx(
  fieldSurface,
  'min-h-[180px] w-full resize-y border-0 px-3 py-[9px] font-mono text-ui leading-[1.55] outline-none aria-invalid:ring-crit!',
);

export type FormTarget =
  | { readonly kind: 'create'; readonly agentId: number | null }
  | { readonly kind: 'edit'; readonly note: Note };

interface NoteFormProps {
  readonly target: FormTarget;
  readonly agents: ReadonlyArray<Agent>;
  readonly roles: ReadonlyArray<Role>;
  readonly projects: ReadonlyArray<Project>;
  readonly names: Names;
  readonly onSaved: (note: Note, created: boolean) => void;
  readonly onCancel: () => void;
}

const timeOf = (iso: string): string =>
  new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' }).format(new Date(iso));

export const NoteForm = ({
  target,
  agents,
  roles,
  projects,
  names,
  onSaved,
  onCancel,
}: NoteFormProps): ReactElement => {
  const editing = target.kind === 'edit';
  // copied once, when the form opens: nothing the server sends later reaches the draft
  const [opened] = useState(() =>
    target.kind === 'edit' ? draftFromNote(target.note) : emptyDraft(target.agentId),
  );
  // the note the next save is made from: the one opened, or the hub's current after a conflict
  const [base, setBase] = useState<Note | null>(target.kind === 'edit' ? target.note : null);
  const [draft, setDraft] = useState<NoteDraft>(opened);
  const [submitted, setSubmitted] = useState(false);
  const [serverErrors, setServerErrors] = useState<DraftErrors>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [conflict, setConflict] = useState<ConflictState | null>(null);
  const [preview, setPreview] = useState(false);
  const summary = useRef<HTMLDivElement>(null);
  const create = useCreateNote();
  const save = useSaveNote();
  const pending = create.isPending || save.isPending;

  const errors: DraftErrors = submitted
    ? { ...validateDraft(draft, editing ? 'edit' : 'create'), ...serverErrors }
    : {};
  const failing = fieldOrder.filter((field) => errors[field] !== undefined);

  useEffect(() => {
    if (submitted && failing.length > 0 && !pending) {
      summary.current?.focus();
    }
    // only a new submit moves focus to the summary, not every keystroke after it
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [submitted]);

  const change = (next: Partial<NoteDraft>): void => {
    setDraft((held) => ({ ...held, ...next }));
    setServerErrors({});
  };

  const refused = (error: ApiError): void => {
    const failed = describeFailure(error);
    setServerErrors(issuesToErrors(error.issues));
    setFailure(
      failed.kind === 'refused'
        ? `The hub refused it: ${failed.message}. Everything you typed is kept.`
        : `${failed.message} Everything you typed is kept.`,
    );
  };

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    setSubmitted(true);
    setFailure(null);
    if (pending) {
      return;
    }
    if (base === null) {
      const prepared = prepareCreate(draft);
      if (prepared.ok) {
        create.mutate(prepared.body, {
          onSuccess: (note) => onSaved(note, true),
          onError: refused,
        });
      }
      return;
    }
    const prepared = prepareUpdate(draft, base, base.version);
    if (!prepared.ok) {
      return;
    }
    const sent = draft;
    save.mutate(
      { id: base.id, body: prepared.body },
      {
        onSuccess: (note) => onSaved(note, false),
        onError: (error) => {
          const current = noteConflict(error);
          if (current === null) {
            refused(error);
            return;
          }
          const baseDraft = draftFromNote(base);
          const theirs = draftFromNote(current);
          setConflict({
            yours: sent,
            base: baseDraft,
            theirs,
            baseVersion: base.version,
            current,
            picks: {},
          });
          setBase(current);
          setDraft(resolveConflict(baseDraft, sent, theirs, {}));
          setServerErrors({});
        },
      },
    );
  };

  const pick = (field: ConflictField, side: Side): void => {
    if (conflict === null) {
      return;
    }
    setConflict({ ...conflict, picks: { ...conflict.picks, [field]: side } });
    setDraft((held) => withField(held, side === 'yours' ? conflict.yours : conflict.theirs, field));
  };

  const projectMode: WhereMode = draft.projectId === null ? 'every' : 'one';
  const dirty = !sameDraft(draft, opened);
  const titleLength = draft.title.length;
  const titleOver = titleLength - NOTE_TITLE_MAX;
  const lineLength = readWhenLength(draft);
  const agentOptions: Array<SelectOption> = agents.map((agent) => ({
    value: String(agent.id),
    label: agent.name,
  }));
  const projectOptions: Array<SelectOption> = projects.map((project) => ({
    value: String(project.id),
    label: project.name,
  }));
  const saveLabel =
    conflict === null || base === null
      ? editing
        ? 'Save'
        : 'Create note'
      : `Save as version ${base.version + 1}`;
  const title = editing ? 'Edit note' : 'New note';
  const owner = draft.agentId === null ? '' : names.agent(draft.agentId);

  const toggleRole = (roleId: number, on: boolean): void =>
    change({
      roleIds: on ? [...draft.roleIds, roleId] : draft.roleIds.filter((one) => one !== roleId),
    });

  return (
    <PanelFrame
      label={title}
      title={title}
      onClose={onCancel}
      footer={
        <>
          <FooterNote>
            {conflict === null
              ? failing.length > 0
                ? `${failing.length} ${failing.length === 1 ? 'thing' : 'things'} to fix: see the list at the top.`
                : editing
                  ? dirty
                    ? 'Unsaved changes'
                    : 'No changes yet'
                  : 'Saved notes reach the next session that loads them.'
              : `Saves your picks as version ${(base?.version ?? 0) + 1}.`}
          </FooterNote>
          <Button variant="ghost" onClick={onCancel}>
            {conflict === null ? 'Cancel' : 'Discard mine'}
          </Button>
          <Button type="submit" form="note-form" variant="primary" aria-disabled={pending}>
            {pending ? (editing ? 'Saving…' : 'Creating…') : saveLabel}
          </Button>
        </>
      }
    >
      <form id="note-form" noValidate onSubmit={submit} className="grid gap-[18px]">
        {failing.length > 0 ? (
          <div ref={summary} tabIndex={-1} className="outline-none">
            <Banner tone="crit" role="alert">
              <b>
                {failing.length} {failing.length === 1 ? 'thing' : 'things'} to fix before this note
                can be {editing ? 'saved' : 'created'}:
              </b>{' '}
              {failing.map((field, at) => (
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
        ) : null}
        {failure === null ? null : (
          <Banner tone="crit" role="alert">
            <b>Not saved.</b> {failure}
          </Banner>
        )}
        {conflict === null ? null : (
          <ConflictPanel
            state={conflict}
            onPick={pick}
            names={names}
            timeText={timeOf(conflict.current.updatedAt)}
          />
        )}
        {editing ? (
          <dl className="m-0 grid grid-cols-[130px_minmax(0,1fr)] gap-x-3.5 gap-y-[7px] text-ui max-[640px]:grid-cols-1 max-[640px]:gap-y-0.5">
            <dt className="text-dim">Owner</dt>
            <dd className="m-0 text-prose max-[640px]:mb-2">{owner}</dd>
            <dt className="text-dim">Version</dt>
            <dd className="m-0 font-mono text-prose">
              {base === null ? '' : base.version}
              {conflict === null ? '' : ` (you opened ${conflict.baseVersion})`}
            </dd>
          </dl>
        ) : (
          <FormField
            id={fieldIds.agentId}
            label="Agent"
            aside="who owns it"
            error={errors.agentId}
            hint={
              errors.agentId === undefined
                ? 'The note is written as this agent’s. It can read, update and archive it like its own.'
                : undefined
            }
          >
            <Select
              id={fieldIds.agentId}
              placeholder="Pick an agent"
              options={agentOptions}
              value={draft.agentId === null ? undefined : String(draft.agentId)}
              onValueChange={(value) => change({ agentId: Number(value) })}
            />
          </FormField>
        )}
        <FormField
          id={fieldIds.title}
          label="Title"
          aside={`${titleLength} / ${NOTE_TITLE_MAX}${titleOver > 0 ? ` · ${titleOver} over` : ''}`}
          asideBad={titleOver > 0}
          error={errors.title}
          hint="What to know, in one line."
        >
          <TextInput
            id={fieldIds.title}
            value={draft.title}
            onChange={(event) => change({ title: event.target.value })}
            aria-invalid={errors.title !== undefined}
            aria-describedby={describedBy(fieldIds.title, true, errors.title)}
          />
        </FormField>
        <FormField
          id={fieldIds.readWhen}
          label="Read when line"
          aside={`${lineLength} / 300`}
          asideBad={lineLength > 300}
          error={errors.readWhen}
          hint="The line always starts with “Read when”, and the 300 characters include those two words. Name the situation, not the topic: agents see this line and decide from it whether to open the note."
        >
          <div
            className={cx(
              fieldSurface,
              'flex items-stretch',
              errors.readWhen !== undefined && 'ring-crit!',
            )}
          >
            <span
              aria-hidden="true"
              className="py-[9px] pr-1 pl-3 text-body whitespace-nowrap text-dim"
            >
              Read when
            </span>
            <input
              id={fieldIds.readWhen}
              value={draft.readWhenText}
              onChange={(event) => change({ readWhenText: withoutPrefix(event.target.value) })}
              aria-label="Read when line, after the words Read when"
              aria-invalid={errors.readWhen !== undefined}
              aria-describedby={describedBy(fieldIds.readWhen, true, errors.readWhen)}
              className="min-w-0 flex-1 border-0 bg-transparent py-[9px] pr-3 pl-1 text-body outline-none"
            />
          </div>
        </FormField>
        <FormField
          id={fieldIds.body}
          label="Body"
          aside={`markdown · about ${approximateTokens(draft.body)} tokens`}
          asideBad={draft.body.length > NOTE_BODY_MAX}
          error={errors.body}
          hint="What happened, what to do, and how to tell it still holds."
        >
          <div className="flex justify-end gap-0.5" role="tablist" aria-label="Body view">
            {[false, true].map((showPreview) => (
              <button
                key={String(showPreview)}
                type="button"
                role="tab"
                aria-selected={preview === showPreview}
                onClick={() => setPreview(showPreview)}
                className={cx(
                  'cursor-pointer rounded-chip border-0 px-2 py-1 text-small',
                  preview === showPreview
                    ? 'bg-hover text-fg'
                    : 'bg-transparent text-dim hover:text-fg',
                )}
              >
                {showPreview ? 'Preview' : 'Write'}
              </button>
            ))}
          </div>
          {preview ? (
            <div className="min-h-[180px] rounded-control px-3 py-[9px] text-body ring-1 ring-line ring-inset">
              {draft.body.trim() === '' ? (
                <span className="text-faint">Nothing to preview yet.</span>
              ) : (
                <Markdown source={draft.body} size="bubble" />
              )}
            </div>
          ) : (
            <textarea
              id={fieldIds.body}
              value={draft.body}
              onChange={(event) => change({ body: event.target.value })}
              aria-invalid={errors.body !== undefined}
              aria-describedby={describedBy(fieldIds.body, true, errors.body)}
              className={textareaClass}
            />
          )}
        </FormField>
        <FormGroup label="Shared with">
          <SegmentedControl<NoteShare>
            aria-label="Shared with"
            framed
            segments={shareSegments}
            value={draft.share}
            onValueChange={(share) => change({ share })}
          />
          {draft.share === 'role' ? (
            <div
              id={fieldIds.roleIds}
              tabIndex={-1}
              role="group"
              aria-label="Roles"
              aria-invalid={errors.roleIds !== undefined}
              className="grid gap-1.5 outline-none"
            >
              {roles.length === 0 ? (
                <p className="m-0 text-small text-dim">
                  There are no roles yet. Roles are made in the Library.
                </p>
              ) : (
                roles.map((role) => {
                  const count = agents.filter((agent) => agent.roleIds.includes(role.id)).length;
                  return (
                    <label
                      key={role.id}
                      className="flex cursor-pointer items-center gap-2 text-ui text-prose"
                    >
                      <Checkbox
                        checked={draft.roleIds.includes(role.id)}
                        onCheckedChange={(on) => toggleRole(role.id, on)}
                      />
                      {role.name}
                      <span className="text-dim">
                        · {count} {count === 1 ? 'agent' : 'agents'}
                      </span>
                    </label>
                  );
                })
              )}
              {errors.roleIds === undefined ? (
                <p className="m-0 text-small text-dim">
                  Every agent with the role gets it, including agents given the role later.
                </p>
              ) : (
                <p className="m-0 flex items-center gap-1.5 text-small text-crit">
                  {errors.roleIds}
                </p>
              )}
            </div>
          ) : null}
        </FormGroup>
        <FormGroup label="Where">
          <SegmentedControl<WhereMode>
            aria-label="Where"
            framed
            segments={[
              { value: 'every', label: 'Every project' },
              { value: 'one', label: 'One project', disabled: projects.length === 0 },
            ]}
            value={projectMode}
            onValueChange={(mode) =>
              change({ projectId: mode === 'every' ? null : (projects[0]?.id ?? null) })
            }
          />
          {projectMode === 'one' ? (
            <div className="max-w-[280px]">
              <Select
                id={fieldIds.projectId}
                aria-label="Project"
                options={projectOptions}
                value={draft.projectId === null ? undefined : String(draft.projectId)}
                onValueChange={(value) => change({ projectId: Number(value) })}
              />
            </div>
          ) : null}
          {errors.projectId === undefined ? null : (
            <p className="m-0 text-small text-crit">{errors.projectId}</p>
          )}
        </FormGroup>
        <FormField
          id={fieldIds.expiresAt}
          label="Expires (optional)"
          error={errors.expiresAt}
          hint="On that day it is archived, and you can restore it. Leave empty to keep it until someone archives it."
        >
          <TextInput
            id={fieldIds.expiresAt}
            type="date"
            value={draft.expiresOn}
            onChange={(event) => change({ expiresOn: event.target.value })}
            aria-invalid={errors.expiresAt !== undefined}
            aria-describedby={describedBy(fieldIds.expiresAt, true, errors.expiresAt)}
            className="max-w-[180px]"
          />
        </FormField>
        <FormGroup label="Trigger">
          <SegmentedControl<NoteTrigger>
            aria-label="Trigger"
            framed
            segments={triggerSegments}
            value={draft.trigger}
            onValueChange={(trigger) => change({ trigger })}
          />
          <p className="m-0 text-small leading-[1.45] text-dim">
            {draft.trigger === 'ALWAYS' ? (
              <>
                <b className="font-medium text-prose">Always:</b> the title and Read when line go
                into every session it reaches; the agent opens the body when the line matches.
                Counts against the always-on budget.
              </>
            ) : (
              <>
                <b className="font-medium text-prose">Relevance:</b> the whole note is sent with a
                message a model judges it applies to. Costs nothing until then and never counts
                against the budget.
              </>
            )}
          </p>
        </FormGroup>
      </form>
    </PanelFrame>
  );
};
