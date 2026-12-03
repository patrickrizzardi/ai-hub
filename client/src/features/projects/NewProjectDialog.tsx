import type { FormEvent, ReactElement } from 'react';
import { useId, useRef, useState } from 'react';

import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field } from '@/components/ui/Field';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { TextInput } from '@/components/ui/TextInput';

import type { Project } from '../library/api/types';
import { AttachToAgents } from './AgentAttachList';
import { useCreateProject } from './createProject';
import type {
  NewProjectErrors,
  NewProjectField,
  NewProjectForm,
  ProjectSource,
} from './newProject';
import { checkNewProject, readRefusal } from './newProject';

const emptyForm: NewProjectForm = { name: '', source: 'github', githubUrl: '', description: '' };

const hint = 'm-0 text-label leading-[1.45] text-dim';

/** A field's refusal under it: a red line with a mark, read out as it appears. */
const FieldError = ({
  id,
  message,
}: {
  readonly id: string;
  readonly message: string | undefined;
}): ReactElement | null =>
  message === undefined ? null : (
    <div
      id={id}
      role="alert"
      className="flex items-start gap-1.5 text-label leading-[1.4] text-crit"
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 14 14"
        className="mt-px size-[13px] flex-none"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.6}
        strokeLinecap="round"
      >
        <circle cx="7" cy="7" r="5.6" />
        <path d="M7 4v3.6M7 9.8v.1" />
      </svg>
      <span>{message}</span>
    </div>
  );

interface NewProjectDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /**
   * The project the server created. Its attach to the agents and groups ticked runs on its own
   * (`createProject.ts`).
   */
  readonly onCreated: (project: Project) => void;
}

/**
 * New project: a name, a GitHub repository to clone or an empty local workspace, an optional
 * description, and the agents, and org groups, that may be launched in it. The form is checked with
 * the server's own schema before it is sent; a refusal the server still makes shows under the field it names. While
 * the create is in flight the dialog cannot be cancelled or sent again (the hub answers within the
 * POST, a GitHub clone running after it), so one Create is one project, and its answer reaches this
 * dialog for as long as the page is open: on success `onCreated` selects the project, on failure the
 * form stays with the reason. A user who leaves the page first finds the project in the rail.
 */
