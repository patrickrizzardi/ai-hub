import type { ReactElement } from 'react';

import type { HubListName, HubListSetting } from '@shared/validation/HubSettings';
import { hubListSpecs } from '@shared/validation/HubSettings';

import { listTexts } from '../logic/settingsText';
import { sizeLabel } from '../logic/reminders';
import type { SettingDrafts } from '../useSettingEditor';
import { useSettingEditor } from '../useSettingEditor';
import { LedgerRow, ledgerWide } from './LedgerRow';
import { ListEditor } from './ListEditor';

const mono = 'font-mono';

const sizesText = (sizes: ReadonlyArray<number>): string => sizes.map(sizeLabel).join(', ');

export const ListSetting = ({
  name,
  setting,
  everyTokens,
  drafts,
}: {
  readonly name: HubListName;
  readonly setting: HubListSetting;
  readonly everyTokens: number;
  readonly drafts: SettingDrafts;
}): ReactElement => {
  const text = listTexts[name];
  const editor = useSettingEditor(name, drafts);
  const empty = setting.value.length === 0;
  const builtIn = <span className={mono}>{sizesText(hubListSpecs[name].fallback)}</span>;
  const force = empty ? (
    <>
      <div className="text-[15px] leading-[1.4] font-medium">Off</div>
      <div className={`text-small leading-normal text-dim ${ledgerWide}`}>no sizes listed</div>
    </>
  ) : (
    <>
      <div className={`${mono} text-[15px] leading-[1.4] font-medium break-words`}>
        {sizesText(setting.value)}
      </div>
      <div className={`text-small leading-normal text-dim ${ledgerWide}`}>{text.unit}</div>
    </>
  );
  const stored = setting.source === 'stored';
  return (
    <LedgerRow
      label={text.label}
      description={text.description}
      force={force}
      source={setting.source}
      detail={stored ? <>Saved here · built-in {builtIn}</> : 'Built in'}
      phoneDetail={stored ? <>Saved here · built-in {builtIn}</> : 'Built in'}
      editor={editor}
      editorBody={
        editor.draft === undefined ? null : (
          <ListEditor
            name={name}
            setting={setting}
            everyTokens={everyTokens}
            draft={editor.draft}
            editor={editor}
          />
        )
      }
      onEdit={() => {
        editor.open({ draft: '', off: false, items: setting.value.map(String) });
      }}
    />
  );
};
