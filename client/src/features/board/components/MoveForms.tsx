import type { TaskTrigger, TaskView } from '@shared/validation/Board';
import type { ReactElement } from 'react';
import { useState } from 'react';

import { Button } from '@/components/ui/Button';
import { SegmentedControl } from '@/components/ui/SegmentedControl';

import { cardNumber, isClosed } from '../logic/model';
import type { CardActions } from '../useCardActions';
import { StatusPill } from './Atoms';
import { AreaField, FormActions, FormBox, LabelledField, SelectField, TextField } from './Controls';

/** The question Blocked asks before the card moves: why, and who it waits on. */
export const BlockedForm = ({
  task,
  actions,
  onClose,
}: {
  readonly task: TaskView;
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
    if (await actions.move('blocked', { reason: reason.trim(), blockedBy: by })) {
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

/**
 * The question Parked asks: what brings the card back, a sentence or another card reaching Done.
 * The card is parked first, then the trigger is set on it. `editing` changes the trigger of a
 * card that is already parked.
 */
export const ParkForm = ({
  task,
  tasks,
  editing,
  actions,
  onClose,
}: {
  readonly task: TaskView;
  readonly tasks: ReadonlyArray<TaskView>;
  readonly editing: boolean;
  readonly actions: CardActions;
  readonly onClose: () => void;
}): ReactElement => {
  const choices = tasks.filter((card) => card.id !== task.id && !isClosed(card));
  const [kind, setKind] = useState<TriggerKind>(task.triggerKind === 'cardDone' ? 'card' : 'text');
  const [text, setText] = useState(task.triggerKind === 'text' ? (task.triggerText ?? '') : '');
  const [cardId, setCardId] = useState(String(task.triggerTaskId ?? choices[0]?.id ?? ''));
  const submit = async (): Promise<void> => {
    const trigger = triggerOf(kind, text, cardId);
    if (trigger === null) {
      return;
    }
    const done = editing ? await actions.patch({ trigger }) : await actions.park(trigger);
    if (done) {
      onClose();
    }
  };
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
          onValueChange={setKind}
          segments={[
            { value: 'text', label: 'When something happens' },
            { value: 'card', label: 'When a card is done' },
          ]}
        />
      </div>
      {kind === 'text' ? (
        <>
          <LabelledField label="What should bring it back">
            <TextField value={text} autoFocus onChange={(event) => setText(event.target.value)} />
          </LabelledField>
          <span className="text-meta leading-[1.4] text-faint">
            The planning tool reads written triggers when a plan covers this area.
          </span>
        </>
      ) : (
        <>
          <LabelledField label="Which card">
            <SelectField value={cardId} onChange={(event) => setCardId(event.target.value)}>
              {choices.map((card) => (
                <option key={card.id} value={card.id}>
                  {cardNumber(card.id)} · {card.title}
                </option>
              ))}
            </SelectField>
          </LabelledField>
          <span className="text-meta leading-[1.4] text-faint">
            The hub moves it back by itself when that card reaches Done.
          </span>
        </>
      )}
      <FormActions>
        <Button size="sm" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button size="sm" disabled={actions.busy} onClick={() => void submit()}>
          {editing ? 'Save trigger' : 'Park it'}
        </Button>
      </FormActions>
    </FormBox>
  );
};
