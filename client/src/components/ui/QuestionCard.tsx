import type { KeyboardEvent, ReactElement } from 'react';
import { Fragment, useEffect, useId, useRef, useState } from 'react';

import { cx } from '@/lib/cx';

import { Button } from './Button';
import { Markdown } from './Markdown';

/** Pick one, pick any, or write an answer. */
export type QuestionKind = 'choice' | 'multi' | 'open';

/** What the owner chose: the agent's options by index, and their own words (Other, or the whole answer). */
export interface QuestionPick {
  readonly picked: ReadonlyArray<number>;
  readonly text: string | null;
}

export type QuestionStatus =
  | { readonly state: 'open' }
  | ({ readonly state: 'answered'; readonly at: string } & QuestionPick)
  /** The agent stopped waiting before an answer: `reason` says why, in a sentence. */
  | { readonly state: 'closed'; readonly at: string; readonly reason: string };

interface QuestionCardProps {
  /** The asking agent: "planner". */
  readonly agent: string;
  readonly kind: QuestionKind;
  readonly question: string;
  /** The agent's own options; Other is added here, never passed. Empty for `open`. */
  readonly options: ReadonlyArray<string>;
  readonly status: QuestionStatus;
  readonly onSubmit: (answer: QuestionPick) => void;
  /** The answer is on its way: Submit holds. */
  readonly pending?: boolean;
  /** Why the last Submit was refused, in a sentence. */
  readonly error?: string | null;
}

const kindLabels: Record<QuestionKind, string> = {
  choice: 'Pick one',
  multi: 'Pick any',
  open: 'Write an answer',
};

/** The head's mono caps line: what state it is in, who asked, what kind, and for a closed card when. */
const headClass =
  'flex flex-wrap items-center gap-2 px-3 pt-2.5 font-mono text-micro leading-none font-medium tracking-[0.06em] uppercase';
const fromClass = 'font-sans text-small font-normal tracking-[0.02em] text-dim normal-case';

/** The cyan dot whose ring swells while the agent waits on you; still for reduced motion. */
export const WaitPulse = (): ReactElement => (
  <span
    aria-hidden="true"
    className="size-[7px] flex-none animate-wait-pulse rounded-round bg-acc motion-reduce:animate-none"
  />
);

const textBoxClass =
  'w-full resize-y rounded-control border border-control-edge bg-bg px-2.5 py-[9px] font-sans text-body leading-normal text-fg placeholder:text-placeholder focus-visible:border-acc focus-visible:shadow-[0_0_0_2px_var(--color-acc-soft)] focus-visible:outline-none';

// The question above the options or the box: the agent's markdown at the card's reading weight.
const openQuestionClass = 'block w-full px-3 pt-2 font-medium text-pretty text-fg';

/** One option row: a native radio or checkbox, drawn as the mockup's round dot or square tick. */
const OptionRow = ({
  type,
  name,
  checked,
  onChange,
  controls,
  children,
}: {
  readonly type: 'radio' | 'checkbox';
  readonly name: string;
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
  /** The box an Other row opens. */
  readonly controls?: string;
  readonly children: ReactElement | string;
}): ReactElement => (
  <label
    className={cx(
      'group relative flex min-h-[58px] cursor-pointer items-center gap-2.5 rounded-control border border-line bg-bg px-2.5 py-2 text-row leading-[1.35] text-fg',
      'hover:border-line-strong hover:bg-hover has-checked:border-acc-edge has-checked:bg-acc-tint',
      'has-focus-visible:outline-2 has-focus-visible:outline-offset-1 has-focus-visible:outline-acc',
      '@max-[480px]:min-h-[66px] @max-[480px]:text-body',
    )}
  >
    <input
      type={type}
      name={name}
      checked={checked}
      onChange={(event) => onChange(event.currentTarget.checked)}
      {...(controls === undefined ? {} : { 'aria-controls': controls })}
      className="pointer-events-none absolute m-0 size-px opacity-0"
    />
    <span
      aria-hidden="true"
      className={cx(
        'box-border grid size-4 flex-none place-items-center border-[1.5px] border-control-edge bg-surface',
        type === 'radio'
          ? 'rounded-round group-has-checked:border-acc'
          : 'rounded-chip group-has-checked:border-acc group-has-checked:bg-acc',
      )}
    >
      {type === 'radio' ? (
        <span className="hidden size-[7px] rounded-round bg-acc group-has-checked:block" />
      ) : (
        <span className="hidden h-2 w-1 -translate-y-px rotate-45 border-r-2 border-b-2 border-on-acc group-has-checked:block" />
      )}
    </span>
    <span className="min-w-0 flex-1">{children}</span>
  </label>
);