export const NewProjectDialog = ({
  open,
  onOpenChange,
  onCreated,
}: NewProjectDialogProps): ReactElement => {
  const create = useCreateProject();
  const [form, setForm] = useState<NewProjectForm>(emptyForm);
  const [agentIds, setAgentIds] = useState<ReadonlyArray<number>>([]);
  const [groupIds, setGroupIds] = useState<ReadonlyArray<number>>([]);
  // a field speaks once it has been left, or once Create was pressed
  const [touched, setTouched] = useState<ReadonlySet<NewProjectField>>(new Set());
  const [refused, setRefused] = useState<NewProjectErrors>({});
  const [failure, setFailure] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const urlRef = useRef<HTMLInputElement>(null);
  const formId = useId();

  const checked = checkNewProject(form);
  const errors: NewProjectErrors = 'errors' in checked ? checked.errors : {};
  const shown = (field: NewProjectField): string | undefined =>
    refused[field] ?? (touched.has(field) ? errors[field] : undefined);

  const reset = (): void => {
    setForm(emptyForm);
    setAgentIds([]);
    setGroupIds([]);
    setTouched(new Set());
    setRefused({});
    setFailure(null);
    create.reset();
  };
  const close = (next: boolean): void => {
    if (!next) {
      reset();
    }
    onOpenChange(next);
  };
  const edit = (change: Partial<NewProjectForm>): void => {
    setForm({ ...form, ...change });
    // a refusal is about the value it was given; editing the form retires it
    setRefused({});
    setFailure(null);
  };
  const leave = (field: NewProjectField): void => setTouched(new Set([...touched, field]));

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    setTouched(new Set<NewProjectField>(['name', 'githubUrl', 'description']));
    if ('errors' in checked) {
      if (checked.errors.name !== undefined) {
        nameRef.current?.focus();
      } else if (checked.errors.githubUrl !== undefined) {
        urlRef.current?.focus();
      }
      return;
    }
    create.mutate(
      { body: checked.body, agentIds, groupIds },
      {
        onSuccess: (project) => {
          onCreated(project);
          close(false);
        },
        onError: (error) => {
          const refusal = readRefusal(error);
          setRefused(refusal.fields);
          setFailure(refusal.other);
        },
      },
    );
  };

  const toggleAgent = (id: number, on: boolean): void =>
    setAgentIds(on ? [...agentIds, id] : agentIds.filter((held) => held !== id));
  const toggleGroup = (id: number, on: boolean): void =>
    setGroupIds(on ? [...groupIds, id] : groupIds.filter((held) => held !== id));

  return (
    <Dialog
      open={open}
      onOpenChange={close}
      busy={create.isPending}
      title="New project"
      description="A project is the workspace its agents work in."
      footer={
        <>
          {failure === null ? null : (
            <span role="alert" className="mr-auto text-small text-crit">
              {failure}
            </span>
          )}
          <Button variant="secondary" disabled={create.isPending} onClick={() => close(false)}>
            Cancel
          </Button>
          <Button type="submit" form={formId} disabled={create.isPending}>
            {create.isPending ? 'Creating…' : 'Create'}
          </Button>
        </>
      }
    >
      <form id={formId} noValidate onSubmit={submit} className="grid gap-3">
        <Field label="Name">
          {(id) => (
            <>
              <TextInput
                ref={nameRef}
                id={id}
                value={form.name}
                maxLength={120}
                autoComplete="off"
                spellCheck={false}
                aria-required="true"
                aria-invalid={shown('name') !== undefined}
                aria-describedby={`${id}-error`}
                onChange={(event) => edit({ name: event.target.value })}
                onBlur={() => leave('name')}
              />
              <FieldError id={`${id}-error`} message={shown('name')} />
            </>
          )}
        </Field>
        <div className="grid gap-[7px]">
          <span aria-hidden="true" className="text-label font-medium text-dim">
            Source
          </span>
          <SegmentedControl<ProjectSource>
            aria-label="Source"
            framed
            wide
            segments={[
              { value: 'github', label: 'GitHub' },
              { value: 'local', label: 'Local' },
            ]}
            value={form.source}
            onValueChange={(source) => edit({ source })}
          />
        </div>
        {form.source === 'github' ? (
          <Field label="Repository URL">
            {(id) => (
              <>
                <TextInput
                  ref={urlRef}
                  id={id}
                  type="url"
                  inputMode="url"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="https://github.com/owner/repo"
                  value={form.githubUrl}
                  aria-invalid={shown('githubUrl') !== undefined}
                  aria-describedby={`${id}-hint ${id}-error`}
                  onChange={(event) => edit({ githubUrl: event.target.value })}
                  onBlur={() => leave('githubUrl')}
                />
                <p id={`${id}-hint`} className={hint}>
                  The repository is cloned after you create the project.
                </p>
                <FieldError id={`${id}-error`} message={shown('githubUrl')} />
              </>
            )}
          </Field>
        ) : (
          <p className={hint}>An empty workspace with a git repository is created.</p>
        )}
        <Field label="Description" optional>
          {(id) => (
            <>
              <TextInput
                id={id}
                value={form.description}
                maxLength={255}
                autoComplete="off"
                aria-invalid={shown('description') !== undefined}
                aria-describedby={`${id}-hint ${id}-error`}
                onChange={(event) => edit({ description: event.target.value })}
                onBlur={() => leave('description')}
              />
              <p id={`${id}-hint`} className={hint}>
                One line. Agents read it when they list projects.
              </p>
              <FieldError id={`${id}-error`} message={shown('description')} />
            </>
          )}
        </Field>
        <AttachToAgents
          agentIds={agentIds}
          groupIds={groupIds}
          onAgentChange={toggleAgent}
          onGroupChange={toggleGroup}
        />
      </form>
    </Dialog>
  );
};
