import type { ReactElement } from 'react';
import { useId } from 'react';

import type { HubSetting, HubSettingName } from '@shared/validation/HubSettings';
import { hubSettingSpecs } from '@shared/validation/HubSettings';

import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { TextInput } from '@/components/ui/TextInput';

import { allowedRange, settingTexts } from '../logic/settingsText';
import type { Draft, SettingEditor } from '../useSettingEditor';
import { isUnsaved } from '../useSettingEditor';
import { EditorStrip } from './EditorStrip';

const wholeOrDecimal = /^-?\d+(\.\d+)?$/;

const mono = 'font-mono';

/** What the editor says about the change: the arrow from the value in force to the typed one, or what stays in force. */
const ChangeLine = ({
  was,
  becomes,
  unsaved,
}: {
  readonly was: string;
  readonly becomes: string;
  readonly unsaved: boolean;
}): ReactElement =>
  unsaved ? (
    <span className="text-prose">
      <span className={mono}>{was}</span> →{' '}
      <span className={`${mono} font-medium text-fg`}>{becomes}</span> · stored here once saved
    </span>
  ) : (
    <span className="text-prose">
      Still in force: <span className={mono}>{was}</span>
    </span>
  );

/**
 * The strip under a numeric row: an On and Off switch where the spec allows 0 (Off saves 0), the
 * field with its unit, the change it would make, the allowed range, and Save and Cancel. The hub's
 * refusal shows at the field, and what was typed stays.
 */
export const NumberEditor = ({
  name,
  setting,
  draft,
  editor,
}: {
  readonly name: HubSettingName;
  readonly setting: HubSetting;
  readonly draft: Draft;
  readonly editor: SettingEditor;
}): ReactElement => {
  const text = settingTexts[name];
  const spec = hubSettingSpecs[name];
  const fieldId = useId();
  const hintId = useId();
  const errorId = useId();
  const current = String(setting.value);
  const refused = editor.refusal !== undefined;
  const valid = draft.off || wholeOrDecimal.test(draft.draft.trim());
  const save = (): void => {
    if (valid && !editor.busy) {
      editor.save(draft.off ? 0 : Number(draft.draft.trim()));
    }
  };
  const was = spec.zeroAllowed && setting.value === 0 ? 'Off' : current;
  const becomes = draft.off ? 'Off' : draft.draft.trim();
  const change = (
    <ChangeLine was={was} becomes={becomes} unsaved={isUnsaved(draft, current) && !refused} />
  );
  const rule = (
    <span className="text-small text-dim">
      {allowedRange(name)}
      {spec.zeroAllowed && text.offPhrase !== undefined ? ` · ${text.offPhrase}` : ''}
    </span>
  );
  return (
    <EditorStrip
      canSave={valid}
      busy={editor.busy}
      onSave={save}
      onCancel={editor.cancel}
      leading={
        spec.zeroAllowed ? (
          <SegmentedControl
            framed
            wide
            aria-label={text.label}
            segments={[
              { value: 'on', label: 'On' },
              { value: 'off', label: 'Off' },
            ]}
            value={draft.off ? 'off' : 'on'}
            onValueChange={(next) => {
              editor.change({ ...draft, off: next === 'off' });
            }}
          />
        ) : undefined
      }
      field={
        <div className="flex flex-col gap-1.5">
          <div className="flex flex-col gap-2 max-sm:mt-1 sm:flex-row sm:items-center sm:gap-2.5">
            <label htmlFor={fieldId} className="text-label leading-normal text-dim">
              {text.fieldLabel}
            </label>
            <div className="flex items-center gap-2.5">
              <div className="w-[140px] flex-none sm:w-[120px]">
                <TextInput
                  id={fieldId}
                  aria-describedby={refused ? `${errorId} ${hintId}` : hintId}
                  aria-invalid={refused}
                  inputMode="numeric"
                  value={draft.draft}
                  disabled={draft.off}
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
              <span className="text-label text-dim">{text.unit}</span>
            </div>
          </div>
          {refused ? (
            <div id={errorId} role="alert" className="text-label leading-[1.4] text-crit">
              {editor.refusal}
            </div>
          ) : null}
        </div>
      }
      hint={
        <div
          id={hintId}
          className={`flex flex-col gap-0.5 text-label leading-[1.4] ${spec.zeroAllowed ? 'sm:pt-2' : ''}`}
        >
          {spec.zeroAllowed ? rule : change}
          {spec.zeroAllowed ? change : rule}
        </div>
      }
    />
  );
};
