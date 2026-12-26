import type { ReactElement, ReactNode, Ref } from 'react';
import { useEffect, useId, useRef, useState } from 'react';

import { Button } from '@/components/ui/Button';
import { Field } from '@/components/ui/Field';
import { Icon } from '@/components/ui/Icon';
import type { Segment } from '@/components/ui/SegmentedControl';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { TextArea } from '@/components/ui/TextArea';
import { TextInput } from '@/components/ui/TextInput';
import { Tooltip } from '@/components/ui/Tooltip';
import { inBackground } from '@/lib/background';
import { describeFailure } from '@/lib/failure';

import type { ApiError } from '../../library/api/http';
import { reasonsOf } from '../api/queries';
import { expiryInputValue } from '../logic/format';

/** The message a refusal gives for one field (its `path`), or null. */
export const issueFor = (error: ApiError | null, path: string): string | null =>
  error?.issues.find((issue) => issue.path === path)?.message ?? null;

/**
 * A refusal's words for the dialog's foot. An issue for a field the dialog shows (`fields`, the
 * paths it renders with `issueFor`) appears at that field, so not here; an issue for any other path
 * has no field to hang on and is worded here, so no refusal goes unseen. A 409's reasons are shown
 * by the delete flow.
 */
export const footMessage = (
  error: ApiError | null,
  fields: ReadonlyArray<string> = [],
): string | null => {
  if (error === null || reasonsOf(error).length > 0) {
    return null;
  }
  if (error.issues.length === 0) {
    return describeFailure(error).message;
  }
  const loose = error.issues.filter((issue) => !fields.includes(issue.path));
  return loose.length === 0 ? null : loose.map((issue) => issue.message).join(' ');
};

/** The cross that goes before an error's words, so colour is not the only signal (drawn in the MCP mockup). */
const ErrorCross = (): ReactElement => <span aria-hidden="true">✕ </span>;

/**
 * A refusal for the dialog's notice slot; undefined leaves the slot out. `marked` puts a ✕ before
 * the words, for a dialog whose mockup draws it.
 */
export const footAlert = (message: string | null, marked = false): ReactElement | undefined =>
  message === null ? undefined : (
    <span role="alert" className="text-small leading-[1.4] text-crit">
      {marked ? <ErrorCross /> : null}
      {message}
    </span>
  );

/**
 * The notices a dialog's foot shows, each its own line, or undefined when there are none (the
 * Dialog leaves its notice slot out then). A delete's confirm and the failure of the save or delete
 * beside it show together: the confirm never hides a failure.
 */
export const joinNotices = (
  ...parts: ReadonlyArray<ReactNode | undefined>
): ReactElement | undefined => {
  const shown = parts.filter((part) => part !== undefined && part !== null && part !== false);
  return shown.length === 0 ? undefined : (
    <div className="grid gap-2">
      {shown.map((part, index) => (
        <div key={index}>{part}</div>
      ))}
    </div>
  );
};

/**
 * What a refusal that no single field owns says, as one alert: the hub's message and any issue it
 * lists by path, for a screen with no field to hang them on (an import's whole body).
 */
export const refusalAlert = (error: ApiError | null): ReactElement | undefined => {
  if (error === null) {
    return undefined;
  }
  const issues = error.issues.map((issue) => issue.message);
  const lead = error.issues.length > 0 ? error.message : describeFailure(error).message;
  return (
    <div role="alert" className="grid gap-1 text-small leading-[1.4] text-crit">
      <span>{lead}</span>
      {issues.length === 0 ? null : (
        <ul className="m-0 grid gap-0.5 pl-4">
          {issues.map((issue, index) => (
            <li key={index}>{issue}</li>
          ))}
        </ul>
      )}
    </div>
  );
};

export const FieldError = ({
  message,
  id,
  marked = false,
}: {
  readonly message: string | null;
  /** For the input that names this message as its description (`aria-describedby`). */
  readonly id?: string;
  /** A ✕ before the words, for a dialog whose mockup draws it. */
  readonly marked?: boolean;
}): ReactElement | null =>
  message === null ? null : (
    <span id={id} role="alert" className="text-small leading-[1.4] text-crit">
      {marked ? <ErrorCross /> : null}
      {message}
    </span>
  );

