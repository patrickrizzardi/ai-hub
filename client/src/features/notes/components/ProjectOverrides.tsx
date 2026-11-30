import type { ReactElement } from 'react';
import { useEffect, useId, useRef, useState } from 'react';

import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import type { SelectOption } from '@/components/ui/Select';
import { Select } from '@/components/ui/Select';
import { TextInput } from '@/components/ui/TextInput';
import { describeFailure } from '@/lib/failure';

import type { Project } from '../../library/api/types';
import { useProjectBudget } from '../api/queries';
import type { BudgetRow } from '../api/types';
import {
  BUDGET_MAX,
  BUDGET_MIN,
  hasBudget,
  OFF_BUDGET,
  overridesOf,
  parseBudget,
} from '../logic/budget';
import type { Names } from '../logic/names';

type Editing = { readonly kind: 'edit'; readonly projectId: number } | { readonly kind: 'add' };

// the editor's first control, which takes focus when it opens: the project select when adding, else the switch
const FIRST_CONTROL = '[role=combobox]:not([disabled]), [role=radio][tabindex="0"]';

const grouped = (tokens: number): string => tokens.toLocaleString('en-US');

/**
 * One override's editor: a project (when adding), an On and Off switch (the pattern of the hub-wide
 * budget's editor on the Settings page; Off saves 0, no limit in that project) and a number of
 * tokens, checked here and again by the hub.
 */
const OverrideEditor = ({
  projects,
  fixedProjectId,
  initialTokens,
  busy,
  refusal,
  onSave,
  onCancel,
}: {
  /** The projects an override can still be added for; empty when editing one. */
  readonly projects: ReadonlyArray<Project>;
  readonly fixedProjectId: number | null;
  readonly initialTokens: string;
  readonly busy: boolean;
  readonly refusal: string | undefined;
  readonly onSave: (projectId: number, tokens: number) => void;
  readonly onCancel: () => void;
}): ReactElement => {
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  // the Edit or Add button that opened the editor has gone, so focus would be lost to the page
  useEffect(() => {
    form.current?.querySelector<HTMLElement>(FIRST_CONTROL)?.focus();
  }, []);
  const [projectId, setProjectId] = useState<number | null>(fixedProjectId);
  const [off, setOff] = useState(initialTokens === String(OFF_BUDGET));
  const [text, setText] = useState(initialTokens === String(OFF_BUDGET) ? '' : initialTokens);
  const [checked, setChecked] = useState(false);
  const parsed = parseBudget(text);
  const error = checked && !off && 'error' in parsed ? parsed.error : undefined;
  const options: Array<SelectOption> = projects.map((project) => ({
    value: String(project.id),
    label: project.name,
  }));
  const save = (): void => {
    setChecked(true);
    if (projectId === null) return;
    if (off) onSave(projectId, OFF_BUDGET);
    else if ('tokens' in parsed) onSave(projectId, parsed.tokens);
  };
  return (
    <form
      ref={form}
      noValidate
      className="grid gap-2 border-b border-line py-2.5"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <div className="flex flex-wrap items-center gap-2.5">
        {fixedProjectId === null ? (
          <div className="min-w-[200px]">
            <Select
              aria-label="Project for the override"
              options={options}
              value={projectId === null ? undefined : String(projectId)}
              placeholder="Choose a project"
              onValueChange={(value) => setProjectId(Number(value))}
            />
          </div>
        ) : null}
        <SegmentedControl
          framed
          aria-label="Override budget"
          segments={[
            { value: 'on', label: 'On' },
            { value: 'off', label: 'Off' },
          ]}
          value={off ? 'off' : 'on'}
          onValueChange={(next) => setOff(next === 'off')}
        />
        <label htmlFor={`${id}-tokens`} className="text-ui text-dim">
          Budget
        </label>
        <TextInput
          id={`${id}-tokens`}
          inputMode="numeric"
          value={text}
          disabled={off}
          onChange={(event) => setText(event.target.value)}
          aria-invalid={error !== undefined}
          aria-describedby={`${id}-hint`}
          className="w-[110px] text-right font-mono"
        />
        <span className="text-ui text-dim">tokens</span>
        <span className="flex-1" />
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" aria-disabled={busy}>
          {busy ? 'Saving…' : 'Save'}
        </Button>
      </div>
      <div id={`${id}-hint`} className="text-small text-dim">
        Allowed {grouped(BUDGET_MIN)} to {grouped(BUDGET_MAX)}. It replaces the hub-wide budget in
        that project only. Off saves 0, so no agent has an always-on budget there.
      </div>
      {error === undefined ? null : (
        <div role="alert" className="text-ui text-crit">
          {error}
        </div>
      )}
      {checked && projectId === null && (off || 'tokens' in parsed) ? (
        <div role="alert" className="text-ui text-crit">
          Choose a project.
        </div>
      ) : null}
      {refusal === undefined ? null : (
        <Banner tone="crit" role="alert">
          <b>Not saved.</b> {refusal}
        </Banner>
      )}
    </form>
  );
};

