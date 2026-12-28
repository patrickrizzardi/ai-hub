import type { UseQueryResult } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { useState } from 'react';

import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { InlineNotice } from '@/components/ui/InlineNotice';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { Spinner } from '@/components/ui/Spinner';
import { Tooltip } from '@/components/ui/Tooltip';

import type { ApiError } from '../../library/api/http';
import { useAgents } from '../../library/api/queries';
import type { Agent } from '../../library/api/types';
import { AgentsInLibraryLink } from '../../library/components/AgentsInLibraryLink';
import type { SessionView } from '../api/types';
import { agentSegment } from './agentSegment';

interface RebindAgentDialogProps {
  readonly session: SessionView;
  readonly onRebind: (agentId: number) => Promise<unknown>;
  readonly pending: boolean;
  readonly error: ApiError | null;
  readonly onClose: () => void;
}

const AgentChoice = ({
  agents,
  offered,
  pickedId,
  onPick,
}: {
  readonly agents: UseQueryResult<Array<Agent>, ApiError>;
  readonly offered: ReadonlyArray<Agent>;
  readonly pickedId: string;
  readonly onPick: (agentId: string) => void;
}): ReactElement => {
  if (agents.error !== null) {
    return (
      <InlineNotice tone="warn" boxed>
        {agents.error.message}
      </InlineNotice>
    );
  }
  if (!agents.isSuccess) {
    return <Spinner label="Loading the agents" />;
  }
  if (offered.length === 0) {
    return (
      <EmptyState
        title="No agent can work in this session's project"
        description="Attach an agent to the project in the Library, on the agent's Projects tab, then bring the session back."
        action={<AgentsInLibraryLink />}
      />
    );
  }
  return (
    <SegmentedControl
      look="cards"
      aria-label="Agent"
      value={pickedId}
      onValueChange={onPick}
      segments={offered.map((candidate) =>
        agentSegment(
          candidate,
          `Gives this session to ${candidate.name}. Its next message runs with ${candidate.name}'s definition, rules and tools, on the conversation so far.`,
        ),
      )}
    />
  );
};

export const RebindAgentDialog = ({
  session,
  onRebind,
  pending,
  error,
  onClose,
}: RebindAgentDialogProps): ReactElement => {
  const agents = useAgents();
  const [pickedId, setPickedId] = useState('');
  const offered = (agents.data ?? []).filter(
    (candidate) => session.projectId === null || candidate.projectIds.includes(session.projectId),
  );
  const picked = offered.find((candidate) => String(candidate.id) === pickedId);

  let blocked: string | null = null;
  if (picked === undefined) {
    blocked = 'Choose an agent first.';
  } else if (pending) {
    blocked = 'Bringing the session back…';
  }

  const submit = (): void => {
    if (blocked === null && picked !== undefined) {
      onRebind(picked.id).then(onClose, () => undefined);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
      title="Choose a new agent"
      description="The agent that ran this session was deleted. The agent you choose carries on from the conversation so far."
      footer={
        <>
          <Tooltip content="Closes this and leaves the session retired.">
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
          </Tooltip>
          <Tooltip
            content={
              blocked ?? `Gives the session to ${picked?.name ?? 'the agent'} and brings it back.`
            }
          >
            <Button
              onClick={submit}
              {...(blocked === null ? {} : { 'aria-disabled': true, className: 'opacity-40' })}
            >
              Bring back
            </Button>
          </Tooltip>
        </>
      }
      notice={
        error === null ? undefined : (
          <InlineNotice tone="warn" boxed>
            {error.message}
          </InlineNotice>
        )
      }
    >
      <AgentChoice agents={agents} offered={offered} pickedId={pickedId} onPick={setPickedId} />
    </Dialog>
  );
};
