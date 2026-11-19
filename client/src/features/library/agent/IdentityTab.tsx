import type { ReactElement } from 'react';
import { useState } from 'react';

import { Button } from '@/components/ui/Button';
import { Field } from '@/components/ui/Field';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { TextArea } from '@/components/ui/TextArea';
import { TextInput } from '@/components/ui/TextInput';
import { formatTokens } from '@/lib/tokens';
import { DEFAULT_MAX_TURNS, MAX_TURNS_MAX, MAX_TURNS_MIN } from '@shared/validation/Agent';
import { claudeEffort, claudeModel } from '@shared/validation/Claude';

import type { AgentDraft, Effort, Model } from '../logic/agentDraft';
import { maxTurnsProblem, setMember } from '../logic/agentDraft';
import { RolePicker } from '../roles/RolePicker';
import { useRoleOptions } from '../roles/useRoleOptions';

const models = Object.values(claudeModel);
const efforts = Object.values(claudeEffort);

/** The mockup's alert icon, in front of the Max turns error and the save bar note. */
export const AlertIcon = (): ReactElement => (
  <svg
    aria-hidden="true"
    viewBox="0 0 16 16"
    width={13}
    height={13}
    fill="none"
    stroke="currentColor"
    strokeWidth={1.8}
    strokeLinecap="round"
    className="mt-0.5 flex-none"
  >
    <circle cx="8" cy="8" r="6.5" />
    <path d="M8 4.8v3.6M8 11.1v.1" />
  </svg>
);

/**
 * Who the agent is: its name, its description, its roles, its default model and effort, its max turns, and its definition. The
 * definition box takes the rest of the tab; Expand folds the other fields away to give it more.
 */
export const IdentityTab = ({
  draft,
  definitionTokens,
  onDraftChange,
}: {
  readonly draft: AgentDraft;
  readonly definitionTokens: number | null;
  readonly onDraftChange: (draft: AgentDraft) => void;
}): ReactElement => {
  const [expanded, setExpanded] = useState(false);
  // the Max turns error shows once the box loses focus, and clears as soon as the value is valid
  const [turnsChecked, setTurnsChecked] = useState(false);
  const turnsError = turnsChecked ? maxTurnsProblem(draft.maxTurns) : null;
  const { roles, usage } = useRoleOptions();
  return (
    <>
      {expanded ? null : (
        <div className="grid gap-4">
          <Field label="Name">
            {(id) => (
              <TextInput
                id={id}
                value={draft.name}
                onChange={(event) => onDraftChange({ ...draft, name: event.target.value })}
              />
            )}
          </Field>
          <Field
            label="Description"
            asideBelowOnPhone
            aside={
              <span className="text-meta font-normal">what this agent is for, in one line</span>
            }
          >
            {(id) => (
              <TextArea
                id={id}
                prose
                minHeight={64}
                maxHeight={200}
                value={draft.description}
                onChange={(event) => onDraftChange({ ...draft, description: event.target.value })}
              />
            )}
          </Field>
          <Field
            label="Roles"
            asideBelowOnPhone
            labelTip="Rules and runbooks with any of these roles attach to this agent automatically, including ones given the role later."
            aside={
              <span className="text-meta font-normal">
                pull in every rule and runbook with the same role
              </span>
            }
          >
            {(id) => (
              <RolePicker
                id={id}
                aria-label="Roles"
                roles={roles}
                usage={usage}
                selectedIds={draft.roleIds}
                onPick={(roleId) =>
                  onDraftChange({ ...draft, roleIds: setMember(draft.roleIds, roleId, true) })
                }
                onRemove={(roleId) =>
                  onDraftChange({ ...draft, roleIds: setMember(draft.roleIds, roleId, false) })
                }
              />
            )}
          </Field>
          <Field label="Default model">
            {() => (
              <SegmentedControl<Model>
                aria-label="Default model"
                segments={models.map((model) => ({ value: model, label: model }))}
                value={draft.defaultModel}
                onValueChange={(defaultModel) => onDraftChange({ ...draft, defaultModel })}
              />
            )}
          </Field>
          <Field label="Effort">
            {() => (
              <SegmentedControl<Effort>
                aria-label="Effort"
                segments={efforts.map((effort) => ({ value: effort, label: effort }))}
                value={draft.defaultEffort}
                onValueChange={(defaultEffort) => onDraftChange({ ...draft, defaultEffort })}
              />
            )}
          </Field>
          <Field
            label="Max turns"
            asideBelowOnPhone
            aside={
              <span className="text-meta font-normal">
                how many turns one run may take before the hub stops it
              </span>
            }
          >
            {(id) => (
              <div className="grid gap-[7px]">
                <div className="flex items-center gap-2.5">
                  <TextInput
                    id={id}
                    inputMode="numeric"
                    autoComplete="off"
                    spellCheck={false}
                    value={draft.maxTurns}
                    aria-invalid={turnsError === null ? undefined : true}
                    aria-describedby={turnsError === null ? `${id}-help` : `${id}-error ${id}-help`}
                    onChange={(event) => {
                      if (maxTurnsProblem(event.target.value) === null) {
                        setTurnsChecked(false);
                      }
                      onDraftChange({ ...draft, maxTurns: event.target.value });
                    }}
                    onBlur={() => setTurnsChecked(true)}
                    className="w-24! px-2.5! py-2! font-mono text-ui! leading-[1.2]! max-sm:h-11 max-sm:w-[120px]! max-sm:px-3! max-sm:py-0! max-sm:text-[16px]!"
                  />
                  <span className="text-label text-dim">turns</span>
                </div>
                {turnsError === null ? (
                  <p
                    id={`${id}-help`}
                    className="m-0 max-w-[62ch] text-label leading-normal text-[color:var(--color-prose)]"
                  >
                    A whole number from {MAX_TURNS_MIN} to {MAX_TURNS_MAX}. Empty: the hub default,{' '}
                    {DEFAULT_MAX_TURNS}.
                  </p>
                ) : (
                  <p
                    id={`${id}-error`}
                    role="alert"
                    className="m-0 flex max-w-[62ch] items-start gap-1.5 text-label leading-normal text-crit"
                  >
                    <AlertIcon />
                    {turnsError}
                  </p>
                )}
              </div>
            )}
          </Field>
        </div>
      )}
      <div className="flex min-h-0 flex-1 flex-col gap-[7px]">
        <div className="flex items-center gap-2.5 text-label leading-none font-medium text-dim">
          <label htmlFor="agent-definition">Definition</label>
          <span className="font-mono text-meta font-normal">
            {formatTokens(definitionTokens)} tokens
          </span>
          <Button
            variant="ghost"
            size="sm"
            className="ml-auto"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? 'Collapse' : 'Expand'}
          </Button>
        </div>
        <TextArea
          id="agent-definition"
          fill
          value={draft.definition}
          onChange={(event) => onDraftChange({ ...draft, definition: event.target.value })}
        />
      </div>
    </>
  );
};
