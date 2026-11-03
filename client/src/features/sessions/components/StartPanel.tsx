import type { ReactElement } from 'react';
import { useState } from 'react';

import { Badge } from '@/components/ui/Badge';
import { Composer } from '@/components/ui/Composer';
import { EmptyState } from '@/components/ui/EmptyState';
import { Field } from '@/components/ui/Field';
import { InlineNotice } from '@/components/ui/InlineNotice';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { Select } from '@/components/ui/Select';
import { Spinner } from '@/components/ui/Spinner';
import { Tooltip } from '@/components/ui/Tooltip';

import { useAgents, useProjects } from '../../library/api/queries';
import type { Agent } from '../../library/api/types';
import { AgentsInLibraryLink } from '../../library/components/AgentsInLibraryLink';
import type { StartInput } from '../api/useSessionSocket';
import {
  defaultProject,
  missingForStart,
  NO_PROJECT,
  projectIdOf,
  projectOptions,
  projectsFor,
} from '../logic/startSession';
import type { ProjectChoice } from '../logic/startSession';
import type { StartState } from '../useSessionActions';

interface StartPanelProps {
  /** Where the last send stands: in flight, or refused with a reason. */
  readonly starting: StartState;
  /** What the session open before this panel worked in, which an agent with several projects starts on. */
  readonly lastOpened: ProjectChoice;
  readonly onStart: (input: StartInput) => void;
  /**
   * Starts in this project only, as the Projects page's lead chat does: the agents offered are the
   * ones attached to it, and the project is not asked.
   */
  readonly projectId?: number;
}

/** An agent's tile: name, what it does, and the model and effort it starts with. */
const agentSegment = (agent: Agent): { value: string; label: ReactElement; tip: string } => ({
  value: String(agent.id),
  tip: `Starts a session of ${agent.name}, with its own definition, rules and tools. Its model and effort are its own.`,
  label: (
    <>
      <b className="text-row font-medium">{agent.name}</b>
      {agent.description === null ? null : (
        <span className="text-small leading-[1.35] font-normal text-dim">{agent.description}</span>
      )}
      <span className="flex flex-wrap gap-1">
        <Badge size="sm" mono>
          {agent.defaultModel}
        </Badge>
        <Badge size="sm" mono>
          effort {agent.defaultEffort}
        </Badge>
      </span>
    </>
  ),
});

/** The agent's own model and effort, as chips that explain themselves and cannot be changed here. */
const AgentTips = ({ agent }: { readonly agent: Agent }): ReactElement => (
  <>
    <Tooltip content="The agent's own model. Change it on the agent in the Library.">
      <Badge tabIndex={0}>{agent.defaultModel}</Badge>
    </Tooltip>
    <Tooltip content="The agent's own effort. Change it on the agent in the Library.">
      <Badge tabIndex={0}>effort {agent.defaultEffort}</Badge>
    </Tooltip>
  </>
);

/**
 * What the Sessions page shows in place of a conversation while a new session is being drafted:
 * pick the agent, the project it works in, and write its first message. Nothing is sent until
 * Start, and Start says what is still missing until all three are set. The panel keeps its own
 * choices, so a refused start leaves them as they were, and leaving the draft drops them. With a
 * `projectId` the project is fixed and only the agents attached to it are offered.
 */
export const StartPanel = ({
  starting,
  lastOpened,
  onStart,
  projectId: fixedProject,
}: StartPanelProps): ReactElement => {
  const agents = useAgents();
  const projects = useProjects();
  const [agentId, setAgentId] = useState('');
  const [project, setProject] = useState('');
  const [text, setText] = useState('');

  if (!agents.isSuccess || !projects.isSuccess) {
    const failed = agents.error ?? projects.error;
    return failed === null ? (
      <Spinner className="m-auto" label="Loading the agents" />
    ) : (
      <EmptyState
        className="h-full"
        title="A session cannot be started yet"
        description={`The agents and projects could not be loaded: ${failed.message}`}
      />
    );
  }

  const offered =
    fixedProject === undefined
      ? agents.data
      : agents.data.filter((candidate) => candidate.projectIds.includes(fixedProject));
  // the Sessions page offers every agent, so its picker stays (empty while there are none)
  if (fixedProject !== undefined && offered.length === 0) {
    const name = projects.data.find(({ id }) => id === fixedProject)?.name ?? 'this project';
    return (
      <EmptyState
        className="h-full"
        title={`No agent works in ${name} yet`}
        description={`A session here runs one of the agents attached to ${name}. Attach one in the Library, on the agent's Projects tab, then start it here.`}
        action={<AgentsInLibraryLink />}
      />
    );
  }
  const agent = offered.find((candidate) => String(candidate.id) === agentId);
  const available = projectsFor(agent, projects.data);
  // a project that is no longer among the agent's (the library refetched) counts as not chosen
  let chosen =
    project === NO_PROJECT || available.some(({ id }) => String(id) === project) ? project : '';
  if (fixedProject !== undefined) {
    chosen = available.some(({ id }) => id === fixedProject) ? String(fixedProject) : '';
  }
  const projectId = projectIdOf(chosen);
  const missing = missingForStart({ agent, projectId, text });
  let blocked = missing;
  if (starting.pending) {
    blocked = 'Starting the session…';
  }
  const pick = (id: string): void => {
    const picked = offered.find((candidate) => String(candidate.id) === id);
    setAgentId(id);
    setProject(defaultProject(projectsFor(picked, projects.data), lastOpened));
  };
  const start = (): void => {
    if (agent !== undefined && projectId !== undefined) {
      onStart({
        agentId: agent.id,
        text,
        ...(projectId === NO_PROJECT ? {} : { projectId }),
      });
    }
  };

  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <div className="mx-auto grid w-full max-w-[640px] gap-[18px] px-6 py-10">
        <div className="grid gap-[7px]">
          <Tooltip content="The agent that runs this session, with its own definition, rules and tools.">
            <span tabIndex={0} className="w-fit cursor-help text-label font-medium text-dim">
              Agent
            </span>
          </Tooltip>
          <SegmentedControl
            look="cards"
            aria-label="Agent"
            value={agentId}
            onValueChange={pick}
            segments={offered.map((candidate) => agentSegment(candidate))}
          />
        </div>
        {fixedProject === undefined ? (
          <Field
            label="Project"
            labelTip="The project the agent works in. No project: the agent works on no repo itself and picks a project each time it dispatches an agent."
          >
            {(controlId) => (
              <Select
                id={controlId}
                options={projectOptions(available)}
                value={chosen}
                onValueChange={setProject}
                disabled={agent === undefined}
                placeholder={agent === undefined ? 'Pick an agent first' : 'Pick a project'}
              />
            )}
          </Field>
        ) : null}
        <div className="grid gap-[7px]">
          <span aria-hidden className="text-label font-medium text-dim">
            First message
          </span>
          <Composer
            variant="panel"
            label="First message"
            placeholder={
              agent === undefined
                ? 'Pick an agent, then write what it should start on.'
                : `What should ${agent.name} start on?`
            }
            value={text}
            onValueChange={setText}
            onSend={start}
            chips={agent === undefined ? undefined : <AgentTips agent={agent} />}
            sendLabel="Start session"
            hintVerb="start"
            sendTip="Starts the session and sends this message. The session then opens here like any other."
            blockedReason={blocked}
          />
          {starting.problem === null ? null : (
            <InlineNotice tone="warn" boxed>
              {starting.problem}
            </InlineNotice>
          )}
        </div>
      </div>
    </div>
  );
};
