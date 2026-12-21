import type { NoteShare, NoteTrigger } from '@shared/validation/Note';
import { NOTE_BODY_MAX, NOTE_READ_WHEN_MAX, NOTE_TITLE_MAX } from '@shared/validation/Note';
import type { ReactElement } from 'react';
import { useState } from 'react';

import { Checkbox } from '@/components/ui/Checkbox';
import { Markdown } from '@/components/ui/Markdown';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import type { SelectOption } from '@/components/ui/Select';
import { Select } from '@/components/ui/Select';
import { fieldSurface, TextInput } from '@/components/ui/TextInput';
import { cx } from '@/lib/cx';

import type { Agent, Project, Role } from '../../library/api/types';
import type { DraftErrors, DraftField, NoteDraft } from '../logic/draft';
import { approximateTokens, readWhenLength, withoutPrefix } from '../logic/draft';
import { describedBy, FormField, FormGroup } from './FormParts';

/* The form's fields, one component each. Every one takes the draft, the errors on show and `change`. */

export const fieldIds: Record<DraftField, string> = {
  agentId: 'note-agent',
  title: 'note-title',
  readWhen: 'note-read-when',
  body: 'note-body',
  roleIds: 'note-roles',
  projectIds: 'note-project',
  expiresAt: 'note-expires',
};

interface FieldProps {
  readonly draft: NoteDraft;
  readonly errors: DraftErrors;
  readonly change: (next: Partial<NoteDraft>) => void;
}

export const AgentField = ({
  draft,
  errors,
  change,
  agents,
}: FieldProps & { readonly agents: ReadonlyArray<Agent> }): ReactElement => {
  const options: Array<SelectOption> = agents.map((agent) => ({
    value: String(agent.id),
    label: agent.name,
  }));
  return (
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
        options={options}
        value={draft.agentId === null ? undefined : String(draft.agentId)}
        onValueChange={(value) => change({ agentId: Number(value) })}
      />
    </FormField>
  );
};

export const TitleField = ({ draft, errors, change }: FieldProps): ReactElement => {
  const over = draft.title.length - NOTE_TITLE_MAX;
  return (
    <FormField
      id={fieldIds.title}
      label="Title"
      aside={`${draft.title.length} / ${NOTE_TITLE_MAX}${over > 0 ? ` · ${over} over` : ''}`}
      asideBad={over > 0}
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
  );
};

/** The Read when line: the two words are a fixed prefix inside the field, and the counter includes them. */
export const ReadWhenField = ({ draft, errors, change }: FieldProps): ReactElement => {
  const length = readWhenLength(draft);
  return (
    <FormField
      id={fieldIds.readWhen}
      label="Read when line"
      aside={`${length} / ${NOTE_READ_WHEN_MAX}`}
      asideBad={length > NOTE_READ_WHEN_MAX}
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
  );
};

const bodyClass = cx(
  fieldSurface,
  'min-h-[180px] w-full resize-y border-0 px-3 py-[9px] font-mono text-ui leading-[1.55] outline-none aria-invalid:ring-crit!',
);

export const BodyField = ({ draft, errors, change }: FieldProps): ReactElement => {
  const [preview, setPreview] = useState(false);
  return (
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
        <div
          id={fieldIds.body}
          tabIndex={-1}
          role="region"
          aria-label="Body preview"
          className="min-h-[180px] rounded-control px-3 py-[9px] text-body ring-1 ring-line outline-none ring-inset"
        >
          {draft.body.trim() === '' ? (
            <span className="text-dim">Nothing to preview yet.</span>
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
          className={bodyClass}
        />
      )}
    </FormField>
  );
};

const shareSegments: ReadonlyArray<{ value: NoteShare; label: string }> = [
  { value: 'none', label: 'Only this agent' },
  { value: 'role', label: 'A role' },
  { value: 'all', label: 'Every agent' },
];

