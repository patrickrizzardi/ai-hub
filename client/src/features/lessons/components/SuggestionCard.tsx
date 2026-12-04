import type { HubSuggestionView } from '@shared/validation/HubSuggestion';
import type { ReactElement, ReactNode } from 'react';
import { useState } from 'react';
import { Link } from 'react-router';

import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Field } from '@/components/ui/Field';
import { Icon } from '@/components/ui/Icon';
import { ItemId } from '@/components/ui/ItemId';
import { Select } from '@/components/ui/Select';
import { TextArea } from '@/components/ui/TextArea';
import { describeFailure } from '@/lib/failure';

import type { Agent, Project } from '../../library/api/types';
import { Tag } from '../../plan/components/Atoms';
import { shortDate } from '../../plan/logic/labels';
import { suggestionConflict, useMakeCard, useMoveSuggestion } from '../api/suggestionQueries';
import { defaultProject, suggestedBy, toolName } from '../logic/suggestions';
import { archivedReason } from '../logic/words';
import {
  CardAbout,
  CardFooter,
  CardHead,
  cardActionButton as actionButton,
  CardShell,
  ReasonNote,
} from './CardParts';
import { KindPill } from './KindPill';
import type { Receipt } from './Receipt';

/*
 * One hub suggestion, drawn as a lesson card is (LessonCard.tsx): the title and its kind, the hub
 * tool it is about, the agent's text as plain text, then who suggested it and the owner's moves
 * from its status. An open one offers Make a card…, which opens a project pick in place (the
 * project named ai-hub is preselected when there is one), and Archive…, which asks for the reason
 * first; a filed one says which card it became; an archived one shows its reason and offers Reopen.
 * Which panel is open, and on which suggestion, is the tab's to say (HubSuggestions.tsx): one at a
 * time, so opening one here closes the one open on another card. A card made or archived hands its
 * receipt to the tab, which draws it where the card was. The agent's words are text nodes, never
 * markup.
 */

export type Panel = 'card' | 'archive';

interface SuggestionCardProps {
  readonly suggestion: HubSuggestionView;
  readonly agents: ReadonlyArray<Agent> | undefined;
  readonly projects: ReadonlyArray<Project> | undefined;
  /** The panel open on this card, none when another card has the tab's one open panel. */
  readonly panel: Panel | null;
  readonly onPanel: (panel: Panel | null) => void;
  readonly onReceipt: (receipt: Receipt) => void;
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

/** The card's last row: who suggested it, and its buttons. */
const Footer = ({
  suggestion,
  agents,
  panelOpen,
  children,
}: {
  readonly suggestion: HubSuggestionView;
  readonly agents: ReadonlyArray<Agent> | undefined;
  readonly panelOpen: boolean;
  readonly children: ReactNode;
}): ReactElement => (
  <CardFooter
    panelOpen={panelOpen}
    byline={
      <>
        Suggested by <b>{suggestedBy(suggestion, agents)}</b>
        {' · '}
        {shortDate(suggestion.createdAt)}
      </>
    }
  >
    {children}
  </CardFooter>
);

export const SuggestionCard = ({
  suggestion,
  agents,
  projects,
  panel,
  onPanel,
  onReceipt,
}: SuggestionCardProps): ReactElement => {
  const move = useMoveSuggestion();
  const make = useMakeCard();
  const [reason, setReason] = useState('');
  const [project, setProject] = useState<string | undefined>(undefined);
  const [stale, setStale] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const busy = move.isPending || make.isPending;
  const trimmed = reason.trim();

  const failed = (error: Error): void => {
    // a 409 laid the current suggestion over the list; what it allows now is drawn from it
    if (suggestionConflict(error) !== null) {
      setStale(true);
      onPanel(null);
      return;
    }
    setProblem(describeFailure(error).message);
  };

  const archive = (): void => {
    setProblem(null);
    move.mutate(
      { suggestion, to: 'archived', reason: trimmed },
      {
        onSuccess: () => {
          setStale(false);
          onReceipt({ kind: 'archived' });
        },
        onError: failed,
      },
    );
  };
  const reopen = (): void => {
    setProblem(null);
    move.mutate({ suggestion, to: 'open' }, { onSuccess: () => setStale(false), onError: failed });
  };
  const makeCard = (): void => {
    if (project === undefined) {
      return;
    }
    setProblem(null);
    make.mutate(
      { suggestion, projectId: Number(project) },
      {
        onSuccess: (filed) => {
          setStale(false);
          onReceipt({ kind: 'filed', taskId: filed.taskId, projectId: filed.taskProjectId });
        },
        onError: failed,
      },
    );
  };
  const openCard = (): void => {
    setProblem(null);
    setProject(defaultProject(projects));
    onPanel('card');
  };
  const openArchive = (): void => {
    setProblem(null);
    setReason('');
    onPanel('archive');
  };

  const footer = ((): ReactElement => {
    if (panel === 'card') {
      return (
        <Footer suggestion={suggestion} agents={agents} panelOpen>
          <Button
            size="sm"
            variant="secondary"
            disabled={busy}
            className={actionButton}
            onClick={() => onPanel(null)}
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
        </Footer>
      );
    }
    if (panel === 'archive') {
      return (
        <Footer suggestion={suggestion} agents={agents} panelOpen>
          <Button
            size="sm"
            variant="secondary"
            disabled={busy}
            className={actionButton}
            onClick={() => onPanel(null)}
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
        </Footer>
      );
    }
    return (
      <Footer suggestion={suggestion} agents={agents} panelOpen={false}>
        {suggestion.status === 'open' ? (
          <>
            <Button
              size="sm"
              variant="secondary"
              disabled={busy}
              className={actionButton}
              onClick={openArchive}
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
      </Footer>
    );
  })();

  return (
    <CardShell label={suggestion.title} panelOpen={panel !== null}>
      <CardHead
        title={suggestion.title}
        pill={<KindPill kind={suggestion.kind} />}
        itemId={<ItemId id={suggestion.id} kind="suggestion" />}
      />
      {suggestion.targetTool === null ? null : (
        <CardAbout>
          About the tool
          <Tag>{toolName(suggestion.targetTool)}</Tag>
        </CardAbout>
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
        <ReasonNote>{archivedReason(suggestion.statusReason)}</ReasonNote>
      ) : null}
      {suggestion.status === 'filed' ? (
        <FiledLine suggestion={suggestion} projects={projects} />
      ) : null}
      {panel === 'card' ? (
        <div className="max-w-[460px]">
          <Field label="Project for the card">
            {(id) => (
              <Select
                id={id}
                placeholder="Pick a project"
                className="max-[720px]:min-h-11"
                options={(projects ?? []).map((one) => ({
                  value: String(one.id),
                  label: one.name,
                }))}
                value={project}
                onValueChange={setProject}
              />
            )}
          </Field>
        </div>
      ) : null}
      {panel === 'archive' ? (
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
      ) : null}
      {footer}
    </CardShell>
  );
};
