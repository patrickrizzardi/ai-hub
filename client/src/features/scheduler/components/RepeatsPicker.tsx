import type { ReactElement } from 'react';
import { useState } from 'react';

import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field } from '@/components/ui/Field';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import type { SelectOption } from '@/components/ui/Select';
import { Select } from '@/components/ui/Select';
import { TextInput } from '@/components/ui/TextInput';
import { cx } from '@/lib/cx';

import type { ScheduleDraft, ScheduleField, ScheduleProblem, SimpleRepeat } from '../logic/draft';
import { repeatLabels, simpleChoiceOf, simpleRepeats } from '../logic/draft';
import { cronWords, pickerWeekdays, shortWeekday } from '../logic/words';

/*
 * The Repeats picker (docs/mockups frame 9): the simple choices first, each with its own fields;
 * cron only behind "Advanced". It edits the draft it is given and shows the refusal under the
 * fields; the "Next run" line under it is the editor's. A phone shows the six choices as a Select
 * and makes the day toggles 44px.
 */

const timeInput = 'max-w-[132px] font-mono text-label';

const repeatOptions: ReadonlyArray<SelectOption> = simpleRepeats.map((repeat) => ({
  value: repeat,
  label: repeatLabels[repeat],
}));

const monthDayOptions: ReadonlyArray<SelectOption> = [
  ...Array.from({ length: 31 }, (_unused, index) => ({
    value: String(index + 1),
    label: String(index + 1),
  })),
  { value: 'last', label: 'Last day' },
];

interface PickerProps {
  readonly draft: ScheduleDraft;
  readonly onChange: (next: ScheduleDraft) => void;
  readonly problem: ScheduleProblem | null;
  readonly phone: boolean;
}

const invalidOf = (problem: ScheduleProblem | null, field: ScheduleField): boolean | undefined =>
  problem?.field === field ? true : undefined;

const WeekdayToggles = ({ draft, onChange, problem, phone }: PickerProps): ReactElement => (
  <Field label="On" group>
    {() => (
      <div className="flex gap-1">
        {pickerWeekdays.map((weekday) => {
          const on = draft.weekdays.includes(weekday);
          return (
            <button
              key={weekday}
              type="button"
              aria-pressed={on}
              aria-invalid={invalidOf(problem, 'weekdays')}
              onClick={() =>
                onChange({
                  ...draft,
                  weekdays: on
                    ? draft.weekdays.filter((day) => day !== weekday)
                    : [...draft.weekdays, weekday],
                })
              }
              className={cx(
                'grid h-[30px] w-[34px] place-items-center rounded-control border-0 text-label font-medium ring-1 ring-inset',
                phone && 'h-11 min-w-11 flex-1',
                on
                  ? 'bg-acc-soft text-acc ring-acc'
                  : 'bg-surface text-dim ring-control-edge hover:bg-hover hover:text-fg',
              )}
            >
              {shortWeekday(weekday)}
            </button>
          );
        })}
      </div>
    )}
  </Field>
);

const TimeField = ({
  label,
  value,
  onChange,
  invalid,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly invalid: boolean | undefined;
}): ReactElement => (
  <Field label={label}>
    {(id) => (
      <TextInput
        id={id}
        type="time"
        value={value}
        aria-invalid={invalid}
        onChange={(event) => onChange(event.target.value)}
        className={timeInput}
      />
    )}
  </Field>
);

/** The fields of the chosen simple repeat. */
const RepeatFields = ({ draft, onChange, problem, phone }: PickerProps): ReactElement => {
  const set = (changes: Partial<ScheduleDraft>): void => onChange({ ...draft, ...changes });
  switch (draft.repeat) {
    case 'once':
      return (
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Date">
            {(id) => (
              <TextInput
                id={id}
                type="date"
                value={draft.onceDate}
                aria-invalid={invalidOf(problem, 'onceDate')}
                onChange={(event) => set({ onceDate: event.target.value })}
                className="max-w-[170px]"
              />
            )}
          </Field>
          <TimeField
            label="At"
            value={draft.time}
            onChange={(time) => set({ time })}
            invalid={invalidOf(problem, 'time')}
          />
        </div>
      );
    case 'hourly':
      return (
        <div className="flex items-center gap-2 text-ui">
          <span className="text-label font-medium text-dim">At</span>
          <TextInput
            inputMode="numeric"
            aria-label="Minutes past each hour"
            aria-invalid={invalidOf(problem, 'minute')}
            value={draft.minute}
            onChange={(event) => set({ minute: event.target.value })}
            className="max-w-[60px] font-mono text-label"
          />
          <span className="text-dim">minutes past each hour</span>
        </div>
      );
    case 'everyNHours':
      return (
        <div className="flex flex-wrap items-center gap-2 text-ui">
          <span className="text-label font-medium text-dim">Every</span>
          <TextInput
            inputMode="numeric"
            aria-label="Hours between runs"
            aria-invalid={invalidOf(problem, 'hours')}
            value={draft.hours}
            onChange={(event) => set({ hours: event.target.value })}
            className="max-w-[60px] font-mono text-label"
          />
          <span className="text-dim">hours, starting at</span>
          <TextInput
            type="time"
            aria-label="Starting at"
            aria-invalid={invalidOf(problem, 'startTime')}
            value={draft.startTime}
            onChange={(event) => set({ startTime: event.target.value })}
            className="max-w-[132px] font-mono text-label"
          />
        </div>
      );
    case 'daily':
      return (
        <TimeField
          label="At"
          value={draft.time}
          onChange={(time) => set({ time })}
          invalid={invalidOf(problem, 'time')}
        />
      );
    case 'weekly':
      return (
        <div className="flex flex-wrap items-end gap-4 max-sm:items-stretch">
          <WeekdayToggles draft={draft} onChange={onChange} problem={problem} phone={phone} />
          <TimeField
            label="At"
            value={draft.time}
            onChange={(time) => set({ time })}
            invalid={invalidOf(problem, 'time')}
          />
        </div>
      );
    case 'monthly':
      return (
        <div className="grid gap-2">
          <div className="flex flex-wrap items-end gap-3">
            <Field label="On day">
              {(id) => (
                <Select
                  id={id}
                  options={monthDayOptions}
                  value={draft.dayOfMonth}
                  onValueChange={(dayOfMonth) => set({ dayOfMonth })}
                  className="w-auto min-w-[150px]"
                />
              )}
            </Field>
            <TimeField
              label="At"
              value={draft.time}
              onChange={(time) => set({ time })}
              invalid={invalidOf(problem, 'time')}
            />
          </div>
          {Number(draft.dayOfMonth) >= 29 ? (
            <p className="m-0 text-label text-dim">In shorter months it runs on the last day.</p>
          ) : null}
        </div>
      );
    default: {
      const unknown: never = draft.repeat;
      throw new Error(`Unknown repeat in ${JSON.stringify(unknown)}`);
    }
  }
};

