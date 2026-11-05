import type { ReactElement, ReactNode } from 'react';

import type { HubSetting, HubSettingName } from '@shared/validation/HubSettings';
import { hubSettingSpecs } from '@shared/validation/HubSettings';

import { grouped, readingOf, settingTexts } from '../logic/settingsText';
import type { SettingDrafts } from '../useSettingEditor';
import { useSettingEditor } from '../useSettingEditor';
import { LedgerRow, ledgerWide } from './LedgerRow';
import { NumberEditor } from './NumberEditor';

const mono = 'font-mono';

/** The In force cell: the exact value, then its plain reading ("30 min") or "Off" with what 0 means. */
const Force = ({
  setting,
  unit,
  off,
  reading,
}: {
  readonly setting: HubSetting;
  readonly unit: string;
  readonly off: boolean;
  readonly reading: string | null;
}): ReactElement => {
  const seconds = unit === 'seconds';
  if (off) {
    return (
      <>
        <div className="text-[15px] leading-[1.4] font-medium">Off</div>
        <div className={`text-small leading-normal text-dim ${ledgerWide}`}>
          {setting.source === 'stored' ? 'stored as' : 'value'} <span className={mono}>0</span>
        </div>
      </>
    );
  }
  // a stacked row has no second line: its reading sits in the source line
  const below = seconds ? reading : unit;
  return (
    <>
      <div className={`${mono} text-[15px] leading-[1.4] font-medium`}>
        {grouped(setting.value)}
        {seconds ? <span className="text-small text-dim"> s</span> : null}
      </div>
      {below === null ? null : (
        <div className={`text-small leading-normal text-dim ${ledgerWide}`}>{below}</div>
      )}
    </>
  );
};

/** The source column's line under the chip, on a wide screen and on a phone. */
const sourceLines = ({
  source,
  env,
  builtIn,
  off,
  reading,
}: {
  readonly source: HubSetting['source'];
  readonly env: string;
  readonly builtIn: ReactNode;
  readonly off: boolean;
  readonly reading: string | null;
}): { readonly detail: ReactNode; readonly phoneDetail: ReactNode } => {
  if (source === 'environment') {
    const line = (
      <>
        <span className={`${mono} text-prose`}>{env}</span> · built-in {builtIn}
      </>
    );
    return { detail: line, phoneDetail: line };
  }
  if (source === 'stored') {
    // the phone puts the reading here, where the wide screen's In force column shows it
    let lead: ReactNode = reading ?? 'Saved here';
    if (off) {
      lead = (
        <>
          stored as <span className={mono}>0</span>
        </>
      );
    }
    return {
      detail: <>Saved here · built-in {builtIn}</>,
      phoneDetail: (
        <>
          {lead} · built-in {builtIn}
        </>
      ),
    };
  }
  return {
    detail: 'Built in',
    phoneDetail: reading === null ? 'Built in' : `Built in · ${reading}`,
  };
};

/** One numeric setting as a ledger row; Edit opens the editor strip under it. */
export const NumberSetting = ({
  name,
  setting,
  drafts,
}: {
  readonly name: HubSettingName;
  readonly setting: HubSetting;
  readonly drafts: SettingDrafts;
}): ReactElement => {
  const text = settingTexts[name];
  const spec = hubSettingSpecs[name];
  const editor = useSettingEditor(name, drafts);
  const off = spec.zeroAllowed && setting.value === 0;
  // a time under a minute is already plain in seconds
  const reading =
    text.unit === 'seconds' && !off && setting.value >= 60 ? readingOf(setting.value) : null;
  const lines = sourceLines({
    source: setting.source,
    env: spec.env,
    builtIn: <span className={mono}>{grouped(spec.fallback)}</span>,
    off,
    reading,
  });
  return (
    <LedgerRow
      label={text.label}
      description={text.description}
      force={<Force setting={setting} unit={text.unit} off={off} reading={reading} />}
      source={setting.source}
      detail={lines.detail}
      phoneDetail={lines.phoneDetail}
      editor={editor}
      editorBody={
        editor.draft === undefined ? null : (
          <NumberEditor name={name} setting={setting} draft={editor.draft} editor={editor} />
        )
      }
      onEdit={() => {
        editor.open({ draft: String(off ? spec.fallback : setting.value), off });
      }}
    />
  );
};
