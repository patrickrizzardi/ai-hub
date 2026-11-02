import type { ReactElement } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';

import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { describeFailure } from '@/lib/failure';

import type { Agent, Project } from '../../library/api/types';
import { boardKeys } from '../api/cache';
import { useCreateTask } from '../api/queries';
import { statusLabels } from '../logic/model';
import { LabelledField, SelectField, TextField } from './Controls';

type StartStatus = 'backlog' | 'queued';

interface NewCardProps {
  readonly status: StartStatus;
  readonly agents: ReadonlyArray<Agent>;
  readonly projects: ReadonlyArray<Project>;
  /** The project a new card gets on a project board; null on the global board, which asks. */
  readonly projectId: number | null;
  /** The global board lets the user pick the project of the new card. */
  readonly pickProject: boolean;
  readonly onCreated: (id: number) => void;
  readonly onClose: () => void;
}

interface NewCardForm {
  readonly title: string;
  readonly setTitle: (title: string) => void;
  readonly agentId: string;
  readonly setAgentId: (id: string) => void;
  readonly project: string;
  readonly setProject: (id: string) => void;
  readonly error: string | null;
  readonly busy: boolean;
  /** Creates the card; the title is required. */
  readonly add: (status: StartStatus) => void;
}

const useNewCard = ({
  projects,
  projectId,
  onCreated,
}: Pick<NewCardProps, 'projects' | 'projectId' | 'onCreated'>): NewCardForm => {
  const create = useCreateTask();
  const client = useQueryClient();
  const [title, setTitle] = useState('');
  const [agentId, setAgentId] = useState('');
  const [project, setProject] = useState(String(projectId ?? projects[0]?.id ?? ''));
  const [error, setError] = useState<string | null>(null);
  // Enter can fire again before the first answer has re-rendered `isPending`, so a ref guards it
  const sending = useRef(false);
  const add = (status: StartStatus): void => {
    if (sending.current) {
      return;
    }
    if (title.trim() === '') {
      setError('A card needs a title.');
      return;
    }
    sending.current = true;
    create
      .mutateAsync({
        title: title.trim(),
        status,
        projectId: project === '' ? null : Number(project),
        ...(agentId === '' ? {} : { assignedAgentId: Number(agentId) }),
      })
      .then((row) => {
        setTitle('');
        setError(null);
        onCreated(row.id);
      })
      .catch(async (failure: unknown) => {
        const described = describeFailure(failure);
        if (described.unconfirmed) {
          // the card may exist: read the board again, and offer no retry until that read is back
          await client.invalidateQueries({ queryKey: boardKeys.boards });
        }
        setError(
          described.unconfirmed
            ? `${described.message} The board has been read again; look for the card there.`
            : described.message,
        );
      })
      .finally(() => {
        sending.current = false;
      });
  };
  return {
    title,
    setTitle: (next) => {
      setTitle(next);
      setError(null);
    },
    agentId,
    setAgentId,
    project,
    setProject,
    error,
    busy: create.isPending,
    add,
  };
};

const AgentOptions = ({ agents }: { readonly agents: ReadonlyArray<Agent> }): ReactElement => (
  <>
    <option value="">Unassigned</option>
    {agents.map((agent) => (
      <option key={agent.id} value={agent.id}>
        {agent.name}
      </option>
    ))}
  </>
);

const ProjectOptions = ({
  projects,
}: {
  readonly projects: ReadonlyArray<Project>;
}): ReactElement => (
  <>
    {projects.map((project) => (
      <option key={project.id} value={project.id}>
        {project.name}
      </option>
    ))}
    <option value="">No project</option>
  </>
);

/** The composer at the top of a column: a title, an optional agent, then Enter. The new card opens in the panel. */
export const InlineComposer = (props: NewCardProps): ReactElement => {
  const form = useNewCard(props);
  const { status, agents, projects, pickProject, onClose } = props;
  return (
    <div
      role="group"
      aria-label={`New card in ${statusLabels[status]}`}
      className="grid gap-[7px] rounded-control bg-surface p-2 shadow-[inset_0_0_0_1px_var(--color-acc)]"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          onClose();
        }
      }}
    >
      <TextField
        aria-label="Card title"
        autoFocus
        value={form.title}
        onChange={(event) => form.setTitle(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            form.add(status);
          }
        }}
      />
      <div className="flex items-center gap-1.5">
        <SelectField
          aria-label="Assigned agent"
          value={form.agentId}
          onChange={(event) => form.setAgentId(event.target.value)}
        >
          <AgentOptions agents={agents} />
        </SelectField>
        {pickProject ? (
          <SelectField
            aria-label="Project"
            value={form.project}
            onChange={(event) => form.setProject(event.target.value)}
          >
            <ProjectOptions projects={projects} />
          </SelectField>
        ) : null}
      </div>
      {form.error === null ? null : (
        <span role="alert" className="text-meta text-crit">
          {form.error}
        </span>
      )}
      <div className="flex items-center justify-end gap-2">
        <span className="mr-auto text-micro text-faint">Enter adds it, Esc closes</span>
        <Button size="sm" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button size="sm" disabled={form.busy} onClick={() => form.add(status)}>
          Add
        </Button>
      </div>
    </div>
  );
};

/** The phone's New card sheet: the same fields, larger, with the column the card starts in. */
export const NewCardSheet = (props: Omit<NewCardProps, 'status'>): ReactElement => {
  const form = useNewCard(props);
  const [status, setStatus] = useState<StartStatus>('backlog');
  const { agents, projects, pickProject, onClose } = props;
  return (
    <div className="grid content-start gap-3.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[15px] font-semibold text-fg">New card</span>
        <button
          type="button"
          aria-label="Close"
          onClick={onClose}
          className="grid place-items-center rounded-control p-1 text-faint hover:text-fg"
        >
          <Icon name="close" size={14} />
        </button>
      </div>
      <LabelledField label="Title">
        <TextField
          autoFocus
          value={form.title}
          onChange={(event) => form.setTitle(event.target.value)}
          className="p-2.5 text-[15px]"
        />
      </LabelledField>
      <div className="grid gap-[5px] text-meta text-faint">
        Starts in
        <SegmentedControl
          aria-label="Starts in"
          value={status}
          onValueChange={setStatus}
          segments={[
            { value: 'backlog', label: 'Backlog' },
            { value: 'queued', label: 'Queued' },
          ]}
        />
      </div>
      <LabelledField label="Assigned">
        <SelectField value={form.agentId} onChange={(event) => form.setAgentId(event.target.value)}>
          <AgentOptions agents={agents} />
        </SelectField>
      </LabelledField>
      {pickProject ? (
        <LabelledField label="Project">
          <SelectField
            value={form.project}
            onChange={(event) => form.setProject(event.target.value)}
          >
            <ProjectOptions projects={projects} />
          </SelectField>
        </LabelledField>
      ) : null}
      {form.error === null ? null : (
        <span role="alert" className="text-meta text-crit">
          {form.error}
        </span>
      )}
      <Button disabled={form.busy} className="p-[11px] text-body" onClick={() => form.add(status)}>
        Add card
      </Button>
      <span className="text-meta text-faint">
        Everything else is set on the card once it exists.
      </span>
    </div>
  );
};
