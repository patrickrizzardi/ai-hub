import type { TaskStatus, TaskView } from '@shared/validation/Board';
import type { ReactElement } from 'react';
import { useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { inBackground } from '@/lib/background';
import { isWaiting } from '@/lib/cards';

import { useHistory } from '../api/queries';
import type { Agent, Project } from '../../library/api/types';
import { cardNumber, statusLabels, stepsOf, triggerText } from '../logic/model';
import type { PanelError } from '../logic/panel';
import { useCardActions } from '../useCardActions';
import { BoardIcon } from './BoardIcon';
import type { BoardData } from './BoardContext';
import { Alert } from './Controls';
import { BlockedForm, ParkForm } from './MoveForms';
import { NotesDoc } from './NotesDoc';
import { PanelHead } from './PanelHead';
import { ChainBox, History, WorkerSteps } from './PanelSections';
import { Properties } from './Properties';
import { WaitingBlock } from './WaitingBlock';

type Form = { readonly kind: 'blocked' } | { readonly kind: 'parked'; readonly editing: boolean };

/**
 * What the page asks the panel to do as it opens: a drag onto a column that needs a move or a
 * question. The panel carries it out, so a refusal shows where the user looks at the card.
 */
export type PanelIntent =
  | { readonly kind: 'move'; readonly to: TaskStatus }
  | { readonly kind: 'form'; readonly form: 'blocked' | 'parked' };

const initialForm = (intent: PanelIntent | null): Form | null => {
  if (intent?.kind !== 'form') {
    return null;
  }
  return intent.form === 'blocked' ? { kind: 'blocked' } : { kind: 'parked', editing: false };
};

const Refusal = ({
  task,
  data,
  error,
  onEditDependencies,
  onDismiss,
}: {
  readonly task: TaskView;
  readonly data: BoardData;
  readonly error: PanelError;
  readonly onEditDependencies: () => void;
  readonly onDismiss: () => void;
}): ReactElement => {
  const dismiss = (
    <Button size="sm" variant="ghost" onClick={onDismiss}>
      Dismiss
    </Button>
  );
  if (error.kind === 'start') {
    const open = task.dependsOn.flatMap((id) => {
      const card = data.cards.get(id);
      return card === undefined || card.status === 'done' ? [] : [card];
    });
    return (
      <Alert
        tone="crit"
        icon={<Icon name="warn" size={15} />}
        actions={
          <>
            <Button size="sm" variant="secondary" onClick={onEditDependencies}>
              Edit dependencies
            </Button>
            {dismiss}
          </>
        }
      >
        <b className="font-semibold">{cardNumber(task.id)} can&apos;t go to In progress yet.</b>{' '}
        {open.length > 0
          ? `It waits on ${open.map((card) => `${cardNumber(card.id)} (${statusLabels[card.status]})`).join(', ')}. `
          : `${error.message}. `}
        A card moves into In progress, from any column, once every card it waits on reaches Done.
      </Alert>
    );
  }
  if (error.kind === 'loop') {
    return (
      <Alert tone="crit" icon={<Icon name="warn" size={15} />} actions={dismiss}>
        <b className="font-semibold">That would make a loop.</b> {error.message} Nothing was saved.
      </Alert>
    );
  }
  if (error.kind === 'stale') {
    return (
      <Alert tone="warn" icon={<Icon name="warn" size={15} />} actions={dismiss}>
        <b className="font-semibold">This card changed while you were looking at it.</b> The latest
        is shown. Anything you typed is still in the open control; save it again to keep it.
      </Alert>
    );
  }
  return (
    <Alert tone="crit" icon={<Icon name="warn" size={15} />} actions={dismiss}>
      {error.message}
    </Alert>
  );
};

/** What the card says about its state, under the title: the block's reason, or the trigger and a way to edit it. */
const StateNote = ({
  task,
  onEditTrigger,
}: {
  readonly task: TaskView;
  readonly onEditTrigger: () => void;
}): ReactElement | null => {
  if (task.status === 'blocked' && !isWaiting(task)) {
    return (
      <div className="border-l-2 border-st-blocked py-px pl-2 text-small leading-[1.4] text-dim">
        <b className="font-medium text-fg">A lead</b> unblocks · {task.blockedReason}
      </div>
    );
  }
  if (task.status === 'parked' && task.triggerKind !== null) {
    return (
      <div className="grid gap-[3px] rounded-[2px] bg-surface-2 px-2 py-1.5 text-small leading-[1.4] text-dim">
        <span className="font-mono text-[10px] leading-none font-medium tracking-[0.06em] text-st-parked uppercase">
          Trigger · {task.triggerKind === 'cardDone' ? 'when a card is done' : 'a sentence'}
        </span>
        {triggerText(task)}
        <Button
          size="sm"
          variant="ghost"
          className="justify-self-start px-0! py-0.5!"
          onClick={onEditTrigger}
        >
          Edit trigger
        </Button>
      </div>
    );
  }
  return null;
};

/**
 * The open card, whole: status control, title, what it says about its state, the properties,
 * notes, the worker's steps, the sequence and the history. It is the desktop side panel and the
 * phone sheet's content alike. The parent keys it by card, so one card's open editors, drafts and
 * refusals never carry over to the next.
 */
export const CardPanel = ({
  task,
  data,
  agents,
  projects,
  intent,
  onOpen,
  onClose,
}: {
  readonly task: TaskView;
  readonly data: BoardData;
  readonly agents: ReadonlyArray<Agent>;
  readonly projects: ReadonlyArray<Project>;
  readonly intent: PanelIntent | null;
  readonly onOpen: (id: number) => void;
  readonly onClose: () => void;
}): ReactElement => {
  const actions = useCardActions(task);
  const history = useHistory(task.id);
  const [menuOpen, setMenuOpen] = useState(false);
  const [form, setForm] = useState<Form | null>(() => initialForm(intent));

  const pick = (to: TaskStatus, optimistic = false): void => {
    setMenuOpen(false);
    if (isWaiting(task) && to === 'inProgress') {
      actions.report({
        kind: 'failed',
        message: 'This card is waiting on you. Answer it with Approve or Reject below.',
      });
    } else if (to === 'blocked') {
      setForm({ kind: 'blocked' });
    } else if (to === 'parked') {
      setForm({ kind: 'parked', editing: false });
    } else {
      inBackground(actions.move(to, { optimistic }));
    }
  };

  // a drag's move runs once, as the panel opens on the card that was dropped
  const started = useRef(false);
  useEffect(() => {
    if (intent?.kind === 'move' && !started.current) {
      started.current = true;
      pick(intent.to, true);
    }
    // the intent is read once; later renders of the panel must not repeat it
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="grid content-start gap-3.5">
      <div className="flex items-center justify-between gap-2 text-small text-faint">
        <span>Card</span>
        {actions.saves > 0 ? (
          <span
            key={actions.saves}
            className="inline-flex animate-saved items-center gap-1 font-mono text-meta leading-none font-medium text-ok"
          >
            <Icon name="check" size={11} />
            Saved
          </span>
        ) : null}
        <span className="flex-1" />
        <button
          type="button"
          aria-label="Close the card"
          onClick={onClose}
          className="grid place-items-center rounded-control p-1 hover:text-fg"
        >
          <Icon name="close" size={14} />
        </button>
      </div>
      <PanelHead
        task={task}
        data={data}
        cards={data.cards}
        actions={actions}
        menuOpen={menuOpen}
        onMenu={setMenuOpen}
        onPick={pick}
      />
      {isWaiting(task) ? (
        <WaitingBlock task={task} history={history.data} actions={actions} />
      ) : (
        <StateNote task={task} onEditTrigger={() => setForm({ kind: 'parked', editing: true })} />
      )}
      {task.dependencyFlag ? (
        <Alert tone="warn" icon={<BoardIcon name="undo" size={15} />}>
          <b className="font-semibold">A card this one waits on moved back after it started.</b>{' '}
          Nothing moved by itself. Check whether this card&apos;s work still holds.
        </Alert>
      ) : null}
      {actions.error === null ? null : (
        <Refusal
          task={task}
          data={data}
          error={actions.error}
          onEditDependencies={() => actions.openEdit('deps')}
          onDismiss={actions.clearError}
        />
      )}
      {form?.kind === 'blocked' ? (
        <BlockedForm task={task} actions={actions} onClose={() => setForm(null)} />
      ) : null}
      {form?.kind === 'parked' ? (
        <ParkForm
          task={task}
          tasks={data.tasks}
          editing={form.editing}
          actions={actions}
          onClose={() => setForm(null)}
        />
      ) : null}
      <Properties task={task} data={data} agents={agents} projects={projects} actions={actions} />
      <NotesDoc task={task} actions={actions} />
      <WorkerSteps steps={stepsOf(task.id, data.todos)} />
      <ChainBox task={task} tasks={data.tasks} onOpen={onOpen} />
      <History events={history.data} />
    </div>
  );
};
