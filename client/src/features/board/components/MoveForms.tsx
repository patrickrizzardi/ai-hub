import type { TaskTrigger, TaskView } from '@shared/validation/Board';
import type { ReactElement } from 'react';
import { useState } from 'react';

import { Button } from '@/components/ui/Button';
import { SegmentedControl } from '@/components/ui/SegmentedControl';

import { cardNumber, isClosed } from '../logic/model';
import type { CardActions } from '../useCardActions';
import { StatusPill } from './Atoms';
import type { BoardData } from './BoardContext';
import { AreaField, FormActions, FormBox, LabelledField, SelectField, TextField } from './Controls';
import { Failure } from './Failure';

/** The question Blocked asks before the card moves: why, and who it waits on. */
export const BlockedForm = ({
  task,
  data,
  actions,
  onClose,
}: {
  readonly task: TaskView;
  readonly data: BoardData;
  readonly actions: CardActions;
  readonly onClose: () => void;
}): ReactElement => {
  const [reason, setReason] = useState('');
  const [by, setBy] = useState<'lead' | 'patrick'>('lead');
  const [missing, setMissing] = useState(false);
  const submit = async (): Promise<void> => {
    if (reason.trim() === '') {
      setMissing(true);
      return;
    }
    if (await actions.move('blocked', { reason: reason.trim(), blockedBy: by }, 'blocked')) {
      onClose();
    }
  };
  return (
    <FormBox
      heading={
        <>
          <StatusPill status="blocked" />
          {`Move ${cardNumber(task.id)} to Blocked`}
        </>
      }
    >
      <LabelledField label="Why is it blocked">
        <AreaField
          rows={3}
          value={reason}
          autoFocus
          onChange={(event) => {
            setReason(event.target.value);
            setMissing(false);
          }}
        />
      </LabelledField>
      {missing ? (
        <span className="text-meta leading-[1.4] text-crit">
          A reason is required. Whoever unblocks it reads this first.
        </span>
      ) : null}
      <div className="grid gap-[5px] text-meta leading-[1.4] text-faint">
        Who does it wait on
        <SegmentedControl
          aria-label="Who does it wait on"
          value={by}
          onValueChange={setBy}
          segments={[
            { value: 'lead', label: 'A lead' },
            { value: 'patrick', label: 'Me' },
          ]}
        />
      </div>
      <Failure scope="blocked" task={task} data={data} actions={actions} />
      <FormActions
        hint={
          by === 'patrick'
            ? 'It turns amber and joins what waits on you.'
            : 'The move wakes the lead.'
        }
      >
        <Button size="sm" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button size="sm" disabled={actions.busy} onClick={() => void submit()}>
          Move to Blocked
        </Button>
      </FormActions>
    </FormBox>
  );
};

type TriggerKind = 'text' | 'card';

/** The trigger the form describes, or null while what it needs is still empty. */
const triggerOf = (kind: TriggerKind, text: string, cardId: string): TaskTrigger | null => {
  if (kind === 'card') {
    return cardId === '' ? null : { kind: 'cardDone', taskId: Number(cardId) };
  }
  return text.trim() === '' ? null : { kind: 'text', text: text.trim() };
};

/** What an empty trigger form says is missing. */
const missingTrigger = (kind: TriggerKind, openCards: number): string => {
  if (kind === 'text') {
    return 'Say what should bring it back. The card needs a trigger to be parked.';
  }
  return openCards === 0
    ? 'There is no other open card to wait for. Use a written trigger instead.'
    : 'Pick the card whose Done brings it back.';
};

/**
 * The question Parked asks: what brings the card back, a sentence or another card reaching Done.
 * The card is parked first, then the trigger is set on it: two writes. `editing` changes the
 * trigger of a card that is already parked, and so does a retry after the move landed and the
 * trigger did not (the card is parked by then, and only the trigger is sent again).
 */
export const ParkForm = ({
  task,
  data,
  editing,
  actions,
  onClose,
}: {
  readonly task: TaskView;
  readonly data: BoardData;
  readonly editing: boolean;
  readonly actions: CardActions;
  readonly onClose: () => void;
}): ReactElement => {
  const choices = data.tasks.filter((card) => card.id !== task.id && !isClosed(card));
  const [kind, setKind] = useState<TriggerKind>(task.triggerKind === 'cardDone' ? 'card' : 'text');
  const [text, setText] = useState(task.triggerKind === 'text' ? (task.triggerText ?? '') : '');
  const [cardId, setCardId] = useState(String(task.triggerTaskId ?? choices[0]?.id ?? ''));
  const [problem, setProblem] = useState<string | null>(null);
  // a card that is parked already takes only the trigger: it is the card's state, not the form's
  const triggerOnly = editing || task.status === 'parked';
  const submit = async (): Promise<void> => {
    const trigger = triggerOf(kind, text, cardId);
    if (trigger === null) {
      setProblem(missingTrigger(kind, choices.length));
      return;
    }
    setProblem(null);
    const done = triggerOnly
      ? await actions.patch('park', { trigger })
      : await actions.park(trigger);
    if (done) {
      onClose();
    }
  };
  const failed = actions.failureAt('park') !== null;
  return (
    <FormBox
      heading={
        <>
          <StatusPill status="parked" />
          {editing ? `Edit the trigger on ${cardNumber(task.id)}` : `Park ${cardNumber(task.id)}`}
        </>
      }
    >
      <div className="grid gap-[5px] text-meta leading-[1.4] text-faint">
        It comes back to Backlog
        <SegmentedControl
          aria-label="It comes back to Backlog"
          value={kind}
          onValueChange={(next) => {
            setKind(next);
            setProblem(null);
          }}
          segments={[
            { value: 'text', label: 'When something happens' },
            { value: 'card', label: 'When a card is done' },
          ]}
        />
      </div>
      {kind === 'text' ? (
        <>
          <LabelledField label="What should bring it back">
            <TextField
              value={text}
              autoFocus
              aria-invalid={problem !== null}
              onChange={(event) => {
                setText(event.target.value);
                setProblem(null);
              }}
            />
          </LabelledField>
          <span className="text-meta leading-[1.4] text-faint">
            The planning tool reads written triggers when a plan covers this area.
          </span>
        </>
      ) : (
        <>
          <LabelledField label="Which card">
            <SelectField
              value={cardId}
              aria-invalid={problem !== null}
              onChange={(event) => {
                setCardId(event.target.value);
                setProblem(null);
              }}
            >
              {choices.map((card) => (
                <option key={card.id} value={card.id}>
                  {cardNumber(card.id)} · {card.title}
                </option>
              ))}
            </SelectField>
          </LabelledField>
          <span className="text-meta leading-[1.4] text-faint">
            {choices.length === 0
              ? 'There is no other open card to pick.'
              : 'The hub moves it back by itself when that card reaches Done.'}
          </span>
        </>
      )}
      {problem === null ? null : (
        <span role="alert" className="text-meta leading-[1.4] text-crit">
          {problem}
        </span>
      )}
      {failed && triggerOnly && !editing ? (
        <span className="text-meta leading-[1.4] text-fg">
          {cardNumber(task.id)} is parked; only its trigger was not saved.
        </span>
      ) : null}
      <Failure scope="park" task={task} data={data} actions={actions} />
      <FormActions>
        <Button size="sm" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button size="sm" disabled={actions.busy} onClick={() => void submit()}>
          {triggerOnly ? 'Save trigger' : 'Park it'}
        </Button>
      </FormActions>
    </FormBox>
  );
};
