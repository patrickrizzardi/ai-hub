import type { ReactElement } from 'react';
import { useState } from 'react';

import { Button } from '@/components/ui/Button';
import { Field } from '@/components/ui/Field';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { TextArea } from '@/components/ui/TextArea';
import { TextInput } from '@/components/ui/TextInput';
import { formatTokens } from '@/lib/tokens';
import { claudeEffort, claudeModel } from '@shared/validation/Claude';

import type { AgentDraft, Effort, Model } from '../logic/agentDraft';
import { setMember } from '../logic/agentDraft';
import { RolePicker } from '../roles/RolePicker';
import { useRoleOptions } from '../roles/useRoleOptions';

const models = Object.values(claudeModel);
const efforts = Object.values(claudeEffort);

/**
 * Who the agent is: its name, its description, its roles, its default model and effort, and its definition. The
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
