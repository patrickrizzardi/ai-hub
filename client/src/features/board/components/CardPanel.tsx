import type { TaskStatus, TaskView } from '@shared/validation/Board';
import type { ReactElement } from 'react';
import { useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { Markdown } from '@/components/ui/Markdown';
import { inBackground } from '@/lib/background';
import { isWaiting } from '@/lib/cards';

import { useHistory } from '../api/queries';
import type { Agent, Project } from '../../library/api/types';
import { stepsOf, triggerKindWord, triggerText } from '../logic/model';
import type { CardDrafts } from '../useCardDrafts';
import { useCardActions } from '../useCardActions';
import { BoardIcon } from './BoardIcon';
import type { BoardData } from './BoardContext';
import { useBoardUi } from './BoardContext';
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
      <div className="grid gap-1 border-l-2 border-st-blocked py-px pl-2 text-small leading-[1.4] text-dim">
        <b className="font-medium text-fg">A lead unblocks</b>
        {task.blockedReason === null ? null : (
          <Markdown source={task.blockedReason} size="bubble" />
        )}
      </div>
    );
  }
  if (task.status === 'parked' && task.triggerKind !== null) {
    return (
      <div className="grid gap-[3px] rounded-[2px] bg-surface-2 px-2 py-1.5 text-small leading-[1.4] text-dim">
        <span className="font-mono text-[10px] leading-none font-medium tracking-[0.06em] text-st-parked uppercase">
          Trigger · {triggerKindWord(task.triggerKind)}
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
 * phone sheet's content alike. The parent keys it by card, so one card's open editors and refusals never carry
 * over to the next; what was typed in the notes or a rejection lives in `drafts`, which the page keeps.
 */
export const CardPanel = ({
  task,
  data,
  agents,
  projects,
  intent,
  drafts,
  onOpen,
  onClose,
}: {
  readonly task: TaskView;
  readonly data: BoardData;
  readonly agents: ReadonlyArray<Agent>;
  readonly projects: ReadonlyArray<Project>;
  readonly intent: PanelIntent | null;
  readonly drafts: CardDrafts;
  readonly onOpen: (id: number) => void;
  readonly onClose: () => void;
}): ReactElement => {
  const { sessionLink } = useBoardUi();
  const actions = useCardActions(task);
  const history = useHistory(task.id);
  const [menuOpen, setMenuOpen] = useState(false);
  const [form, setForm] = useState<Form | null>(() => initialForm(intent));

  const pick = (to: TaskStatus, optimistic = false): void => {
    setMenuOpen(false);
    if (isWaiting(task) && to === 'inProgress') {
      actions.report('move', {
        kind: 'failed',
        unconfirmed: false,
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
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-3.5 [overflow-wrap:anywhere]">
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
      {sessionLink?.(task)}
      {isWaiting(task) ? (
        <WaitingBlock
          task={task}
          data={data}
          history={history.data}
          drafts={drafts}
          actions={actions}
        />
      ) : (
        <StateNote task={task} onEditTrigger={() => setForm({ kind: 'parked', editing: true })} />
      )}
      {task.dependencyFlag ? (
        <Alert tone="warn" icon={<BoardIcon name="undo" size={15} />}>
          <b className="font-semibold">A card this one waits on moved back after it started.</b>{' '}
          Nothing moved by itself. Check whether this card&apos;s work still holds.
        </Alert>
      ) : null}
      {form?.kind === 'blocked' ? (
        <BlockedForm task={task} data={data} actions={actions} onClose={() => setForm(null)} />
      ) : null}
      {form?.kind === 'parked' ? (
        <ParkForm
          task={task}
          data={data}
          projectName={projects.find((held) => held.id === task.projectId)?.name ?? null}
          editing={form.editing}
          actions={actions}
          onClose={() => setForm(null)}
        />
      ) : null}
      <Properties task={task} data={data} agents={agents} projects={projects} actions={actions} />
      <NotesDoc task={task} data={data} drafts={drafts} actions={actions} />
      <WorkerSteps steps={stepsOf(task.id, data.todos)} />
      <ChainBox task={task} tasks={data.tasks} onOpen={onOpen} />
      <History events={history.data} />
    </div>
  );
};