/** The cron expression field with its reading in words. */
const AdvancedFields = ({ draft, onChange, problem }: PickerProps): ReactElement => {
  const words = problem === null ? cronWords(draft.expression) : null;
  return (
    <div className="grid gap-2.5">
      <Field label="Cron expression · minute hour day month weekday">
        {(id) => (
          <TextInput
            id={id}
            value={draft.expression}
            spellCheck={false}
            aria-invalid={invalidOf(problem, 'expression')}
            onChange={(event) => onChange({ ...draft, expression: event.target.value })}
            className="font-mono text-label"
          />
        )}
      </Field>
      {words === null ? null : (
        <p className="m-0 text-label text-prose">
          Reads as: <b className="font-medium text-fg">{words}</b>
        </p>
      )}
    </div>
  );
};

/** The six choices (a Select on a phone), the chosen one's fields and the way into cron. */
const SimpleChoices = ({ draft, onChange, problem, phone }: PickerProps): ReactElement => (
  <>
    {phone ? (
      <Select
        aria-label="Repeats"
        options={repeatOptions}
        value={draft.repeat}
        onValueChange={(repeat) => onChange({ ...draft, repeat: repeat as SimpleRepeat })}
        className="min-h-11"
      />
    ) : (
      <SegmentedControl
        aria-label="Repeats"
        framed
        wide
        segments={simpleRepeats.map((repeat) => ({
          value: repeat,
          label: repeatLabels[repeat],
        }))}
        value={draft.repeat}
        onValueChange={(repeat) => onChange({ ...draft, repeat })}
      />
    )}
    <RepeatFields draft={draft} onChange={onChange} problem={problem} phone={phone} />
    <div>
      <Button
        variant="ghost"
        size="sm"
        className="-ml-2.5"
        onClick={() => onChange({ ...draft, advanced: true })}
      >
        Advanced: use a cron expression ›
      </Button>
    </div>
  </>
);

/** The picker: the choices, the chosen one's fields, the way into cron and back, and any refusal. */
export const RepeatsPicker = ({ draft, onChange, problem, phone }: PickerProps): ReactElement => {
  const [confirmingBack, setConfirmingBack] = useState(false);

  const backToSimple = (): void => {
    const match = simpleChoiceOf(draft.expression, draft);
    if (match === null) {
      setConfirmingBack(true);
    } else {
      onChange(match);
    }
  };

  const body = draft.advanced ? (
    <>
      <div>
        <Button variant="ghost" size="sm" className="-ml-2.5" onClick={backToSimple}>
          ‹ Back to simple choices
        </Button>
      </div>
      <AdvancedFields draft={draft} onChange={onChange} problem={problem} phone={phone} />
    </>
  ) : (
    <SimpleChoices draft={draft} onChange={onChange} problem={problem} phone={phone} />
  );

  return (
    <section aria-label="Repeats" className="grid gap-3">
      <h3 className="m-0 text-label font-medium text-dim">Repeats</h3>
      {body}
      {problem === null ? null : (
        <p role="alert" className="m-0 text-small leading-normal text-crit">
          <span aria-hidden="true">✕ </span>
          {problem.message}
        </p>
      )}
      <Dialog
        open={confirmingBack}
        onOpenChange={setConfirmingBack}
        title="Replace this expression?"
        description="No simple choice says the same as this expression. Going back sets Daily at 09:00."
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmingBack(false)}>
              Keep the expression
            </Button>
            <Button
              onClick={() => {
                setConfirmingBack(false);
                onChange({ ...draft, advanced: false, repeat: 'daily', time: '09:00' });
              }}
            >
              Replace it
            </Button>
          </>
        }
      >
        <p className="m-0 font-mono text-label text-prose">{draft.expression}</p>
      </Dialog>
    </section>
  );
};
