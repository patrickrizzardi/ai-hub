import type { ReactElement } from 'react';
import { useId, useState } from 'react';

import type { Step, StepAnswer } from '@shared/validation/Walkthrough';

import { OptionRow, OtherOption } from '@/components/ui/ChoiceRows';
import { Markdown } from '@/components/ui/Markdown';
import { cx } from '@/lib/cx';

export interface QuestionFormState {
  readonly picked: number | null;
  readonly other: boolean;
  readonly typed: string;
}

export const emptyQuestionForm: QuestionFormState = { picked: null, other: false, typed: '' };

export const answerOf = (form: QuestionFormState): StepAnswer | null => {
  const words = form.typed.trim();
  if (form.other) {
    return words === '' ? null : { picked: null, text: words };
  }
  return form.picked === null ? null : { picked: form.picked, text: null };
};

export const questionNeed = (form: QuestionFormState): string => {
  if (form.other && form.typed.trim() === '') {
    return 'Type your answer to continue.';
  }
  return form.picked === null && !form.other ? 'Pick an option to continue.' : '';
};

const goesToWords = (goTo: string | null): string =>
  goTo === null ? 'The agent picks the next step.' : `Goes to step ${goTo.toUpperCase()}.`;

export const StepQuestionForm = ({
  step,
  form,
  onChange,
  onSubmit,
  disabled,
}: {
  readonly step: Step;
  readonly form: QuestionFormState;
  readonly onChange: (form: QuestionFormState) => void;
  readonly onSubmit: () => void;
  readonly disabled: boolean;
}): ReactElement | null => {
  const id = useId();
  const [boxId] = useState(() => `${id}-box`);
  if (step.question === null) {
    return null;
  }
  return (
    <fieldset
      disabled={disabled}
      aria-labelledby={`${id}-text`}
      className="m-0 mt-1 mb-0 ml-[34px] grid max-w-[calc(34em+2px)] min-w-0 gap-1.5 border-0 p-0 @max-[479px]/wt:ml-0"
    >
      <div
        id={`${id}-text`}
        className={cx(
          'text-fg [&:not(:empty)]:mb-1',
          step.question.text.trim() === step.body.trim() && 'sr-only',
        )}
      >
        <Markdown source={step.question.text} size="bubble" />
      </div>
      {step.question.options.map((option, index) => (
        <OptionRow
          key={option.label}
          type="radio"
          name={`${id}-opt`}
          checked={form.picked === index && !form.other}
          onChange={() => onChange({ ...form, picked: index, other: false })}
        >
          <>
            <Markdown source={option.label} size="inline" />
            <span className="mt-0.5 block text-small text-dim">{goesToWords(option.goTo)}</span>
          </>
        </OptionRow>
      ))}
      <OtherOption
        type="radio"
        name={`${id}-opt`}
        checked={form.other}
        boxId={boxId}
        text={form.typed}
        onText={(typed) => onChange({ ...form, typed })}
        onSubmit={onSubmit}
        onToggle={(checked) =>
          onChange({ ...form, other: checked, picked: checked ? null : form.picked })
        }
      />
    </fieldset>
  );
};
