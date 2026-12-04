import type { TaskView } from '@shared/validation/Board';
import { meetsGate } from '@shared/validation/Board';
import type { ReactElement, ReactNode } from 'react';
import { useState } from 'react';

import { Button } from '@/components/ui/Button';
import { CopyButton } from '@/components/ui/CopyButton';
import { Icon } from '@/components/ui/Icon';
import { inBackground } from '@/lib/background';
import { isWebLink, statusLabels } from '@/lib/cards';
import { cx } from '@/lib/cx';

import type { Agent, Project } from '../../library/api/types';
import { cardNumber, isListedPlan, loopPath } from '../logic/model';
import type { EditKey } from '../logic/panel';
import { currentValue, gateLabel } from '../logic/panel';
import { dateTimeLabel } from '../logic/time';
import type { CardActions } from '../useCardActions';
import { AgentMark } from './Atoms';
import type { BoardData } from './BoardContext';
import { BoardIcon } from './BoardIcon';
import { SelectField, TextField } from './Controls';
import { Failure } from './Failure';

const valueButton =
  '-ml-1.5 flex min-h-7 w-full flex-wrap items-center gap-[5px] rounded-control px-1.5 py-1 text-left leading-[1.4] hover:bg-surface-2';

/** One row of the property list: the label, and its value or the editor that replaced it. */
const Row = ({
  label,
  editKey,
  task,
  data,
  actions,
  now,
  value,
  editor,
  empty,
}: {
  readonly label: string;
  readonly editKey: EditKey;
  readonly task: TaskView;
  readonly data: BoardData;
  readonly actions: CardActions;
  /** What the card holds now, shown beside a draft a stale save left open. */
  readonly now: string;
  readonly value: ReactNode;
  readonly editor: ReactElement;
  readonly empty?: boolean;
}): ReactElement => (
  <>
    <dt className="pt-[5px] text-faint">{label}</dt>
    <dd className="m-0 min-w-0">
      {actions.edit?.key === editKey ? (
        <div className="grid gap-1.5 pt-0.5 pb-1">
          {editor}
          <Failure scope={editKey} task={task} data={data} actions={actions} now={now} />
        </div>
      ) : (
        <button
          type="button"
          aria-label={`Edit ${label.toLowerCase()}`}
          onClick={() => actions.openEdit(editKey)}
          className={valueButton}
        >
          {empty === true ? <span className="text-faint">Add {label.toLowerCase()}</span> : value}
        </button>
      )}
    </dd>
  </>
);

/** An editor for one value: a control, Save and Cancel, and the hint under it. */
const ValueEditor = ({
  label,
  actions,
  hint,
  onSave,
  children,
}: {
  readonly label: string;
  readonly actions: CardActions;
  readonly hint?: string;
  readonly onSave: () => Promise<boolean>;
  readonly children: ReactNode;
}): ReactElement => (
  <>
    <div
      className="flex items-center gap-1.5"
      aria-label={`Editing ${label.toLowerCase()}`}
      role="group"
    >
      {children}
      <Button
        size="sm"
        disabled={actions.busy}
        onClick={() => {
          inBackground(
            onSave().then((done) => {
              if (done) {
                actions.closeEdit();
              }
            }),
          );
        }}
      >
        Save
      </Button>
      <Button size="sm" variant="ghost" onClick={actions.closeEdit}>
        Cancel
      </Button>
    </div>
    {hint === undefined ? null : <span className="text-meta leading-[1.4] text-faint">{hint}</span>}
  </>
);

const SelectEditor = ({
  label,
  actions,
  initial,
  options,
  hint,
  onSave,
}: {
  readonly label: string;
  readonly actions: CardActions;
  readonly initial: string;
  readonly options: ReadonlyArray<readonly [string, string]>;
  readonly hint?: string;
  readonly onSave: (value: string) => Promise<boolean>;
}): ReactElement => {
  const [value, setValue] = useState(initial);
  return (
    <ValueEditor
      label={label}
      actions={actions}
      onSave={async () => onSave(value)}
      {...(hint === undefined ? {} : { hint })}
    >
      <SelectField
        aria-label={label}
        value={value}
        onChange={(event) => setValue(event.target.value)}
      >
        {options.map(([optionValue, optionLabel]) => (
          <option key={optionValue} value={optionValue}>
            {optionLabel}
          </option>
        ))}
      </SelectField>
    </ValueEditor>
  );
};

