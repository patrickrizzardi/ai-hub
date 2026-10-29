import type { ReactElement } from 'react';

import { DenseRow } from '@/components/ui/DenseRow';
import { InlineNotice } from '@/components/ui/InlineNotice';
import { Spinner } from '@/components/ui/Spinner';
import { formatTokens } from '@/lib/tokens';

import type { ItemAgent, Rule, Runbook } from '../api/types';
import { useAgents, useBulkSave, useItemAgents } from '../api/queries';
import { byName } from '../logic/libraryLists';
import { NameCell } from '../components/ListParts';
import { PanelFigure, PanelSection } from '../components/PanelFigure';

const costNotes: Record<Rule['trigger']['by'], string> = {
  ALWAYS: 'on every turn of every agent using it',
  GLOB: 'only when a matching file is touched',
  RELEVANCE: 'only when picked as relevant',
};

/*
 * Who gets an item, and why, is what the server answers (GET /rules/:id/agents and
 * /runbooks/:id/agents): by hand, or through a shared role the agent has not excluded. The client
 * never works it out from roles itself, so the panel, the sidebar's count and the agent's own
 * tabs cannot disagree.
 */

/** How an agent gets the item, in a few words: "by hand", "via qa", or both. */
const sourceOf = (entry: ItemAgent): string =>
  [...(entry.byHand ? ['by hand'] : []), ...entry.viaRoles.map((role) => `via ${role.name}`)].join(
    ' · ',
  );

const Source = ({ entry }: { readonly entry: ItemAgent | undefined }): ReactElement | null =>
  entry === undefined ? null : (
    <span className="flex-none truncate text-label text-faint">{sourceOf(entry)}</span>
  );

/**
 * A rule's side panel: what it costs, and every agent with a box for whether it gets the rule.
 * A tick saves at once for that one agent through the bulk endpoint, the same change the agent's
 * own Rules tab makes: attach by hand, or untick to detach (excluding it where a role brings it).
 */
export const RuleSide = ({ rule }: { readonly rule: Rule }): ReactElement => {
  const agents = useAgents();
  const users = useItemAgents('rule', rule.id);
  const bulk = useBulkSave();
  const using = new Map((users.data ?? []).map((entry) => [entry.id, entry]));
  const attach = (agentId: number, on: boolean): void =>
    bulk.mutate({
      agentIds: [agentId],
      changes: { rules: on ? { add: [rule.id], remove: [] } : { add: [], remove: [rule.id] } },
    });
  return (
    <>
      <PanelFigure
        heading="Token cost"
        figure={formatTokens(rule.contentTokens)}
        note={costNotes[rule.trigger.by]}
      />
      <PanelSection heading={`Used by · ${using.size} agent${using.size === 1 ? '' : 's'}`}>
        {agents.isPending || users.isPending ? (
          <Spinner size={14} label="Loading its agents" />
        ) : null}
        <div role="table" aria-label="Agents using this rule" className="grid">
          {byName(agents.data ?? []).map((agent) => (
            <DenseRow
              key={agent.id}
              columns="16px minmax(0,1fr)"
              checked={using.has(agent.id)}
              checkboxDisabled={bulk.isPending}
              checkboxLabel={`${using.has(agent.id) ? 'Detach from' : 'Attach to'} ${agent.name}`}
              onCheckedChange={(on) => attach(agent.id, on)}
            >
              <NameCell
                name={agent.name}
                on={using.has(agent.id)}
                notes={<Source entry={using.get(agent.id)} />}
              />
            </DenseRow>
          ))}
        </div>
        {bulk.isError ? (
          <InlineNotice tone="warn">{bulk.error.message}</InlineNotice>
        ) : (
          <InlineNotice>Tick an agent to attach this rule to it.</InlineNotice>
        )}
      </PanelSection>
    </>
  );
};

/** A runbook's side panel: the agents that get it. */
export const RunbookSide = ({ runbook }: { readonly runbook: Runbook }): ReactElement => {
  const users = useItemAgents('runbook', runbook.id);
  const entries = users.data ?? [];
  return (
    <PanelSection heading="Used by">
      {users.isPending ? (
        <Spinner size={14} label="Loading its agents" />
      ) : (
        <span className="text-label leading-normal text-dim">
          {entries.length === 0
            ? 'No agents yet'
            : entries.map((entry) => `${entry.name} (${sourceOf(entry)})`).join(', ')}
        </span>
      )}
    </PanelSection>
  );
};
