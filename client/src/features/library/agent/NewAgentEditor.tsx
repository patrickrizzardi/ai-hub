import type { ReactElement } from 'react';

import { Button } from '@/components/ui/Button';
import { EditorFrame } from '@/components/ui/EditorFrame';
import { SaveState } from '@/components/ui/SaveState';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/Tabs';

import { useCreateAgent } from '../api/queries';
import type { AgentDraft, AgentEdit } from '../logic/agentDraft';
import {
  descriptionBody,
  isNewAgentDirty,
  newAgentDraft,
  parseMaxTurns,
} from '../logic/agentDraft';
import { useRoleOptions } from '../roles/useRoleOptions';
import { IdentityTab } from './IdentityTab';

interface NewAgentEditorProps {
  /** The unsaved new agent, kept by the page so switching away does not lose it. */
  readonly draft: AgentEdit | null;
  readonly onDraftChange: (draft: AgentEdit | null) => void;
  /** The agent was created: the page selects it. */
  readonly onCreated: (id: number) => void;
}

/**
 * A new agent, on the Identity tab only: name, description, roles, model, effort and definition.
 * Tools, rules, runbooks and projects need the saved agent, so they open once it exists. Nothing is
 * written until Create agent.
 */
export const NewAgentEditor = ({
  draft: stored,
  onDraftChange,
  onCreated,
}: NewAgentEditorProps): ReactElement => {
  const create = useCreateAgent();
  const { roles } = useRoleOptions();
  const draft = stored?.draft ?? newAgentDraft();
  const dirty = isNewAgentDirty(draft);
  const change = (next: AgentDraft): void =>
    onDraftChange(
      isNewAgentDirty(next) ? { base: newAgentDraft(), draft: next, dropped: [] } : null,
    );
  const knownRoles = new Set(roles.map((role) => role.id));
  // a new agent has no grants or lens to send; they are set on its Board tab once it exists
  const { boardGrants: _noGrants, verifierLens: _noLens, ...newAgent } = draft;
  const maxTurns = parseMaxTurns(draft.maxTurns);
  const onCreate = (): void => {
    if (!maxTurns.valid) {
      return;
    }
    create.mutate(
      {
        ...newAgent,
        description: descriptionBody(draft.description),
        maxTurns: maxTurns.value,
        // a role deleted while this draft was open is dropped rather than sent
        roleIds: draft.roleIds.filter((id) => knownRoles.has(id)),
      },
      {
        onSuccess: (row) => {
          onDraftChange(null);
          onCreated(row.id);
        },
      },
    );
  };
  const issues = create.error?.issues ?? [];
  const failure =
    issues.length > 0
      ? issues.map((issue) => `${issue.path}: ${issue.message}`).join(' · ')
      : (create.error?.message ?? '');

  return (
    <Tabs value="identity" className="h-full">
      <EditorFrame
        title="New agent"
        subtitle={draft.description.trim() || 'No description yet'}
        status={<SaveState status={create.isPending ? 'saving' : 'unsaved'} />}
        tabs={
          <TabsList aria-label="Agent settings">
            <TabsTrigger value="identity">Identity</TabsTrigger>
          </TabsList>
        }
        footNote={
          create.isError ? (
            <span role="alert" className="text-crit">
              {failure}
            </span>
          ) : (
            'Tools, rules, runbooks and projects can be set once the agent exists.'
          )
        }
        footActions={
          <>
            <Button
              variant="secondary"
              disabled={create.isPending || !dirty}
              onClick={() => onDraftChange(null)}
            >
              Discard
            </Button>
            <Button
              disabled={create.isPending || draft.name.trim() === '' || !maxTurns.valid}
              onClick={onCreate}
            >
              {create.isPending ? 'Creating…' : 'Create agent'}
            </Button>
          </>
        }
      >
        <TabsContent
          value="identity"
          className="flex min-h-0 flex-1 flex-col gap-4 data-[state=inactive]:hidden"
        >
          <IdentityTab draft={draft} definitionTokens={null} onDraftChange={change} />
        </TabsContent>
      </EditorFrame>
    </Tabs>
  );
};