const DependencyEditor = ({
  task,
  data,
  actions,
}: {
  readonly task: TaskView;
  readonly data: BoardData;
  readonly actions: CardActions;
}): ReactElement => {
  const [candidate, setCandidate] = useState('');
  const choices = data.tasks.filter(
    (card) =>
      card.id !== task.id && !task.dependsOn.includes(card.id) && card.status !== 'cancelled',
  );
  const add = (): void => {
    const id = Number(candidate);
    const path = loopPath(id, task.id, data.tasks);
    if (path !== null) {
      actions.report('deps', {
        kind: 'loop',
        message: `${cardNumber(id)} already waits on ${cardNumber(task.id)}, through ${path.map(cardNumber).join(' → ')}.`,
      });
      return;
    }
    inBackground(
      actions.patch('deps', { dependsOn: [...task.dependsOn, id] }).then((done) => {
        if (done) {
          setCandidate('');
        }
      }),
    );
  };
  return (
    <>
      <div className="flex flex-wrap items-center gap-1.5">
        {task.dependsOn.length === 0 ? (
          <span className="text-meta text-faint">Waits on nothing.</span>
        ) : (
          task.dependsOn.map((id) => (
            <span
              key={id}
              className="inline-flex items-center gap-[5px] rounded-[2px] bg-hover py-[3px] pr-1 pl-1.5 font-mono text-micro leading-none font-medium text-fg"
            >
              {cardNumber(id)} {statusWord(data.cards.get(id))}
              <button
                type="button"
                aria-label={`Remove ${cardNumber(id)}`}
                onClick={() =>
                  inBackground(
                    actions.patch('deps', {
                      dependsOn: task.dependsOn.filter((held) => held !== id),
                    }),
                  )
                }
                className="grid place-items-center text-faint hover:text-fg"
              >
                <Icon name="close" size={10} />
              </button>
            </span>
          ))
        )}
      </div>
      <div className="flex items-center gap-1.5">
        <SelectField
          aria-label="Add a card it waits on"
          value={candidate}
          onChange={(event) => setCandidate(event.target.value)}
        >
          <option value="">Add a card it waits on</option>
          {choices.map((card) => (
            <option key={card.id} value={card.id}>
              {cardNumber(card.id)} · {card.title}
            </option>
          ))}
        </SelectField>
        <Button
          size="sm"
          variant="secondary"
          disabled={candidate === '' || actions.busy}
          onClick={add}
        >
          Add
        </Button>
        <Button size="sm" variant="ghost" onClick={actions.closeEdit}>
          Done
        </Button>
      </div>
      <span className="text-meta leading-[1.4] text-faint">
        Each change saves at once. It can start when every card here reaches {gateLabel(data.gate)}.
      </span>
    </>
  );
};

const statusWord = (card: TaskView | undefined): string =>
  card === undefined ? '' : statusLabels[card.status];

/** A link on a card: a web address opens in a new tab; a repo path has no viewer here, so it is text with a copy button. */
const LinkItem = ({ link }: { readonly link: string }): ReactElement =>
  isWebLink(link) ? (
    <a
      href={link}
      target="_blank"
      rel="noreferrer noopener"
      className="font-mono text-meta text-acc no-underline hover:text-acc-2"
    >
      {link}
    </a>
  ) : (
    <span className="inline-flex items-center gap-1.5">
      <code className="font-mono text-meta text-fg">{link}</code>
      <CopyButton text={link} label={`Copy ${link}`} />
    </span>
  );

