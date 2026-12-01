import { JOB_BRIEF_MAX, JOB_NAME_MAX } from '@shared/validation/Scheduler';
import type { ReactElement, Ref } from 'react';

import { Field } from '@/components/ui/Field';
import type { SelectOption } from '@/components/ui/Select';
import { Select } from '@/components/ui/Select';
import { TextArea } from '@/components/ui/TextArea';
import { TextInput } from '@/components/ui/TextInput';
import { useAgents, useProjects } from '../../library/api/queries';
import type { JobDraft } from '../logic/draft';
import { NO_PROJECT } from '../logic/draft';

/**
 * The job's name, agent, project and brief (docs/mockups frame 8). The projects offered are the
 * ones the chosen agent is attached to, since the hub refuses any other; changing the agent drops
 * a project it is not attached to.
 */
export const JobFields = ({
  draft,
  onChange,
  nameRef,
  focusName,
}: {
  readonly draft: JobDraft;
  readonly onChange: (changed: Partial<JobDraft>) => void;
  /** The name field, so the editor can put focus back in it. */
  readonly nameRef: Ref<HTMLInputElement>;
  /** A new job opens with focus on its name, so typing starts at once. */
  readonly focusName: boolean;
}): ReactElement => {
  const agents = useAgents().data ?? [];
  const projects = useProjects().data ?? [];
  const attachedTo = (agentId: string): Set<number> =>
    new Set(agents.find((agent) => String(agent.id) === agentId)?.projectIds);
  const attached = attachedTo(draft.agentId);
  const agentOptions: ReadonlyArray<SelectOption> = [...agents]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((agent) => ({ value: String(agent.id), label: agent.name }));
  const projectOptions: ReadonlyArray<SelectOption> = [
    { value: NO_PROJECT, label: 'No project' },
    ...projects
      .filter((project) => attached.has(project.id))
      .map((project) => ({ value: String(project.id), label: project.name })),
  ];
  const pickAgent = (agentId: string): void => {
    const keepsProject =
      draft.projectId === NO_PROJECT || attachedTo(agentId).has(Number(draft.projectId));
    onChange({ agentId, ...(keepsProject ? {} : { projectId: NO_PROJECT }) });
  };
  return (
    <>
      <div className="grid grid-cols-2 gap-3.5 max-[760px]:grid-cols-1">
        <Field label="Name">
          {(id) => (
            <TextInput
              id={id}
              ref={nameRef}
              autoFocus={focusName}
              value={draft.name}
              maxLength={JOB_NAME_MAX}
              placeholder="Dependency audit"
              onChange={(event) => onChange({ name: event.target.value })}
            />
          )}
        </Field>
        <span className="max-[760px]:hidden" />
        <Field label="Agent">
          {(id) => (
            <Select
              id={id}
              options={agentOptions}
              value={draft.agentId === '' ? undefined : draft.agentId}
              placeholder="Select an agent"
              onValueChange={pickAgent}
            />
          )}
        </Field>
        <Field label="Project">
          {(id) => (
            <Select
              id={id}
              options={projectOptions}
              value={draft.projectId}
              onValueChange={(projectId) => onChange({ projectId })}
            />
          )}
        </Field>
      </div>
      <Field label="Brief">
        {(id) => (
          <div className="grid gap-1.5">
            <TextArea
              id={id}
              prose
              minHeight={120}
              value={draft.brief}
              maxLength={JOB_BRIEF_MAX}
              placeholder="What the agent should do each run"
              onChange={(event) => onChange({ brief: event.target.value })}
            />
            <p className="m-0 text-meta leading-normal text-dim">
              The agent gets this word for word each run, with the time of its last run.
            </p>
          </div>
        )}
      </Field>
    </>
  );
};