export const Hint = ({
  children,
  id,
}: {
  readonly children: ReactNode;
  /** For a control that names this line as its description. */
  readonly id?: string;
}): ReactElement => (
  <span id={id} className="text-small leading-[1.4] text-dim">
    {children}
  </span>
);

const lineCount = (value: string): number => (value === '' ? 0 : value.split('\n').length);

/**
 * A multi-line value: the text box, a "Read from a file" link (the file is read here in the
 * browser), and a hint. The value lives only in the dialog that holds it, which forgets it when it
 * closes.
 */
export const ValueField = ({
  label,
  value,
  onChange,
  hint,
  error,
  optional = false,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly hint: ReactNode;
  readonly error: string | null;
  readonly optional?: boolean;
}): ReactElement => {
  const picker = useRef<HTMLInputElement>(null);
  return (
    <Field
      label={label}
      optional={optional}
      aside={
        <>
          <button
            type="button"
            onClick={() => picker.current?.click()}
            className="cursor-pointer border-0 bg-transparent p-0 text-label font-medium text-acc hover:text-acc-2"
          >
            Read from a file
          </button>
          <input
            ref={picker}
            type="file"
            hidden
            aria-hidden="true"
            tabIndex={-1}
            onChange={(event) => {
              const [file] = event.target.files ?? [];
              event.target.value = '';
              if (file !== undefined) {
                inBackground(file.text().then(onChange));
              }
            }}
          />
        </>
      }
    >
      {(id) => (
        <>
          <TextArea
            id={id}
            value={value}
            onChange={(event) => onChange(event.target.value)}
            minHeight={96}
            maxHeight={320}
            spellCheck={false}
            autoComplete="off"
            aria-invalid={error === null ? undefined : true}
          />
          <FieldError message={error} />
          <Hint>
            {lineCount(value) > 1
              ? `${lineCount(value)} lines · line breaks are kept exactly. `
              : ''}
            {hint}
          </Hint>
        </>
      )}
    </Field>
  );
};

/** A one-line token: typed as a password, so it never shows on screen as it is entered. */
export const TokenField = ({
  label,
  value,
  onChange,
  hint,
  error,
  optional = false,
  markError = false,
  inputRef,
}: {
  /** For a caller that moves focus to the field. */
  readonly inputRef?: Ref<HTMLInputElement>;
  /** A ✕ before the error's words, for a dialog whose mockup draws it. */
  readonly markError?: boolean;
  readonly label: ReactNode;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly hint: ReactNode;
  readonly error: string | null;
  readonly optional?: boolean;
}): ReactElement => (
  <Field label={label} optional={optional}>
    {(id) => (
      <>
        <TextInput
          id={id}
          ref={inputRef}
          type="password"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          autoComplete="new-password"
          spellCheck={false}
          className="font-mono text-ui"
          aria-invalid={error === null ? undefined : true}
          aria-describedby={error === null ? undefined : `${id}-note`}
        />
        <FieldError id={`${id}-note`} message={error} marked={markError} />
        <Hint>{hint}</Hint>
      </>
    )}
  </Field>
);

/**
 * The optional expiry: a day, saved as midnight UTC. `label` and `hint` let a dialog say what an
 * empty box does there (clears it in Edit, keeps it in Replace).
 */
export const ExpiryField = ({
  value,
  onChange,
  error,
  label = 'Expires',
  hint = 'Flagged on the Secrets page 30 days ahead.',
}: {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly error: string | null;
  readonly label?: string;
  readonly hint?: ReactNode;
}): ReactElement => (
  <div className="w-[260px] max-w-full">
    <Field label={label} optional>
      {(id) => (
        <>
          <TextInput
            id={id}
            type="date"
            value={value}
            onChange={(event) => onChange(event.target.value)}
            aria-invalid={error === null ? undefined : true}
          />
          <FieldError message={error} />
          <Hint>{hint}</Hint>
        </>
      )}
    </Field>
  </div>
);

type Kind = 'secret' | 'plain';