/** Whether the form can be sent, and the line beside Submit that says so, or says what is missing. */
const formState = ({
  kind,
  agent,
  picked,
  other,
  typed,
}: {
  readonly kind: QuestionKind;
  readonly agent: string;
  /** One of the agent's options is chosen. */
  readonly picked: boolean;
  /** Other is chosen. */
  readonly other: boolean;
  /** The box holds words. */
  readonly typed: boolean;
}): { readonly ready: boolean; readonly need: string } => {
  if (kind === 'open') {
    return typed
      ? { ready: true, need: 'Ctrl+Enter submits' }
      : { ready: false, need: 'Type your answer to submit' };
  }
  if ((picked || other) && (!other || typed)) {
    return { ready: true, need: `${agent} continues when you submit` };
  }
  if (other) {
    return { ready: false, need: 'Type your answer to submit' };
  }
  return { ready: false, need: kind === 'multi' ? 'Pick one or more' : 'Pick an option' };
};

/** The agent's question as a live form: options (or a box), and Submit once it can be sent. */
const OpenCard = ({
  agent,
  kind,
  question,
  options,
  onSubmit,
  pending = false,
  error = null,
}: Omit<QuestionCardProps, 'status'>): ReactElement => {
  const id = useId();
  const textId = `${id}-text`;
  const otherId = `${id}-other`;
  const boxId = `${id}-box`;
  const [picked, setPicked] = useState<ReadonlyArray<number>>([]);
  const [other, setOther] = useState(false);
  const [typed, setTyped] = useState('');
  const box = useRef<HTMLTextAreaElement>(null);
  // set when the owner ticks Other, so the box that opens under it takes the focus once it shows
  const [focusBox, setFocusBox] = useState(false);
  useEffect(() => {
    if (focusBox) {
      box.current?.focus();
      setFocusBox(false);
    }
  }, [focusBox]);

  const words = typed.trim();
  const { ready, need } = formState({
    kind,
    agent,
    picked: picked.length > 0,
    other,
    typed: words !== '',
  });

  const submit = (): void => {
    if (!ready || pending) {
      return;
    }
    onSubmit(
      kind === 'open'
        ? { picked: [], text: words }
        : { picked: [...picked].sort((a, b) => a - b), text: other ? words : null },
    );
  };
  // Ctrl+Enter in a box submits, the same as the message box
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      submit();
    }
  };
  const openOther = (): void => {
    setOther(true);
    setFocusBox(true);
  };

  const type = kind === 'multi' ? 'checkbox' : 'radio';
  const name = `${id}-opt`;
  return (
    <form
      aria-labelledby={textId}
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
      className="ml-6 grid min-w-0 rounded-control border border-acc-hair bg-surface @max-[480px]:ml-0"
    >
      <div className={headClass}>
        <span className="inline-flex items-center gap-[7px] text-acc">
          <WaitPulse />
          Waiting on you
        </span>
        <span className={fromClass}>{agent} asked</span>
        <span className="ml-auto text-faint">{kindLabels[kind]}</span>
      </div>
      {kind === 'open' ? (
        <>
          <div id={textId} className={openQuestionClass}>
            <Markdown source={question} size="bubble" />
          </div>
          <div className="grid gap-1.5 p-3">
            <label htmlFor={boxId} className="text-small leading-none font-medium text-dim">
              Your answer
            </label>
            <textarea
              id={boxId}
              rows={4}
              placeholder="Type your answer"
              value={typed}
              onChange={(event) => setTyped(event.currentTarget.value)}
              onKeyDown={onKeyDown}
              className={cx(textBoxClass, 'min-h-24')}
            />
          </div>
        </>
      ) : (
        <>
          <div id={textId} className={openQuestionClass}>
            <Markdown source={question} size="bubble" />
          </div>
          <fieldset aria-labelledby={textId} className="m-0 min-w-0 border-0 p-0">
            <div className="grid gap-1.5 p-3">
              {options.map((option, index) => (
                <OptionRow
                  // the hub refuses two options that read the same, so each one's words are its own
                  key={option}
                  type={type}
                  name={name}
                  checked={picked.includes(index)}
                  onChange={(checked) => {
                    if (kind === 'choice') {
                      setPicked([index]);
                      // another pick hides the box; what was typed stays, in case Other comes back
                      setOther(false);
                    } else {
                      setPicked(
                        checked ? [...picked, index] : picked.filter((held) => held !== index),
                      );
                    }
                  }}
                >
                  <Markdown source={option} size="inline" />
                </OptionRow>
              ))}
              <OptionRow
                type={type}
                name={name}
                checked={other}
                controls={otherId}
                onChange={(checked) => {
                  if (kind === 'choice') {
                    setPicked([]);
                  }
                  if (checked) {
                    openOther();
                  } else {
                    setOther(false);
                  }
                }}
              >
                <>
                  Other <span className="ml-0.5 text-small text-faint">write your own</span>
                </>
              </OptionRow>
              <div
                id={otherId}
                hidden={!other}
                className="grid gap-1.5 py-0.5 pl-9 @max-[480px]:pl-0"
              >
                <label htmlFor={boxId} className="text-small leading-none font-medium text-dim">
                  Your answer
                </label>
                <textarea
                  ref={box}
                  id={boxId}
                  rows={2}
                  placeholder="Type your answer"
                  value={typed}
                  onChange={(event) => setTyped(event.currentTarget.value)}
                  onKeyDown={onKeyDown}
                  className={cx(textBoxClass, 'min-h-16')}
                />
              </div>
            </div>
          </fieldset>
        </>
      )}
      <div className="flex flex-wrap items-center gap-2.5 border-t border-line px-3 py-2.5">
        <span
          aria-live="polite"
          className={cx('min-w-0 flex-1 text-small', error === null ? 'text-faint' : 'text-warn')}
        >
          {error ?? need}
        </span>
        <Button
          type="submit"
          disabled={!ready}
          aria-disabled={pending ? true : undefined}
          className="ml-auto min-h-[34px] @max-[480px]:min-h-[46px] @max-[480px]:px-[18px]"
        >
          Submit
        </Button>
      </div>
    </form>
  );
};

