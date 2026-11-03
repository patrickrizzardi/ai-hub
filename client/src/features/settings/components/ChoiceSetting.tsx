import type { ReactElement } from 'react';
import { useId } from 'react';

import type { DependencyGate } from '@shared/validation/Board';
import type { HubChoiceName, HubChoiceSetting } from '@shared/validation/HubSettings';
import { hubChoiceSpecs } from '@shared/validation/HubSettings';

import { Select } from '@/components/ui/Select';
import { statusLabels } from '@/lib/cards';

import { choiceTexts } from '../logic/settingsText';
import type { SettingDrafts } from '../useSettingEditor';
import { isUnsaved, useSettingEditor } from '../useSettingEditor';
import { EditorStrip } from './EditorStrip';
import { LedgerRow } from './LedgerRow';

const gateLabel = (gate: DependencyGate): string => statusLabels[gate];

/** One choice setting as a ledger row: Edit opens a select, and nothing is saved until Save. */
export const ChoiceSetting = ({
  name,
  setting,
  drafts,
}: {
  readonly name: HubChoiceName;
  readonly setting: HubChoiceSetting;
  readonly drafts: SettingDrafts;
}): ReactElement => {
  const text = choiceTexts[name];
  const spec = hubChoiceSpecs[name];
  const editor = useSettingEditor(name, drafts);
  const fieldId = useId();
  const hintId = useId();
  const builtIn = gateLabel(spec.fallback);

  let detail = <>Built in</>;
  let phoneDetail = detail;
  if (setting.source === 'stored') {
    detail = <>Saved here · built-in {builtIn}</>;
    phoneDetail = detail;
  } else if (setting.source === 'environment') {
    detail = (
      <>
        <span className="font-mono text-prose">{spec.env}</span> · built-in {builtIn}
      </>
    );
    phoneDetail = detail;
  }

  const { draft } = editor;
  let editorBody = null;
  if (draft !== undefined) {
    const unsaved = isUnsaved(draft, setting.value);
    const refused = editor.refusal !== undefined;
    const picked = spec.options.find((option) => option === draft.draft) ?? setting.value;
    editorBody = (
      <EditorStrip
        canSave
        busy={editor.busy}
        onCancel={editor.cancel}
        onSave={() => {
          editor.save(picked);
        }}
        field={
          <div className="flex flex-col gap-1.5">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-2.5">
              <label htmlFor={fieldId} className="text-label leading-normal text-dim">
                New value
              </label>
              <div className="w-44 max-sm:w-full">
                <Select
                  id={fieldId}
                  value={picked}
                  disabled={editor.busy}
                  className="max-sm:min-h-11"
                  options={spec.options.map((option) => ({
                    value: option,
                    label: gateLabel(option),
                  }))}
                  onValueChange={(next) => {
                    editor.change({ ...draft, draft: next });
                  }}
                />
              </div>
            </div>
            {editor.refusal === undefined ? null : (
              <div role="alert" className="text-label leading-[1.4] text-crit">
                {editor.refusal}
              </div>
            )}
          </div>
        }
        hint={
          <div id={hintId} className="flex flex-col gap-0.5 text-label leading-[1.4] text-prose">
            {unsaved && !refused ? (
              <span>
                {gateLabel(setting.value)} →{' '}
                <span className="font-medium text-fg">{gateLabel(picked)}</span> · stored here once
                saved
              </span>
            ) : (
              <span>Still in force: {gateLabel(setting.value)}</span>
            )}
          </div>
        }
      />
    );
  }

  return (
    <LedgerRow
      label={text.label}
      description={text.description}
      force={
        <div className="text-[15px] leading-[1.4] font-medium">{gateLabel(setting.value)}</div>
      }
      source={setting.source}
      detail={detail}
      phoneDetail={phoneDetail}
      editor={editor}
      editorBody={editorBody}
      onEdit={() => {
        editor.open({ draft: setting.value, off: false });
      }}
    />
  );
};
