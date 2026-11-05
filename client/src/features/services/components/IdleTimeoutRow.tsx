import type { ReactElement } from 'react';
import { useId, useState } from 'react';

import type { ServicesView } from '@shared/validation/Services';
import { idleMinutesSpec } from '@shared/validation/Services';

import { TextInput } from '@/components/ui/TextInput';

import { EditorStrip } from '../../settings/components/EditorStrip';
import { LedgerRow, ledgerWide } from '../../settings/components/LedgerRow';
import { readingOf, refusalText } from '../../settings/logic/settingsText';
import type { Draft, SettingEditor } from '../../settings/useSettingEditor';
import { useUpdateIdleMinutes } from '../api/queries';

const mono = 'font-mono';
const label = 'Idle timeout';

/** The timeout's editing, shaped as a Limits row's so the ledger row and its strip read the same. */
const useIdleEditor = (): SettingEditor => {
  const update = useUpdateIdleMinutes();
  const [draft, setDraft] = useState<Draft | undefined>(undefined);
  return {
    draft,
    open: (next) => {
      update.reset();
      setDraft(next);
    },
    change: (next) => {
      if (update.isError) {
        update.reset();
      }
      setDraft(next);
    },
    cancel: () => {
      update.reset();
      setDraft(undefined);
    },
    save: (value) => {
      update.mutate(Number(value), {
        onSuccess: () => {
          setDraft(undefined);
        },
      });
    },
    useDefault: () => {
      update.mutate(null);
    },
    refusal: update.isError ? refusalText(update.error) : undefined,
    busy: update.isPending,
  };
};

const minutes = (value: number): string => (value === 0 ? 'Off' : `${value} min`);

const IdleEditor = ({
  current,
  draft,
  editor,
}: {
  readonly current: number;
  readonly draft: Draft;
  readonly editor: SettingEditor;
}): ReactElement => {
  const fieldId = useId();
  const hintId = useId();
  const errorId = useId();
  const typed = draft.draft.trim();
  const valid = /^\d+$/.test(typed);
  // what the field says as the owner types: the hub's refusal, else a value that is no number
  const problem =
    editor.refusal ??
    (valid || typed === ''
      ? undefined
      : 'Type whole minutes, digits only, or 0 to keep them running.');
  const refused = problem !== undefined;
  const save = (): void => {
    if (valid && !editor.busy) {
      editor.save(Number(typed));
    }
  };
  const changed = valid && Number(typed) !== current && editor.refusal === undefined;
  return (
    <EditorStrip
      canSave={valid}
      busy={editor.busy}
      onSave={save}
      onCancel={editor.cancel}
      field={
        <div className="flex flex-col gap-1.5">
          <div className="flex flex-col gap-2 max-sm:mt-1 sm:flex-row sm:items-center sm:gap-2.5">
            <label htmlFor={fieldId} className="text-label leading-normal text-dim">
              New value
            </label>
            <div className="flex items-center gap-2.5">
              <div className="w-[140px] flex-none sm:w-[120px]">
                <TextInput
                  id={fieldId}
                  aria-describedby={refused ? `${errorId} ${hintId}` : hintId}
                  aria-invalid={refused}
                  inputMode="numeric"
                  value={draft.draft}
                  readOnly={editor.busy}
                  aria-disabled={editor.busy}
                  className={`${mono} py-2! leading-[1.4]! ring-acc-edge! aria-invalid:ring-crit! max-sm:h-11 max-sm:py-0! max-sm:text-[16px]!`}
                  onChange={(event) => {
                    editor.change({ ...draft, draft: event.target.value });
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      save();
                    }
                  }}
                />
              </div>
              <span className="text-label text-dim">minutes</span>
            </div>
          </div>
          {refused ? (
            <div id={errorId} role="alert" className="text-label leading-[1.4] text-crit">
              {problem}
            </div>
          ) : null}
        </div>
      }
      hint={
        <div id={hintId} className="flex flex-col gap-0.5 text-label leading-[1.4]">
          {changed ? (
            <span className="text-prose">
              <span className={mono}>{minutes(current)}</span> →{' '}
              <span className={`${mono} font-medium text-fg`}>{minutes(Number(typed))}</span> ·
              stored here once saved
            </span>
          ) : (
            <span className="text-prose">
              Still in force: <span className={mono}>{minutes(current)}</span>
            </span>
          )}
          <span className="text-small text-dim">
            Whole minutes from {idleMinutesSpec.min} to {idleMinutesSpec.max}, or 0 to keep them
            running. A running instance picks up the new timeout when its last session ends.
          </span>
        </div>
      }
    />
  );
};

/**
 * The idle timeout as one row of the Limits ledger: the value in force, where it comes from, and an
 * editor strip under the row. A save sends the one field and the answer replaces the page's copy.
 */
export const IdleTimeoutRow = ({
  setting,
}: {
  readonly setting: ServicesView['idleMinutes'];
}): ReactElement => {
  const editor = useIdleEditor();
  const { value, source } = setting;
  const builtIn = <span className={mono}>{setting.fallback} min</span>;
  const reading = value >= 60 ? readingOf(value * 60) : null;
  let detail: ReactElement | string = 'Built in, until a value is saved here';
  if (source === 'stored') {
    detail = <>Saved here · built-in {builtIn}</>;
  } else if (source === 'environment') {
    detail = (
      <>
        <span className={`${mono} text-prose`}>{idleMinutesSpec.env}</span> · built-in {builtIn}
      </>
    );
  }
  return (
    <LedgerRow
      label={label}
      description="How long an instance keeps running after the last session or terminal using it ends. Then it stops; its data stays."
      force={
        <>
          <div className={`${mono} text-[15px] leading-[1.4] font-medium`}>
            {value === 0 ? 'Off' : `${value} min`}
          </div>
          {value === 0 || reading !== null ? (
            <div className={`text-small leading-normal text-dim ${ledgerWide}`}>
              {value === 0 ? 'never stops one' : reading}
            </div>
          ) : null}
        </>
      }
      source={source}
      detail={detail}
      phoneDetail={source === 'default' ? 'Built in' : detail}
      editor={editor}
      editorBody={
        editor.draft === undefined ? null : (
          <IdleEditor current={value} draft={editor.draft} editor={editor} />
        )
      }
      onEdit={() => {
        editor.open({ draft: String(value), off: false });
      }}
    />
  );
};