const RoleChoices = ({
  draft,
  errors,
  change,
  roles,
  agents,
}: FieldProps & {
  readonly roles: ReadonlyArray<Role>;
  readonly agents: ReadonlyArray<Agent>;
}): ReactElement => {
  const toggle = (roleId: number, on: boolean): void =>
    change({
      roleIds: on ? [...draft.roleIds, roleId] : draft.roleIds.filter((one) => one !== roleId),
    });
  return (
    <div
      id={fieldIds.roleIds}
      tabIndex={-1}
      role="group"
      aria-label="Roles"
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
                onCheckedChange={(on) => toggle(role.id, on)}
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
        <p className="m-0 text-small text-crit">{errors.roleIds}</p>
      )}
    </div>
  );
};

export const SharingField = (
  props: FieldProps & {
    readonly roles: ReadonlyArray<Role>;
    readonly agents: ReadonlyArray<Agent>;
  },
): ReactElement => (
  <FormGroup label="Shared with">
    <SegmentedControl<NoteShare>
      aria-label="Shared with"
      framed
      segments={shareSegments}
      value={props.draft.share}
      onValueChange={(share) => props.change({ share })}
    />
    {props.draft.share === 'role' ? <RoleChoices {...props} /> : null}
  </FormGroup>
);

type WhereMode = 'every' | 'some';

export const WhereField = ({
  draft,
  errors,
  change,
  projects,
}: FieldProps & { readonly projects: ReadonlyArray<Project> }): ReactElement => {
  const toggle = (projectId: number, on: boolean): void =>
    change({
      projectIds: on
        ? [...draft.projectIds, projectId]
        : draft.projectIds.filter((one) => one !== projectId),
    });
  return (
    <FormGroup label="Where">
      <SegmentedControl<WhereMode>
        aria-label="Where"
        framed
        segments={[
          { value: 'every', label: 'Every project' },
          { value: 'some', label: 'Some projects', disabled: projects.length === 0 },
        ]}
        value={draft.projectIds.length === 0 ? 'every' : 'some'}
        onValueChange={(mode) =>
          change({ projectIds: mode === 'every' ? [] : projects.slice(0, 1).map(({ id }) => id) })
        }
      />
      {draft.projectIds.length === 0 ? null : (
        <div
          id={fieldIds.projectIds}
          tabIndex={-1}
          role="group"
          aria-label="Projects"
          className="grid gap-1.5 outline-none"
        >
          {projects.map((project) => {
            const checked = draft.projectIds.includes(project.id);
            return (
              <label
                key={project.id}
                className="flex cursor-pointer items-center gap-2 text-ui text-prose"
              >
                <Checkbox
                  checked={checked}
                  disabled={checked && draft.projectIds.length === 1}
                  onCheckedChange={(on) => toggle(project.id, on)}
                />
                {project.name}
              </label>
            );
          })}
        </div>
      )}
      {errors.projectIds === undefined ? null : (
        <p className="m-0 text-small text-crit">{errors.projectIds}</p>
      )}
    </FormGroup>
  );
};

export const ExpiryField = ({ draft, errors, change }: FieldProps): ReactElement => (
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
);

export const TriggerField = ({ draft, change }: FieldProps): ReactElement => (
  <FormGroup label="Trigger">
    <SegmentedControl<NoteTrigger>
      aria-label="Trigger"
      framed
      segments={[
        { value: 'ALWAYS', label: 'Always' },
        { value: 'RELEVANCE', label: 'Relevance' },
      ]}
      value={draft.trigger}
      onValueChange={(trigger) => change({ trigger })}
    />
    <p className="m-0 text-small leading-[1.45] text-dim">
      {draft.trigger === 'ALWAYS' ? (
        <>
          <b className="font-medium text-prose">Always:</b> the title and Read when line go into
          every session it reaches; the agent opens the body when the line matches. Counts against
          the always-on budget.
        </>
      ) : (
        <>
          <b className="font-medium text-prose">Relevance:</b> the whole note is sent with a message
          a model judges it applies to. Costs nothing until then and never counts against the
          budget.
        </>
      )}
    </p>
  </FormGroup>
);
