import type { ReactElement } from 'react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';

import type { ToolchainView, ToolchainVersionView } from '@shared/validation/Toolchains';

import { Badge } from '@/components/ui/Badge';
import { buttonClasses } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/Checkbox';
import { EmptyState } from '@/components/ui/EmptyState';
import { Icon } from '@/components/ui/Icon';
import { Spinner } from '@/components/ui/Spinner';
import { ZoneHeader } from '@/components/ui/ZoneHeader';
import { cx } from '@/lib/cx';
import { describeFailure } from '@/lib/failure';

import {
  useMissingToolchains,
  useProjectPicks,
  useSavePicks,
  useToolchainsView,
} from '../api/queries';
import { BrowserHosts } from '../../browserHosts/components/BrowserHosts';
import { useTickPicks } from '../api/useTickPicks';
import { catalogText } from '../logic/catalogText';
import { formatSize } from '../logic/format';
import { isPicked, pickedOf, withEdits } from '../logic/picks';
import { failureWords } from '../logic/refusals';
import { StateBadge } from './StateBadge';

/** How long the rows this repo needs stay lit after the tab opens. */
const flashMs = 1_400;

const settingsLink = 'text-acc no-underline hover:text-acc-2';

const SettingsLink = (): ReactElement => (
  <Link to="/settings/toolchains" className={settingsLink}>
    Settings › Toolchains
  </Link>
);

/** What the state cell says beside the chip, and whether it is a warning. */
const stateNote = (
  toolchain: ToolchainView,
  version: ToolchainVersionView,
): { readonly text: string; readonly tone: 'dim' | 'crit' } | null => {
  if (version.state === 'failed' && version.failure !== null) {
    return { text: failureWords(version.failure, toolchain, []).title, tone: 'crit' };
  }
  if (version.state === 'notInstalled') {
    return { text: 'Downloaded when a session first uses it', tone: 'dim' };
  }
  return null;
};

/** One version of a toolchain, with the box that picks it. */
const PickRow = ({
  toolchain,
  version,
  picked,
  onPick,
}: {
  readonly toolchain: ToolchainView;
  readonly version: ToolchainVersionView;
  readonly picked: boolean;
  readonly onPick: (ticked: boolean) => void;
}): ReactElement => {
  const name = `${catalogText(toolchain).name} ${version.version}`;
  const note = stateNote(toolchain, version);
  const failed = version.state === 'failed';
  return (
    <li
      className={cx(
        'grid min-h-10 grid-cols-[15px_92px_minmax(0,1fr)_92px] items-center gap-x-3 gap-y-1 border-b border-line px-3.5 py-2 last:border-b-0',
        'max-sm:min-h-11 max-sm:grid-cols-[15px_minmax(0,1fr)_auto] max-sm:py-2.5',
        picked && 'bg-acc-wash shadow-[inset_2px_0_0_var(--color-acc)]',
      )}
    >
      <Checkbox checked={picked} aria-label={`Use ${name}`} onCheckedChange={onPick} />
      <span className="font-mono text-label leading-normal text-acc-2">{version.version}</span>
      <span className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 max-sm:order-3 max-sm:col-[2/-1]">
        <StateBadge version={version} notInstalled="Not installed yet" />
        {note === null ? null : (
          <span
            className={cx(
              'text-small leading-[1.4]',
              note.tone === 'crit' ? 'text-crit' : 'text-dim',
            )}
          >
            {note.text}
          </span>
        )}
      </span>
      <span className="text-right font-mono text-meta text-dim max-sm:order-2">
        {version.diskBytes === null ? 'none' : formatSize(version.diskBytes)}
      </span>
      {picked && failed ? (
        <span className="col-[2/-1] text-small leading-[1.4] text-dim max-sm:order-4">
          This project’s agents have no {catalogText(toolchain).name} until it installs. Retry it in{' '}
          <SettingsLink />.
        </span>
      ) : null}
    </li>
  );
};

/** A toolchain that is on: its versions with their boxes. */
const OnGroup = ({
  toolchain,
  versions,
  picks,
  onPick,
}: {
  readonly toolchain: ToolchainView;
  readonly versions: ReadonlyArray<ToolchainVersionView>;
  readonly picks: ReadonlyArray<{ readonly toolchain: string; readonly version: string }>;
  readonly onPick: (version: string, ticked: boolean) => void;
}): ReactElement => {
  const { name } = catalogText(toolchain);
  return (
    <ul
      aria-label={`${name} versions`}
      className="m-0 list-none overflow-hidden rounded-control bg-panel p-0 ring-1 ring-line ring-inset"
    >
      {versions.map((version) => (
        <PickRow
          key={version.version}
          toolchain={toolchain}
          version={version}
          picked={isPicked(picks, toolchain.toolchain, version.version)}
          onPick={(next) => {
            onPick(version.version, next);
          }}
        />
      ))}
    </ul>
  );
};

/**
 * A project's Toolchains tab: every toolchain the owner allowed versions of, a box for each
 * version, saved at once. A switched-off toolchain shows as a disabled choice with its reason; a
 * failed version can be ticked and says what its agents go without. The hub holds the picks, so
 * the box shows what the hub last answered (the list being saved, while it is on its way).
 */
