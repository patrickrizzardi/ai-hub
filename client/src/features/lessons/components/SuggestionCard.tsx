import type { HubSuggestionView } from '@shared/validation/HubSuggestion';
import type { ReactElement } from 'react';
import { useState } from 'react';
import { Link } from 'react-router';

import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Field } from '@/components/ui/Field';
import { Icon } from '@/components/ui/Icon';
import { Select } from '@/components/ui/Select';
import { TextArea } from '@/components/ui/TextArea';
import { describeFailure } from '@/lib/failure';

import type { Agent, Project } from '../../library/api/types';
import { Tag } from '../../plan/components/Atoms';
import { shortDate } from '../../plan/logic/labels';
import { suggestionConflict, useMakeCard, useMoveSuggestion } from '../api/suggestionQueries';
import { defaultProject, suggestedBy, toolName } from '../logic/suggestions';
import { KindPill } from './KindPill';

/*
 * One hub suggestion, drawn as a lesson card is (LessonCard.tsx): the title and its kind, the hub
 * tool it is about, the agent's text as plain text, then who suggested it and the owner's moves
 * from its status. An open one offers Make a card…, which opens a project pick in place (the
 * project named ai-hub is preselected when there is one), and Archive…, which asks for the reason
 * first; a filed one says which card it became; an archived one shows its reason and offers Reopen.
 * The agent's words are text nodes, never markup.
 */

const actionButton = 'max-[720px]:min-h-10 max-[720px]:flex-1';

type Panel = 'none' | 'card' | 'archive';

interface SuggestionCardProps {
  readonly suggestion: HubSuggestionView;
  readonly agents: ReadonlyArray<Agent> | undefined;
  readonly projects: ReadonlyArray<Project> | undefined;
}

/** Where a filed suggestion's card is: "Card #212 on ai-hub", the card linking to the board. */
const FiledLine = ({
  suggestion,
  projects,
}: {
  readonly suggestion: HubSuggestionView;
  readonly projects: ReadonlyArray<Project> | undefined;
}): ReactElement => {
  const { taskId, taskProjectId } = suggestion;
  const project =
    taskProjectId === null
      ? null
      : (projects?.find((one) => one.id === taskProjectId)?.name ?? `project ${taskProjectId}`);
  return (
    <p className="m-0 grid grid-cols-[13px_minmax(0,1fr)] gap-x-2 text-[12.5px] leading-normal text-dim [&_b]:font-medium [&_b]:text-fg">
      <Icon name="check" size={13} className="mt-[3px] text-st-done" />
      <span>
        {taskId === null ? (
          'Filed as a card that has since been deleted'
        ) : (
          <>
            <Link to={`/board?card=${taskId}`} className="text-acc no-underline hover:text-acc-2">
              Card #{taskId}
            </Link>
            {project === null ? null : (
              <>
                {' '}
                on <b>{project}</b>
              </>
            )}
          </>
        )}
      </span>
    </p>
  );
};