const LinkEditor = ({
  task,
  data,
  actions,
}: {
  readonly task: TaskView;
  readonly data: BoardData;
  readonly actions: CardActions;
}): ReactElement => {
  const [value, setValue] = useState('');
  const add = (): void => {
    const link = value.trim();
    if (link !== '' && !task.links.includes(link)) {
      inBackground(
        actions.patch('links', { links: [...task.links, link] }).then((done) => {
          if (done) {
            setValue('');
          }
        }),
      );
    }
  };
  return (
    <>
      <div className="flex flex-wrap items-center gap-1.5">
        {task.links.map((link) => (
          <span
            key={link}
            className="inline-flex items-center gap-[5px] rounded-[2px] bg-hover py-[3px] pr-1 pl-1.5 font-mono text-micro leading-none text-fg"
          >
            {link}
            <button
              type="button"
              aria-label={`Remove link ${link}`}
              onClick={() =>
                void actions.patch('links', { links: task.links.filter((held) => held !== link) })
              }
              className="grid place-items-center text-faint hover:text-fg"
            >
              <Icon name="close" size={10} />
            </button>
          </span>
        ))}
      </div>
      <div className="flex items-center gap-1.5">
        <TextField
          aria-label="Contract or schema path, or a url"
          value={value}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              add();
            }
          }}
          className="flex-1"
        />
        <Button size="sm" disabled={actions.busy} onClick={add}>
          Save
        </Button>
        <Button size="sm" variant="ghost" onClick={actions.closeEdit}>
          Cancel
        </Button>
      </div>
      <span className="text-meta leading-[1.4] text-faint">
        A contract or schema path, or a url. Cancel closes it.
      </span>
      <Failure
        scope="links"
        task={task}
        data={data}
        actions={actions}
        now={currentValue('links', task, data.plans, null)}
      />
    </>
  );
};

/**
 * The exit test's editor. Its draft is seeded from the card when the editor opens (the editor is
 * mounted only while open) and dropped when it closes, so reopening shows what the card holds now
 * and a save never carries an old draft over a value an agent changed.
 */
const ExitTestEditor = ({
  task,
  actions,
}: {
  readonly task: TaskView;
  readonly actions: CardActions;
}): ReactElement => {
  const [draft, setDraft] = useState(task.exitTest ?? '');
  return (
    <ValueEditor
      label="Exit test"
      actions={actions}
      hint="How someone checks it is finished."
      onSave={async () =>
        actions.patch(
          'exit',
          { exitTest: draft.trim() === '' ? null : draft.trim() },
          actions.edit?.base,
        )
      }
    >
      <TextField
        aria-label="Exit test"
        value={draft}
        autoFocus
        onChange={(event) => setDraft(event.target.value)}
        className="flex-1"
      />
    </ValueEditor>
  );
};