/**
 * The answer on one line: the options picked, then Other with the owner's words, set in italics.
 * The options and the words are markdown set inline; `plain` is the same answer as written.
 */
const answerLine = ({
  kind,
  options,
  picked,
  text,
}: { readonly kind: QuestionKind; readonly options: ReadonlyArray<string> } & QuestionPick): {
  readonly plain: string;
  readonly shown: ReactElement;
} => {
  if (kind === 'open') {
    return {
      plain: text ?? '',
      shown: (
        <i className="text-prose">
          <Markdown source={text ?? ''} size="inline" />
        </i>
      ),
    };
  }
  const named = picked.map((index) => options[index] ?? '');
  const parts = text === null ? named : [...named, `Other: ${text}`];
  return {
    plain: parts.join(', '),
    shown: (
      <>
        {named.map((name, index) => (
          // two picks can never share words (the hub refuses duplicate options), so the words key it
          <Fragment key={name}>
            {index > 0 ? ', ' : ''}
            <Markdown source={name} size="inline" />
          </Fragment>
        ))}
        {text === null ? null : (
          <>
            {named.length > 0 ? ', ' : ''}Other:{' '}
            <i className="text-prose">
              <Markdown source={text} size="inline" />
            </i>
          </>
        )}
      </>
    ),
  };
};

/** The question folded down to one line once it is no longer open: answered, or closed unanswered. */
const DoneCard = ({
  agent,
  kind,
  question,
  options,
  status,
}: Omit<QuestionCardProps, 'onSubmit' | 'status'> & {
  readonly status: Exclude<QuestionStatus, { state: 'open' }>;
}): ReactElement => {
  const id = useId();
  const askedId = `${id}-asked`;
  const textId = `${id}-text`;
  const stateId = `${id}-state`;
  const answered = status.state === 'answered';
  const line =
    status.state === 'answered'
      ? answerLine({ kind, options, ...status })
      : { plain: status.reason, shown: <span className="text-dim">{status.reason}</span> };
  return (
    <div
      role="group"
      aria-labelledby={`${askedId} ${textId} ${stateId}`}
      className="ml-6 grid min-w-0 rounded-control border border-line bg-transparent @max-[480px]:ml-0"
    >
      <div className={headClass}>
        <span className="inline-flex items-center gap-[7px] text-dim">
          {answered ? (
            <span aria-hidden="true" className="grid size-3 place-items-center">
              <span className="h-[7px] w-[3.5px] -translate-y-px rotate-45 border-r-[1.5px] border-b-[1.5px] border-ok" />
            </span>
          ) : null}
          <span id={stateId}>{answered ? 'Answered' : 'Not answered'}</span>
        </span>
        <span id={askedId} className={fromClass}>
          {agent} asked
        </span>
        <span className="ml-auto text-faint">{kindLabels[kind]}</span>
        <time className="ml-auto font-mono text-micro font-normal tracking-normal text-faint normal-case">
          {status.at}
        </time>
      </div>
      <div id={textId} className="px-3 pt-[7px] text-dim">
        <Markdown source={question} size="bubble" />
      </div>
      <p
        className="m-0 truncate px-3 pt-1 pb-2.5 text-row leading-normal text-fg"
        title={line.plain}
      >
        {answered ? <span className="mr-1.5 text-small text-faint">You</span> : null}
        {line.shown}
      </p>
    </div>
  );
};

/**
 * An agent stopped to ask you something: a card in its conversation, right where it stopped. Open,
 * it is a form (pick one, pick any, or write an answer, with Other always last and a box for your
 * own words); once answered or closed it folds down to the question and the answer on one line.
 * Wrapped in its own container, so a narrow pane gets the phone layout at any window width.
 */
export const QuestionCard = ({ status, ...props }: QuestionCardProps): ReactElement => (
  <div className="@container min-w-0">
    {status.state === 'open' ? <OpenCard {...props} /> : <DoneCard {...props} status={status} />}
  </div>
);