export const SuggestionCard = ({
  suggestion,
  agents,
  projects,
}: SuggestionCardProps): ReactElement => {
  const move = useMoveSuggestion();
  const make = useMakeCard();
  const [panel, setPanel] = useState<Panel>('none');
  const [reason, setReason] = useState('');
  const [project, setProject] = useState<string | undefined>(undefined);
  const [stale, setStale] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const busy = move.isPending || make.isPending;
  const trimmed = reason.trim();

  const done = {
    onSuccess: (): void => {
      setStale(false);
      setPanel('none');
      setReason('');
    },
    onError: (error: Error): void => {
      // a 409 laid the current suggestion over the list; what it allows now is drawn from it
      if (suggestionConflict(error) !== null) {
        setStale(true);
        setPanel('none');
        return;
      }
      setProblem(describeFailure(error).message);
    },
  };

  const archive = (): void => {
    setProblem(null);
    move.mutate({ suggestion, to: 'archived', reason: trimmed }, done);
  };
  const reopen = (): void => {
    setProblem(null);
    move.mutate({ suggestion, to: 'open' }, done);
  };
  const makeCard = (): void => {
    if (project === undefined) {
      return;
    }
    setProblem(null);
    make.mutate({ suggestion, projectId: Number(project) }, done);
  };
  const openCard = (): void => {
    setProblem(null);
    setProject(defaultProject(projects));
    setPanel('card');
  };
  const close = (): void => {
    setPanel('none');
    setReason('');
  };

  return (
    <article
      aria-label={suggestion.title}
      className="grid gap-2.5 rounded-control bg-surface px-4 py-3.5 ring-1 ring-line ring-inset"
    >
      <div className="flex items-start gap-2.5">
        <h3 className="m-0 min-w-0 flex-1 text-body leading-[1.35] font-medium break-words text-fg">
          {suggestion.title}
        </h3>
        <KindPill kind={suggestion.kind} />
      </div>
      {suggestion.targetTool === null ? null : (
        <div className="flex items-center gap-2 text-small text-faint">
          About the tool
          <Tag>{toolName(suggestion.targetTool)}</Tag>
        </div>
      )}
      {stale ? (
        <Banner tone="warn" role="note">
          <b>This suggestion changed since you loaded it.</b> Showing the current version.
        </Banner>
      ) : null}
      {problem === null ? null : (
        <Banner tone="warn" role="alert">
          {problem}
        </Banner>
      )}
      <p className="m-0 text-ui leading-normal break-words whitespace-pre-wrap text-prose">
        {suggestion.body}
      </p>
      {suggestion.status === 'archived' && suggestion.statusReason !== null ? (
        <p className="m-0 rounded-chip bg-surface-2 px-2.5 py-[7px] text-label leading-normal break-words whitespace-pre-wrap text-dim">
          Archived: {suggestion.statusReason}
        </p>
      ) : null}
      {suggestion.status === 'filed' ? (
        <FiledLine suggestion={suggestion} projects={projects} />
      ) : null}
      {panel === 'card' ? (
        <div className="grid gap-2.5">
          <Field label="Project for the card">
            {(id) => (
              <Select
                id={id}
                placeholder="Pick a project"
                options={(projects ?? []).map((one) => ({
                  value: String(one.id),
                  label: one.name,
                }))}
                value={project}
                onValueChange={setProject}
              />
            )}
          </Field>
          <div className="flex items-center justify-end gap-1.5">
            <Button
              size="sm"
              variant="secondary"
              disabled={busy}
              className={actionButton}
              onClick={close}
            >
              Cancel
            </Button>
            <Button
              size="sm"
              disabled={busy || project === undefined}
              className={actionButton}
              onClick={makeCard}
            >
              Create card
            </Button>
          </div>
        </div>
      ) : null}
      {panel === 'archive' ? (
        <div className="grid gap-2.5">
          <Field label="Why? The reason is kept with the suggestion">
            {(id) => (
              <TextArea
                id={id}
                autoFocus
                prose
                minHeight={64}
                rows={2}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                placeholder="Why this suggestion won't be acted on"
              />
            )}
          </Field>
          <div className="flex items-center justify-end gap-1.5">
            <Button
              size="sm"
              variant="secondary"
              disabled={busy}
              className={actionButton}
              onClick={close}
            >
              Cancel
            </Button>
            <Button
              size="sm"
              variant="danger"
              disabled={busy || trimmed === ''}
              className={actionButton}
              onClick={archive}
            >
              Archive suggestion
            </Button>
          </div>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-small text-faint [&_b]:font-medium [&_b]:text-dim">
        <span>
          Suggested by <b>{suggestedBy(suggestion, agents)}</b>
          {' · '}
          {shortDate(suggestion.createdAt)}
        </span>
        {panel === 'none' ? (
          <span className="ml-auto flex gap-1.5 max-[720px]:ml-0 max-[720px]:w-full">
            {suggestion.status === 'open' ? (
              <>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={busy}
                  className={actionButton}
                  onClick={() => setPanel('archive')}
                >
                  Archive…
                </Button>
                <Button size="sm" disabled={busy} className={actionButton} onClick={openCard}>
                  Make a card…
                </Button>
              </>
            ) : null}
            {suggestion.status === 'archived' ? (
              <Button
                size="sm"
                variant="secondary"
                disabled={busy}
                className={actionButton}
                onClick={reopen}
              >
                Reopen
              </Button>
            ) : null}
          </span>
        ) : null}
      </div>
    </article>
  );
};