/** The card's editable properties: click a value to change it, Enter or Save to keep it. */
export const Properties = ({
  task,
  data,
  agents,
  projects,
  actions,
}: {
  readonly task: TaskView;
  readonly data: BoardData;
  readonly agents: ReadonlyArray<Agent>;
  readonly projects: ReadonlyArray<Project>;
  readonly actions: CardActions;
}): ReactElement => {
  const plan = data.plans.find((held) => held.id === task.planId);
  // a cancelled plan is offered only when it is the card's plan already
  const plansHere = data.plans.filter(
    (held) => held.projectId === task.projectId && (isListedPlan(held) || held.id === task.planId),
  );
  const projectName = projects.find((held) => held.id === task.projectId)?.name ?? null;
  const now = (key: EditKey): string => currentValue(key, task, data.plans, projectName);
  return (
    <dl className="m-0 grid grid-cols-[96px_minmax(0,1fr)] gap-x-3 gap-y-1 border-b border-line pb-3 text-label">
      <Row
        label="Assigned"
        editKey="agent"
        task={task}
        data={data}
        actions={actions}
        now={now('agent')}
        empty={task.assignedAgent === null}
        value={<AgentMark name={task.assignedAgent?.name ?? null} />}
        editor={
          <SelectEditor
            label="Assigned"
            actions={actions}
            initial={String(task.assignedAgentId ?? '')}
            options={[
              ['', 'Unassigned'],
              ...agents.map((agent) => [String(agent.id), agent.name] as const),
            ]}
            hint="Who accepts it. Shown by name, kept by id, so a rename keeps it."
            onSave={async (value) =>
              actions.patch(
                'agent',
                { assignedAgentId: value === '' ? null : Number(value) },
                actions.edit?.base,
              )
            }
          />
        }
      />
      <Row
        label="Project"
        editKey="project"
        task={task}
        data={data}
        actions={actions}
        now={now('project')}
        value={projectName ?? <span className="text-dim">No project</span>}
        editor={
          <SelectEditor
            label="Project"
            actions={actions}
            initial={String(task.projectId ?? '')}
            options={[
              ['', 'No project'],
              ...projects.map((project) => [String(project.id), project.name] as const),
            ]}
            hint="Changing the project clears a plan from the old one."
            onSave={async (value) => {
              const projectId = value === '' ? null : Number(value);
              return actions.patch(
                'project',
                {
                  projectId,
                  ...(plan !== undefined && plan.projectId !== projectId ? { planId: null } : {}),
                },
                actions.edit?.base,
              );
            }}
          />
        }
      />
      <Row
        label="Plan"
        editKey="plan"
        task={task}
        data={data}
        actions={actions}
        now={now('plan')}
        empty={plan === undefined}
        value={
          <span className="text-acc">
            {plan === undefined ? null : `plan #${plan.id} ${plan.title}`}
          </span>
        }
        editor={
          <SelectEditor
            label="Plan"
            actions={actions}
            initial={String(task.planId ?? '')}
            options={[
              ['', 'No plan'],
              ...plansHere.map((held) => [String(held.id), held.title] as const),
            ]}
            onSave={async (value) =>
              actions.patch(
                'plan',
                { planId: value === '' ? null : Number(value) },
                actions.edit?.base,
              )
            }
          />
        }
      />
      <Row
        label="Waits on"
        editKey="deps"
        task={task}
        data={data}
        actions={actions}
        now={now('deps')}
        empty={task.dependsOn.length === 0}
        value={task.dependsOn.map((id) => {
          const card = data.cards.get(id);
          const done = card !== undefined && meetsGate(card.status, data.gate);
          return (
            <span
              key={id}
              className={cx(
                'inline-flex items-center gap-[3px] rounded-[2px] bg-surface-2 px-[5px] py-[3px] font-mono text-[10.5px] leading-none font-medium',
                done ? 'text-ok' : 'text-dim',
              )}
            >
              {done ? <Icon name="check" size={11} /> : <BoardIcon name="lock" size={11} />}
              {cardNumber(id)}
            </span>
          );
        })}
        editor={<DependencyEditor task={task} data={data} actions={actions} />}
      />
      <Row
        label="Exit test"
        editKey="exit"
        task={task}
        data={data}
        actions={actions}
        now={now('exit')}
        empty={task.exitTest === null}
        value={task.exitTest}
        editor={<ExitTestEditor task={task} actions={actions} />}
      />
      <dt className="pt-[5px] text-faint">Links</dt>
      <dd className="m-0 min-w-0">
        {actions.edit?.key === 'links' ? (
          <div className="grid gap-1.5 pt-0.5 pb-1">
            <LinkEditor task={task} data={data} actions={actions} />
          </div>
        ) : (
          <div className="-ml-1.5 flex min-h-7 flex-wrap items-center gap-x-3 gap-y-1 px-1.5 py-1">
            {task.links.map((link) => (
              <LinkItem key={link} link={link} />
            ))}
            <button
              type="button"
              aria-label="Edit links"
              onClick={() => actions.openEdit('links')}
              className={cx(
                'rounded-control hover:bg-surface-2',
                // an empty row reads as the other empty rows do: the text sits where theirs does
                task.links.length === 0
                  ? '-mx-1.5 -my-1 px-1.5 py-1 text-faint'
                  : 'px-1.5 py-0.5 text-meta text-dim',
              )}
            >
              {task.links.length === 0 ? 'Add links' : 'Edit'}
            </button>
          </div>
        )}
      </dd>
      {task.status === 'done' || task.status === 'cancelled' ? (
        <>
          <dt className="pt-[5px] text-faint">Closed</dt>
          <dd className="m-0 py-1 text-dim">{dateTimeLabel(task.statusChangedAt)}</dd>
        </>
      ) : null}
    </dl>
  );
};
