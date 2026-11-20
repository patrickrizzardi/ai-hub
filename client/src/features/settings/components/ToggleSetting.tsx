import type { ReactElement } from 'react';

import type { HubToggleName, HubToggleSetting } from '@shared/validation/HubSettings';
import { hubToggleSpecs } from '@shared/validation/HubSettings';

import { SegmentedControl } from '@/components/ui/SegmentedControl';

import { toggleTexts } from '../logic/settingsText';
import type { SettingDrafts } from '../useSettingEditor';
import { isUnsaved, useSettingEditor } from '../useSettingEditor';
import { EditorStrip } from './EditorStrip';
import { LedgerRow } from './LedgerRow';

const onOff = (value: boolean): string => (value ? 'On' : 'Off');

/** What the strip says beside the switch: who is refused, in words. */
const ruleLine = 'On refuses workers only; leads still continue';

/**
 * One on or off setting as a ledger row: Edit opens the On and Off switch in the editor strip, and
 * nothing is saved until Save, as on every other row. The editor's text is "true" or "false", so
 * the page counts an unsaved edit the same way for every kind of setting.
 */
export const ToggleSetting = ({
  name,
  setting,
  drafts,
}: {
  readonly name: HubToggleName;
  readonly setting: HubToggleSetting;
  readonly drafts: SettingDrafts;
}): ReactElement => {
  const text = toggleTexts[name];
  const spec = hubToggleSpecs[name];
  const editor = useSettingEditor(name, drafts);
  const builtIn = onOff(spec.fallback);

  let detail = <>Built in</>;
  if (setting.source === 'stored') {
    detail = <>Saved here · built-in {builtIn}</>;
  } else if (setting.source === 'environment') {
    detail = (
      <>
        <span className="font-mono text-prose">{spec.env}</span> · built-in {builtIn}
      </>
    );
  }

  const { draft } = editor;
  let editorBody = null;
  if (draft !== undefined) {
    const picked = draft.draft === 'true';
    const unsaved = isUnsaved(draft, String(setting.value)) && editor.refusal === undefined;
    editorBody = (
      <EditorStrip
        canSave
        busy={editor.busy}
        onCancel={editor.cancel}
        onSave={() => {
          editor.save(picked);
        }}
        field={
          <SegmentedControl
            framed
            wide
            busy={editor.busy}
            aria-label={text.label}
            segments={[
              { value: 'on', label: 'On' },
              { value: 'off', label: 'Off' },
            ]}
            value={picked ? 'on' : 'off'}
            onValueChange={(next) => {
              editor.change({ ...draft, draft: String(next === 'on') });
            }}
          />
        }
        hint={
          <div className="flex flex-col gap-0.5 text-label leading-[1.4]">
            {unsaved ? (
              <span className="text-prose">
                {onOff(setting.value)} →{' '}
                <span className="font-medium text-fg">{onOff(picked)}</span> · stored here once
                saved
              </span>
            ) : (
              <span className="text-prose">Still in force: {onOff(setting.value)}</span>
            )}
            <span className="text-small text-dim">{ruleLine}</span>
          </div>
        }
      />
    );
  }

  return (
    <LedgerRow
      label={text.label}
      description={text.description}
      force={<div className="text-[15px] leading-[1.4] font-medium">{onOff(setting.value)}</div>}
      source={setting.source}
      detail={detail}
      phoneDetail={detail}
      editor={editor}
      editorBody={editorBody}
      onEdit={() => {
        editor.open({ draft: String(setting.value), off: false });
      }}
    />
  );
};
