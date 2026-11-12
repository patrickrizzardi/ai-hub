import type { UseQueryResult } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { useMemo, useState } from 'react';
import { Link } from 'react-router';

import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Spinner } from '@/components/ui/Spinner';
import { describeFailure } from '@/lib/failure';

import type { Agent, Project } from '../../library/api/types';
import { ledgerTable } from '../../settings/components/LedgerRow';
import { NumberSetting } from '../../settings/components/NumberSetting';
import { useSettings } from '../../settings/api/queries';
import { useSettingDrafts } from '../../settings/useSettingEditor';
import type { BudgetRow, Note } from '../api/types';
import { defaultProject, projectChoices } from '../logic/budget';
import type { Names } from '../logic/names';
import { OverBanner } from './OverBanner';
import { ProjectOverrides } from './ProjectOverrides';
import { UseByAgent } from './UseByAgent';

/** The hub-wide budget: the Settings page's own row for the one setting, then the project overrides. */
const HubBudget = ({
  rows,
  projects,
  names,
}: {
  readonly rows: ReadonlyArray<BudgetRow>;
  readonly projects: ReadonlyArray<Project>;
  readonly names: Names;
}): ReactElement => {
  const settings = useSettings();
  const drafts = useSettingDrafts();
  return (
    <section className="rounded-control border border-line bg-region">
      <div className="grid gap-1.5 border-b border-line px-3.5 py-3">
        <h2 className="m-0 text-[14px] leading-[1.3] font-semibold text-fg">Always-on budget</h2>
        <p className="m-0 text-ui leading-normal text-dim">
          The most tokens of always-on titles and Read when lines one agent may receive in one
          project, counting its own notes, its roles’ and every agent’s. Each agent gets the full
          amount. An agent past it can’t add always-on notes; every note it has still loads.
        </p>
      </div>
      <div className="grid gap-3 p-3.5">
        {settings.isPending ? <Spinner label="Loading the budget setting" /> : null}
        {settings.isError ? (
          <Banner tone="crit" role="alert">
            <b>Couldn’t load the budget setting.</b> {describeFailure(settings.error).message}{' '}
            <Button variant="ghost" size="sm" onClick={() => void settings.refetch()}>
              Try again
            </Button>
          </Banner>
        ) : null}
        {settings.isSuccess ? (
          <div role="table" aria-label="Hub setting" className={ledgerTable}>
            <div role="rowgroup">
              <NumberSetting
                name="noteBudgetTokens"
                setting={settings.data.noteBudgetTokens}
                drafts={drafts}
              />
            </div>
          </div>
        ) : null}
        <p className="m-0 text-small leading-[1.45] text-dim">
          This is the hub setting{' '}
          <Link to="/settings/limits" className="text-acc hover:text-acc-2">
            Settings › Agent notes
          </Link>
          ; a change made here or there is the same change.
        </p>
        <ProjectOverrides rows={rows} projects={projects} names={names} />
      </div>
    </section>
  );
};

/**
 * The Budget tab (docs/mockups/notes.html): the hub-wide budget with its project overrides, then
 * every agent's use in one project, which the owner picks. The hub counts the use; the strips are
 * drawn from the notes list with the same reach rule the hub applies.
 */
export const BudgetTab = ({
  overview,
  notes,
  agents,
  projects,
  names,
}: {
  readonly overview: UseQueryResult<Array<BudgetRow>>;
  readonly notes: ReadonlyArray<Note> | undefined;
  readonly agents: ReadonlyArray<Agent>;
  readonly projects: ReadonlyArray<Project>;
  readonly names: Names;
}): ReactElement => {
  const [chosenProject, setChosenProject] = useState<number | null | undefined>(undefined);
  const rows = overview.data;
  const choices = useMemo(() => projectChoices(rows ?? []), [rows]);
  if (overview.isError) {
    return (
      <div className="px-[18px] py-4">
        <Banner tone="crit" role="alert">
          <b>Couldn’t load the budget.</b> {describeFailure(overview.error).message} Nothing was
          changed.{' '}
          <Button variant="ghost" size="sm" onClick={() => void overview.refetch()}>
            Try again
          </Button>
        </Banner>
      </div>
    );
  }
  if (rows === undefined || notes === undefined) {
    return (
      <div
        role="status"
        className="grid flex-1 place-content-center justify-items-center gap-3 p-10 text-ui text-dim"
      >
        <Spinner label="Loading the budget" />
        Loading the budget…
      </div>
    );
  }
  const wanted = chosenProject === undefined ? defaultProject(choices) : chosenProject;
  const chosen = choices.find((choice) => choice.projectId === wanted) ?? choices[0];
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <OverBanner rows={rows} names={names} />
      <div className="grid w-full max-w-[1180px] gap-[22px] px-[18px] pt-4 pb-10 max-[640px]:px-3.5">
        <HubBudget rows={rows} projects={projects} names={names} />
        {chosen === undefined ? (
          <p className="m-0 text-ui text-dim">
            No agent is attached to a project yet, so there is no use to show.
          </p>
        ) : (
          <UseByAgent
            choices={choices}
            chosen={chosen}
            onChoose={setChosenProject}
            rows={rows.filter((row) => row.projectId === chosen.projectId)}
            notes={notes}
            agents={agents}
            names={names}
          />
        )}
      </div>
    </div>
  );
};