const kindSegments: ReadonlyArray<Segment<Kind>> = [
  { value: 'secret', label: 'Secret', tip: 'Hidden in agents’ output, never shown here' },
  { value: 'plain', label: 'Plain', tip: 'Plain config: shown here, not hidden in agents’ output' },
];

/**
 * Secret or plain config for a project variable. A plain variable is shown on the Secrets page and
 * is not hidden in agents' output; a secret is hidden there and never shown. `compact` is the
 * import row's control, which carries no label above it.
 */
export const KindChoice = ({
  plain,
  onChange,
  name = 'Kind',
}: {
  readonly plain: boolean;
  readonly onChange: (plain: boolean) => void;
  /** The group's name for a screen reader; an import row names its variable. */
  readonly name?: string;
}): ReactElement => (
  <SegmentedControl<Kind>
    aria-label={name}
    framed
    segments={kindSegments}
    value={plain ? 'plain' : 'secret'}
    onValueChange={(next) => onChange(next === 'plain')}
  />
);

/** What the Kind field says: the kind chosen, or, once it differs from the saved one, the flip. */
const kindHint = (plain: boolean, saved: boolean | undefined): string => {
  if (saved !== undefined && saved !== plain) {
    return plain
      ? 'Agents’ output stops hiding this value from the next turn, and it is shown on this page.'
      : 'Agents’ output starts hiding this value from the next turn, and it is no longer shown on this page.';
  }
  return plain
    ? 'Plain config, such as a region or a database name: shown on this page, not hidden in agents’ output.'
    : 'A secret: hidden in agents’ output, never shown on this page.';
};

/**
 * The Kind field of the add and edit dialogs. `saved` is the kind a variable is stored as (edit);
 * once the choice differs from it, the line under the control says what the flip does and when.
 */
export const KindField = ({
  plain,
  onChange,
  saved,
}: {
  readonly plain: boolean;
  readonly onChange: (plain: boolean) => void;
  readonly saved?: boolean;
}): ReactElement => (
  <div className="grid gap-[7px]">
    <span aria-hidden="true" className="text-label font-medium text-dim">
      Kind
    </span>
    <KindChoice plain={plain} onChange={onChange} />
    <Hint>{kindHint(plain, saved)}</Hint>
  </div>
);

/**
 * The amber well that says the agents of a project can read what is saved here. A secret is masked
 * in transcripts and logs; plain config is not.
 */
export const ReadableNotice = ({
  project,
  plain = false,
  children = 'Use a dev or test key.',
}: {
  readonly project: string;
  readonly plain?: boolean;
  /** What to do about it, after the heads-up; the masking line follows it for a secret. */
  readonly children?: ReactNode;
}): ReactElement => (
  <div
    role="note"
    className="flex items-start gap-2.5 rounded-control bg-warn-wash px-3 py-2.5 text-ui leading-normal text-warn ring-1 ring-warn-hair ring-inset"
  >
    <Icon name="warn" size={15} className="mt-0.5" />
    <span>
      <b className="font-semibold">Agents in {project} can read this value.</b>{' '}
      <span className="text-fg">
        {plain ? (
          'It is not masked in transcripts and logs, and this page shows it.'
        ) : (
          <>{children} It is masked in transcripts and logs.</>
        )}
      </span>
    </span>
  </div>
);

/**
 * A delete in a dialog's foot, in two steps: the first press asks, the second sends. A refusal
 * (409) turns the button off with the hub's reasons on hover and focus, and the same reasons show
 * as text in the dialog's notice slot, so a phone reads them without hovering.
 *
 * Focus follows each swap, since the button that held it is replaced: asking moves it to "Keep it"
 * (never onto the button that deletes, so a second Enter does not), which carries the warning as
 * its description; keeping it moves it back to Delete; a refusal moves it to the reasons. While the
 * delete is on its way the confirm stays focusable (`aria-disabled`).
 */