/**
 * The project overrides under the hub-wide budget (docs/mockups/notes.html). They are read off
 * the overview: a project whose budget comes from `project` has one. Edit and Add save through
 * PUT /notes/budget/projects/:projectId and Remove sends null, so the hub-wide budget applies there
 * again; the overview is read again after each, so this list is always the hub's.
 */
export const ProjectOverrides = ({
  rows,
  projects,
  names,
}: {
  readonly rows: ReadonlyArray<BudgetRow>;
  readonly projects: ReadonlyArray<Project>;
  readonly names: Names;
}): ReactElement => {
  const save = useProjectBudget();
  const [editing, setEditing] = useState<Editing | null>(null);
  const page = useRef<HTMLDivElement>(null);
  /** What opened the editor, so closing it gives focus back there: the button that opened it is unmounted while it is open. */
  const opener = useRef<string | null>(null);
  useEffect(() => {
    if (editing === null && opener.current !== null) {
      page.current
        ?.querySelector<HTMLElement>(`[data-opener="${opener.current}"]`)
        ?.focus();
      opener.current = null;
    }
  }, [editing]);
  const overrides = overridesOf(rows);
  const free = projects.filter(
    (project) => !overrides.some((override) => override.projectId === project.id),
  );
  const refusal = save.isError ? describeFailure(save.error).message : undefined;
  const send = (projectId: number, tokens: number | null): void => {
    save.mutate({ projectId, tokens }, { onSuccess: () => setEditing(null) });
  };
  return (
    <div ref={page}>
      <span className="mb-1.5 block text-label font-medium text-dim">Project overrides</span>
      <div className="border-t border-line">
        {overrides.length === 0 && editing?.kind !== 'add' ? (
          <p className="m-0 border-b border-line py-2.5 text-ui text-dim">
            No project has its own budget. Every project uses the hub-wide one.
          </p>
        ) : null}
        {overrides.map((override) => {
          const name = names.project(override.projectId);
          if (editing?.kind === 'edit' && editing.projectId === override.projectId) {
            return (
              <OverrideEditor
                key={override.projectId}
                projects={[]}
                fixedProjectId={override.projectId}
                initialTokens={String(override.tokens)}
                busy={save.isPending}
                refusal={refusal}
                onSave={send}
                onCancel={() => {
                  save.reset();
                  setEditing(null);
                }}
              />
            );
          }
          return (
            <div
              key={override.projectId}
              className="grid grid-cols-[minmax(0,1fr)_140px_auto] items-center gap-3 border-b border-line py-2 text-ui max-[640px]:grid-cols-[minmax(0,1fr)_100px_auto]"
            >
              <span>
                {name}{' '}
                <small className="text-label text-dim">
                  · replaces the hub-wide budget for sessions in {name}
                </small>
              </span>
              <span className="text-right font-mono">
                {hasBudget(override.tokens) ? (
                  <>
                    {grouped(override.tokens)} <small className="font-sans text-dim">tokens</small>
                  </>
                ) : (
                  'Off'
                )}
              </span>
              <span className="flex gap-2.5">
                <button
                  type="button"
                  aria-label={`Edit the ${name} override`}
                  data-opener={`edit-${override.projectId}`}
                  className="cursor-pointer border-0 bg-transparent p-0 text-ui text-acc hover:text-acc-2"
                  onClick={() => {
                    save.reset();
                    opener.current = `edit-${override.projectId}`;
                    setEditing({ kind: 'edit', projectId: override.projectId });
                  }}
                >
                  Edit
                </button>
                <button
                  type="button"
                  aria-label={`Remove the ${name} override`}
                  aria-disabled={save.isPending}
                  className="cursor-pointer border-0 bg-transparent p-0 text-ui text-acc hover:text-acc-2"
                  onClick={() => {
                    if (!save.isPending) {
                      save.reset();
                      send(override.projectId, null);
                    }
                  }}
                >
                  Remove
                </button>
              </span>
            </div>
          );
        })}
        {editing?.kind === 'add' ? (
          <OverrideEditor
            projects={free}
            fixedProjectId={null}
            initialTokens=""
            busy={save.isPending}
            refusal={refusal}
            onSave={send}
            onCancel={() => {
              save.reset();
              setEditing(null);
            }}
          />
        ) : null}
      </div>
      {editing === null && refusal !== undefined ? (
        <div className="mt-2">
          <Banner tone="crit" role="alert">
            <b>Not removed.</b> {refusal}
          </Banner>
        </div>
      ) : null}
      {editing?.kind === 'add' || free.length === 0 ? null : (
        <button
          type="button"
          data-opener="add"
          className="mt-2 inline-flex cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 text-ui text-acc hover:text-acc-2"
          onClick={() => {
            save.reset();
            opener.current = 'add';
            setEditing({ kind: 'add' });
          }}
        >
          <Icon name="plus" size={13} />
          Add a project override
        </button>
      )}
    </div>
  );
};
