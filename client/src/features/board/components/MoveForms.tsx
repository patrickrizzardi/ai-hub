import type { TaskView } from '@shared/validation/Board';
import type { ReactElement } from 'react';
import { useState } from 'react';

import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { SegmentedControl } from '@/components/ui/SegmentedControl';

import { cardNumber, isClosed } from '../logic/model';
import { localInputValue } from '../logic/time';
import type { TriggerForm, TriggerFormKind } from '../logic/trigger';
import { buildTrigger } from '../logic/trigger';
import type { CardActions } from '../useCardActions';
import { StatusPill } from './Atoms';
import type { BoardData } from './BoardContext';
import {
  Alert,
  AreaField,
  FormActions,
  FormBox,
  LabelledField,
  SelectField,
  TextField,
} from './Controls';
import { Failure } from './Failure';

/** The mockup's `.seg` well the form's choices sit in. */
const segWell = 'rounded-control bg-surface p-0.5';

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
          className={segWell}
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

/** The form's kind for a card's stored trigger kind. */
const formKinds: Readonly<Record<NonNullable<TaskView['triggerKind']>, TriggerFormKind>> = {
  text: 'text',
  cardDone: 'card',
  date: 'date',
  fileChange: 'file',
};

/** The fields the chosen trigger kind asks for, with the hint under them. */
const TriggerFields = ({
  form,
  choices,
  projectName,
  invalid,
  onChange,
}: {
  readonly form: TriggerForm;
  readonly choices: ReadonlyArray<TaskView>;
  readonly projectName: string | null;
  readonly invalid: boolean;
  readonly onChange: (change: Partial<TriggerForm>) => void;
}): ReactElement | null => {
  if (form.kind === 'text') {
    return (
      <>
        <LabelledField label="What should bring it back">
          <TextField
            value={form.text}
            autoFocus
            aria-invalid={invalid}
            onChange={(event) => onChange({ text: event.target.value })}
          />
        </LabelledField>
        <span className="text-meta leading-[1.4] text-faint">
          The planning tool reads written triggers when a plan covers this area.
        </span>
      </>
    );
  }
  if (form.kind === 'card') {
    return (
      <>
        <LabelledField label="Which card">
          <SelectField
            value={form.cardId}
            aria-invalid={invalid}
            onChange={(event) => onChange({ cardId: event.target.value })}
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
    );
  }
  if (form.kind === 'date') {
    return (
      <>
        <LabelledField label="When">
          <TextField
            type="datetime-local"
            value={form.at}
            autoFocus
            aria-invalid={invalid}
            onChange={(event) => onChange({ at: event.target.value })}
          />
        </LabelledField>
        <span className="text-meta leading-[1.4] text-faint">
          Your local time. The hub moves it back by itself at that moment.
        </span>
      </>
    );
  }
  if (projectName === null) {
    return (
      <Alert tone="warn" icon={<Icon name="warn" size={15} />}>
        A file trigger watches a project&apos;s repo, and this card has no project. Give it a
        project first, or pick another trigger.
      </Alert>
    );
  }
  return (
    <>
      <LabelledField label={`Which file or folder, in the ${projectName} repo`}>
        <TextField
          className="font-mono"
          value={form.path}
          autoFocus
          aria-invalid={invalid}
          onChange={(event) => onChange({ path: event.target.value })}
        />
      </LabelledField>
      <span className="text-meta leading-[1.4] text-faint">
        A path or a glob, like <span className="font-mono">server/modules/board/**</span>. The hub
        moves it back by itself on the next change to a matching file.
      </span>
    </>
  );
};

/** The form as a card's stored trigger fills it in, or empty for a card with none. */
const formOf = (task: TaskView, firstChoice: number | undefined): TriggerForm => ({
  kind: task.triggerKind === null ? 'text' : formKinds[task.triggerKind],
  text: task.triggerKind === 'text' ? (task.triggerText ?? '') : '',
  cardId: String(task.triggerTaskId ?? firstChoice ?? ''),
  at: task.triggerAt === null ? '' : localInputValue(task.triggerAt),
  path: task.triggerPath ?? '',
});

/**
 * The question Parked asks: what brings the card back, a sentence, another card reaching Done, a
 * date, or a change to a file in the card's project.
 * The card is parked first, then the trigger is set on it: two writes. `editing` changes the
 * trigger of a card that is already parked, and so does a retry after the move landed and the
 * trigger did not (the card is parked by then, and only the trigger is sent again).
 */
export const ParkForm = ({
  task,
  data,
  projectName,
  editing,
  actions,
  onClose,
}: {
  readonly task: TaskView;
  readonly data: BoardData;
  /** The card's project, whose repository a file trigger watches; null when it has none. */
  readonly projectName: string | null;
  readonly editing: boolean;
  readonly actions: CardActions;
  readonly onClose: () => void;
}): ReactElement => {
  const choices = data.tasks.filter((card) => card.id !== task.id && !isClosed(card));
  const [form, setForm] = useState<TriggerForm>(() => formOf(task, choices[0]?.id));
  const [problem, setProblem] = useState<string | null>(null);
  // a card that is parked already takes only the trigger: it is the card's state, not the form's
  const triggerOnly = editing || task.status === 'parked';
  const edited = (change: Partial<TriggerForm>): void => {
    setForm((held) => ({ ...held, ...change }));
    setProblem(null);
  };
  const submit = async (): Promise<void> => {
    // a file trigger watches a project's repository: with no project there is nothing to send
    if (form.kind === 'file' && projectName === null) {
      return;
    }
    const built = buildTrigger(form, choices.length);
    if (built.trigger === null) {
      setProblem(built.problem);
      return;
    }
    setProblem(null);
    const done = triggerOnly
      ? await actions.patch('park', { trigger: built.trigger })
      : await actions.park(built.trigger);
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
          className={segWell}
          aria-label="It comes back to Backlog"
          value={form.kind}
          onValueChange={(kind) => edited({ kind })}
          segments={[
            { value: 'text', label: 'When something happens' },
            { value: 'card', label: 'When a card is done' },
            { value: 'date', label: 'On a date' },
            { value: 'file', label: 'When a file changes' },
          ]}
        />
      </div>
      <TriggerFields
        form={form}
        choices={choices}
        projectName={projectName}
        invalid={problem !== null}
        onChange={edited}
      />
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
