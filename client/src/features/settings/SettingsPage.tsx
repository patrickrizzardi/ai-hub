import type { ReactElement } from 'react';
import { Link } from 'react-router';

import type { HubSetting, HubSettingsView } from '@shared/validation/HubSettings';
import {
  hubChoiceNames,
  hubListNames,
  hubSettingNames,
  hubToggleNames,
} from '@shared/validation/HubSettings';

import { Badge } from '@/components/ui/Badge';
import { EmptyState } from '@/components/ui/EmptyState';
import { Spinner } from '@/components/ui/Spinner';

import { useSettings } from './api/queries';
import { ChoiceSetting } from './components/ChoiceSetting';
import { ListSetting } from './components/ListSetting';
import { ledgerColumns, ledgerTable, ledgerWide, sourceTones } from './components/LedgerRow';
import { NumberSetting } from './components/NumberSetting';
import { ToggleSetting } from './components/ToggleSetting';
import { reminderExample } from './logic/reminders';
import { settingGroups } from './logic/settingsText';
import { isUnsaved, useSettingDrafts } from './useSettingEditor';

const sources: ReadonlyArray<HubSetting['source']> = ['stored', 'default'];

const sourceMeaning: Record<HubSetting['source'], string> = {
  stored: 'saved on this page',
  default: 'built in',
};

/** The line that says which source wins, read left to right. */
const SourceKey = (): ReactElement => (
  <div className="flex flex-col gap-2 rounded-control bg-bg px-3 py-2.5 text-label leading-snug text-dim ring-1 ring-line ring-inset sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-2.5 sm:gap-y-2">
    <span>The value in force is the first one set:</span>
    {sources.map((source, index) => (
      <span key={source} className="contents">
        {index === 0 ? null : (
          <span aria-hidden="true" className="max-sm:hidden">
            ›
          </span>
        )}
        <span className="flex items-center gap-2 sm:gap-1.5">
          <span className="w-[84px] flex-none sm:w-auto">
            <Badge tone={sourceTones[source].tone} size="sm">
              {sourceTones[source].text}
            </Badge>
          </span>
          {sourceMeaning[source]}
        </span>
      </span>
    ))}
  </div>
);

const everySetting = [...hubSettingNames, ...hubListNames, ...hubChoiceNames, ...hubToggleNames];

const textOf = (setting: HubSettingsView[(typeof everySetting)[number]]): string =>
  Array.isArray(setting.value) ? setting.value.join(',') : String(setting.value);

/** How many settings each source supplies. */
const sourceCounts = (view: HubSettingsView): Record<HubSetting['source'], number> => {
  const counts = { stored: 0, default: 0 };
  for (const name of everySetting) {
    counts[view[name].source] += 1;
  }
  return counts;
};

/**
 * Settings: the limits the whole hub runs under, as a ledger with one read-only row per setting.
 * The page reads them over GET on load; Edit opens a strip on one row, and Save sends a PATCH
 * naming that one setting. The answer (every setting again) replaces what the page holds, so the
 * row shows its new value and source with no refetch.
 */
export const SettingsPage = (): ReactElement => {
  const settings = useSettings();
  const drafts = useSettingDrafts();
  if (settings.isPending) {
    return (
      <div className="flex h-full">
        <Spinner className="m-auto" label="Loading the settings" />
      </div>
    );
  }
  if (settings.isError) {
    return (
      <EmptyState
        className="h-full"
        title="The settings could not be loaded"
        description={settings.error.message}
      />
    );
  }
  const view = settings.data;
  // an open editor that holds a change; one just opened, or put back, is not an edit yet
  const unsaved = everySetting.filter((name) => {
    const draft = drafts.drafts[name];
    return draft !== undefined && isUnsaved(draft, textOf(view[name]));
  }).length;
  const counts = sourceCounts(view);
  return (
    <div className="mx-auto flex w-full max-w-[1120px] flex-col gap-3.5 px-4 pt-5 pb-10 sm:gap-4 sm:px-8 sm:pt-7 sm:pb-16">
      <header className="flex flex-col gap-1.5 sm:flex-row sm:flex-wrap sm:items-end sm:justify-between sm:gap-x-8 sm:gap-y-3">
        <div className="flex min-w-0 flex-col gap-1.5">
          <h1 className="m-0 text-title font-semibold">Settings</h1>
          <p className="m-0 text-ui leading-normal text-dim">
            Hub-wide limits every agent runs under. A saved change applies the next time the hub
            uses the setting.
          </p>
        </div>
        <div
          role="status"
          className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-label whitespace-nowrap text-dim max-sm:mt-0.5 sm:gap-x-4"
        >
          {unsaved === 0 ? null : (
            <span className="flex items-center gap-2 text-warn">
              <span aria-hidden="true" className="size-[7px] rounded-round bg-warn" />
              {unsaved} {unsaved === 1 ? 'edit' : 'edits'} not saved
            </span>
          )}
          <span>
            {counts.stored} stored · {counts.default} default
          </span>
        </div>
      </header>
      <SourceKey />
      <div role="table" aria-label="Hub settings" className={ledgerTable}>
        <div
          role="row"
          className={`grid h-[30px] items-center gap-x-6 px-4 text-micro font-medium tracking-[0.06em] text-dim uppercase ${ledgerWide} ${ledgerColumns}`}
        >
          <span role="columnheader">Setting</span>
          <span role="columnheader">In force</span>
          <span role="columnheader">Source</span>
          <span role="columnheader" className="sr-only">
            Actions
          </span>
        </div>
        {settingGroups.map((group, index) => (
          <div key={group.title} role="rowgroup">
            <div
              role="row"
              className={`flex h-[34px] items-center border-t border-line bg-surface px-3.5 text-label font-semibold text-prose @3xl:px-4 ${index === 0 ? '@max-3xl:border-t-0' : ''}`}
            >
              <span role="rowheader">{group.title}</span>
            </div>
            {group.description === undefined ? null : (
              <div role="row">
                <div
                  role="cell"
                  className="px-3.5 pt-2.5 pb-1 text-label leading-normal text-dim @3xl:px-4"
                >
                  {group.description}
                </div>
              </div>
            )}
            {(group.lists ?? []).map((name) => (
              <ListSetting
                key={name}
                name={name}
                setting={view[name]}
                everyTokens={view.contextNudgeEveryTokens.value}
                drafts={drafts}
              />
            ))}
            {group.numbers.map((name) => (
              <NumberSetting key={name} name={name} setting={view[name]} drafts={drafts} />
            ))}
            {group.choices.map((name) => (
              <ChoiceSetting key={name} name={name} setting={view[name]} drafts={drafts} />
            ))}
            {group.toggles.map((name) => (
              <ToggleSetting key={name} name={name} setting={view[name]} drafts={drafts} />
            ))}
            {group.lists?.includes('contextNudgeLevels') === true ? (
              <div role="row">
                <div
                  role="cell"
                  className="border-t border-line px-3.5 py-2.5 text-label leading-normal text-dim @3xl:px-4"
                >
                  With these settings, reminders go out at{' '}
                  <span className="font-mono text-prose">
                    {reminderExample(
                      view.contextNudgeLevels.value,
                      view.contextNudgeEveryTokens.value,
                    )}
                  </span>{' '}
                  tokens.
                </div>
              </div>
            ) : null}
          </div>
        ))}
      </div>
      <p className="m-0 text-label leading-normal text-dim">
        Per-project overrides and each agent’s use are on the Notes page’s{' '}
        <Link to="/notes/budget" className="text-acc hover:text-acc-2">
          Budget
        </Link>{' '}
        tab.
      </p>
    </div>
  );
};