export const ProjectToolchains = ({
  projectId,
  projectName,
}: {
  readonly projectId: number;
  readonly projectName: string;
}): ReactElement => {
  const view = useToolchainsView();
  const held = useProjectPicks(projectId);
  const save = useSavePicks(projectId);
  const { waiting, tick } = useTickPicks(projectId, save);
  // the toolchains the repo needs and the project lacks: the warning strip's own read, held already
  const missing = useMissingToolchains(projectId, true).data?.missing;
  const missingNames = new Set(missing?.map((one) => one.toolchain));
  const [flashing, setFlashing] = useState(false);
  const flashed = useRef(false);
  const anyMissing = missingNames.size > 0;
  // lit once, as the tab opens on them, as Jump to message lights its row
  useEffect(() => {
    if (!anyMissing || flashed.current) {
      return undefined;
    }
    flashed.current = true;
    setFlashing(true);
    const timer = setTimeout(() => setFlashing(false), flashMs);
    return (): void => clearTimeout(timer);
  }, [anyMissing]);
  if (view.isPending || held.isPending) {
    return <Spinner className="m-auto" label="Loading the toolchains" />;
  }
  if (view.isError || held.isError) {
    return (
      <EmptyState
        className="h-full"
        title="The toolchains could not be loaded"
        description={(view.error ?? held.error)?.message ?? ''}
      />
    );
  }
  // the list being saved and the ticks waiting behind it show at once; a refusal puts the hub's back
  const picks = withEdits(save.isPending ? save.variables.picks : held.data.picks, waiting);
  // what the repo needs comes first; each group keeps the catalog's order
  const offered = view.data.toolchains
    .filter((toolchain) => toolchain.versions.some((version) => version.allowed))
    .sort(
      (a, b): number =>
        Number(missingNames.has(b.toolchain)) - Number(missingNames.has(a.toolchain)),
    );
  const refusal = save.isError ? describeFailure(save.error).message : null;
  return (
    <div data-focus-landing tabIndex={-1} className="min-h-0 flex-1 overflow-auto outline-none">
      <div className="mx-auto flex w-full max-w-[900px] flex-col gap-[22px] px-8 pt-6 pb-14 max-sm:gap-5 max-sm:px-4 max-sm:pt-4 max-sm:pb-10">
        <section aria-labelledby="t-head" className="flex flex-col gap-4">
          <ZoneHeader
            id="t-head"
            tone="plain"
            icon="layers"
            title="Toolchains"
            description={`The languages ${projectName}’s agents can use. Tick the versions it needs from the ones you allowed in Settings; each one is downloaded the first time a session uses it.`}
            actions={
              offered.length === 0 ? undefined : (
                <Link
                  to="/settings/toolchains"
                  className={cx(buttonClasses('secondary', 'sm'), 'no-underline max-sm:min-h-11')}
                >
                  Manage in Settings
                  <Icon name="external" size={12} />
                </Link>
              )
            }
          />
          <div className="rounded-control bg-bg px-3 py-2.5 text-ui leading-normal text-dim ring-1 ring-line ring-inset">
            <b className="font-medium text-fg">Always there in every project:</b> Bun, git and curl
            come with the hub’s image.
          </div>
        </section>
        {offered.length === 0 ? (
          <div className="overflow-hidden rounded-control bg-panel ring-1 ring-line ring-inset">
            <EmptyState
              icon={<Icon name="layers" size={26} />}
              title="No toolchains are allowed yet"
              description="Turn a toolchain on and add the versions you allow in Settings › Toolchains. Then pick the ones this project needs here."
              action={
                <Link
                  to="/settings/toolchains"
                  className={cx(buttonClasses('primary', 'md'), 'no-underline max-sm:min-h-11')}
                >
                  Open Settings › Toolchains
                </Link>
              }
            />
          </div>
        ) : (
          offered.map((toolchain) => {
            const { name } = catalogText(toolchain);
            const ticked = pickedOf(picks, toolchain.toolchain);
            const total = toolchain.versions.filter((version) => version.allowed).length;
            const needed = missingNames.has(toolchain.toolchain);
            return (
              <section
                key={toolchain.toolchain}
                aria-label={name}
                data-flash={flashing && needed ? 'true' : undefined}
                className="flex flex-col gap-2.5 rounded-control transition-shadow duration-400 data-flash:shadow-flash"
              >
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                  <h3 className="m-0 text-ui leading-[1.2] font-medium text-dim">{name}</h3>
                  {needed ? (
                    <Badge tone="warn" size="sm">
                      <Icon name="warn" size={11} />
                      Used by this repo · not attached
                    </Badge>
                  ) : null}
                  {toolchain.enabled ? (
                    <span className="text-small text-dim">
                      {ticked === 0 ? 'none ticked' : `${ticked} of ${total} ticked`}
                    </span>
                  ) : (
                    <Badge tone="neutral" size="sm">
                      Off
                    </Badge>
                  )}
                </div>
                {toolchain.enabled ? (
                  <OnGroup
                    toolchain={toolchain}
                    versions={toolchain.versions.filter((version) => version.allowed)}
                    picks={picks}
                    onPick={(version, next) => {
                      tick({ toolchain: toolchain.toolchain, version, ticked: next });
                    }}
                  />
                ) : (
                  <div className="overflow-hidden rounded-control bg-panel px-3.5 py-2.5 text-ui leading-normal text-dim ring-1 ring-line ring-inset">
                    Turned off in <SettingsLink />. Turn it on there to pick a {name} version here.
                  </div>
                )}
              </section>
            );
          })
        )}
        {refusal === null ? null : (
          <span role="alert" className="text-small leading-[1.4] text-crit">
            {refusal}
          </span>
        )}
        {offered.length === 0 ? null : (
          <span className="text-small leading-[1.4] text-dim">
            Tick as many versions of one toolchain as the project needs; they sit side by side. A
            tick saves at once.
          </span>
        )}
        <BrowserHosts projectId={projectId} projectName={projectName} />
      </div>
    </div>
  );
};