export const useDeleteFlow = ({
  thing,
  pending,
  locked = false,
  adviceFor,
  error,
  onDelete,
  warning,
  confirmLabel,
}: {
  /** What is deleted, as the confirm names it: "NPM_TOKEN", "the GitHub token". */
  readonly thing: string;
  readonly warning?: ReactNode;
  readonly confirmLabel?: string;
  readonly pending: boolean;
  /** The dialog's other write is on its way: Delete waits for it (`aria-disabled`). */
  readonly locked?: boolean;
  /** What to do next for one of the hub's reasons for a refusal, or null when it says so itself. */
  readonly adviceFor?: (reason: string) => string | null;
  readonly error: ApiError | null;
  readonly onDelete: () => void;
}): { readonly button: ReactElement; readonly notice: ReactElement | null } => {
  const [asking, setAsking] = useState(false);
  const warningId = useId();
  const deleteButton = useRef<HTMLButtonElement>(null);
  const keepButton = useRef<HTMLButtonElement>(null);
  const refusal = useRef<HTMLDivElement>(null);
  const wasAsking = useRef(false);
  const reasons = reasonsOf(error);
  const refused = reasons.length > 0;
  useEffect(() => {
    if (asking) {
      keepButton.current?.focus();
    } else if (wasAsking.current) {
      deleteButton.current?.focus();
    }
    wasAsking.current = asking;
  }, [asking]);
  useEffect(() => {
    if (refused) {
      refusal.current?.focus();
    }
  }, [refused]);
  if (refused) {
    return {
      button: (
        <Tooltip content={reasons.join(' ')}>
          {/* a disabled button takes no pointer or focus, so the wrapper carries the tooltip, and the
              name and state a focus stop needs */}
          <span
            role="button"
            tabIndex={0}
            aria-disabled="true"
            aria-label="Delete, unavailable"
            className="mr-auto inline-flex rounded-control"
          >
            <Button variant="danger" disabled aria-hidden="true" tabIndex={-1}>
              Delete
            </Button>
          </span>
        </Tooltip>
      ),
      notice: (
        <div
          ref={refusal}
          tabIndex={-1}
          role="alert"
          className="grid gap-1 text-small leading-[1.45] text-dim outline-none"
        >
          <b className="font-medium text-fg">{thing} can’t be deleted:</b>
          <ul className="m-0 grid gap-0.5 pl-4">
            {reasons.map((reason) => {
              const advice = adviceFor?.(reason) ?? null;
              return (
                <li key={reason}>
                  {reason}
                  {advice === null ? null : <> {advice}</>}
                </li>
              );
            })}
          </ul>
        </div>
      ),
    };
  }
  if (!asking) {
    return {
      button: (
        <Button
          ref={deleteButton}
          variant="danger"
          className="mr-auto"
          aria-disabled={locked}
          onClick={() => {
            if (!locked) {
              setAsking(true);
            }
          }}
        >
          Delete
        </Button>
      ),
      notice: null,
    };
  }
  return {
    button: (
      <span className="mr-auto flex max-w-full flex-wrap gap-2">
        <Button
          variant="danger-solid"
          aria-disabled={pending || locked}
          onClick={() => {
            if (!pending && !locked) {
              onDelete();
            }
          }}
        >
          {pending ? 'Deleting…' : (confirmLabel ?? `Delete ${thing}`)}
        </Button>
        <Button
          ref={keepButton}
          variant="ghost"
          aria-describedby={warningId}
          onClick={() => setAsking(false)}
        >
          Keep it
        </Button>
      </span>
    ),
    notice:
      warning === undefined ? (
        <p id={warningId} role="status" className="m-0 text-small leading-[1.45] text-warn">
          Deleting {thing} cannot be undone, and its value is gone with it.
        </p>
      ) : (
        <div
          id={warningId}
          role="alert"
          className="flex items-start gap-2.5 rounded-control bg-warn-wash px-3 py-2.5 text-ui leading-normal text-warn ring-1 ring-warn-hair ring-inset"
        >
          <Icon name="warn" size={14} className="mt-0.5 flex-none" />
          <span>{warning}</span>
        </div>
      ),
  };
};

/** The expiry as the date input holds it, and whether the owner changed it. */
export const expiryDraft = (saved: string | null, day: string): boolean =>
  expiryInputValue(saved) !== day;
