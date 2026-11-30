import type { ReactElement } from 'react';
import { useState } from 'react';

import type { ImageToolView, ToolchainsView } from '@shared/validation/Toolchains';

import { EmptyState } from '@/components/ui/EmptyState';
import { Icon } from '@/components/ui/Icon';
import { Spinner } from '@/components/ui/Spinner';
import { Switch } from '@/components/ui/Switch';
import { useHashScroll } from '@/lib/useHashScroll';

import { SshCard } from '../hostAccess/components/SshCard';

import { useToolchainsView } from './api/queries';
import { ToolchainCard } from './components/ToolchainCard';
import type { ImageToolText } from './logic/catalogText';
import { imageToolText } from './logic/catalogText';
import { formatSize } from './logic/format';
import { diskSplit, diskTotal, failedAnchors, toolchainCounts } from './logic/summary';

/** The failed version after the one the address points at, so the header's link walks them all. */
const nextFailed = (anchors: ReadonlyArray<string>, hash: string): string | undefined => {
  const at = anchors.findIndex((anchor) => `#${anchor}` === hash);
  return anchors[at + 1] ?? anchors[0];
};

const Header = ({ view }: { readonly view: ToolchainsView }): ReactElement => {
  const counts = toolchainCounts(view.toolchains);
  const [hash, setHash] = useState(() => window.location.hash);
  const target = nextFailed(failedAnchors(view.toolchains), hash);
  return (
    <header className="flex flex-col gap-1.5 sm:flex-row sm:flex-wrap sm:items-end sm:justify-between sm:gap-x-8 sm:gap-y-3">
      <div className="flex max-w-[640px] min-w-0 flex-col gap-1.5">
        {/* where a dialog returns focus when what opened it is gone or cannot take it */}
        <h1 data-focus-landing tabIndex={-1} className="m-0 text-title font-semibold outline-none">
          Toolchains
        </h1>
        <p className="m-0 text-ui leading-normal text-dim">
          The languages and tools agents can use in a project, beyond the few that ship with the
          image. You choose what is allowed here, and each project picks from that list. A version
          is downloaded the first time a project uses it, and checked before it is installed.
        </p>
      </div>
      {/* the one announcement of install states: the rows' chips stay quiet */}
      <div
        role="status"
        aria-label="Versions"
        className="flex flex-wrap items-center gap-x-3.5 gap-y-2 text-label leading-none text-dim max-sm:mt-1 sm:whitespace-nowrap"
      >
        {counts.installed === 0 ? null : (
          <span className="flex items-center gap-2 text-ok">
            <span aria-hidden="true" className="size-[7px] rounded-round bg-ok" />
            {counts.installed} installed
          </span>
        )}
        {counts.installing === 0 ? null : (
          <span className="flex items-center gap-2 text-acc">
            <span aria-hidden="true" className="size-[7px] rounded-round bg-acc" />
            {counts.installing} installing
          </span>
        )}
        {target === undefined ? null : (
          <a
            href={`#${target}`}
            onClick={() => {
              setHash(`#${target}`);
            }}
            // the prose colour with the red mark: the crit text colour is 4.23:1 here
            className="flex min-h-6 items-center gap-1.5 text-prose no-underline hover:underline max-sm:min-h-11"
          >
            <Icon name="warn" size={13} className="text-crit" />
            {counts.failed} failed
            {counts.failed > 1 ? <span className="sr-only">, go to the next</span> : null}
          </a>
        )}
        <span>
          {counts.allowed} {counts.allowed === 1 ? 'version' : 'versions'} allowed
        </span>
      </div>
    </header>
  );
};

/** Disk used by every installed version, which all projects share, and what each toolchain holds. */
const DiskPanel = ({ view }: { readonly view: ToolchainsView }): ReactElement => {
  const counts = toolchainCounts(view.toolchains);
  const parts = [
    counts.installed === 0 ? null : `${counts.installed} installed`,
    counts.installing === 0 ? null : `${counts.installing} downloading`,
  ].filter((part) => part !== null);
  return (
    <section
      aria-label="Disk"
      className="overflow-hidden rounded-control bg-panel ring-1 ring-line ring-inset"
    >
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-6 gap-y-2 p-3.5 max-sm:grid-cols-1 sm:px-4">
        <div>
          <div className="text-row leading-[1.4] font-medium">Disk used by toolchains</div>
          <div className="mt-[3px] text-label leading-normal text-dim">
            Every installed version sits in one cache that all projects share. Remove files on a
            version frees its space, and the next use downloads it again.
          </div>
        </div>
        <div role="status" className="grid justify-items-end gap-[3px] max-sm:justify-items-start">
          <b className="font-mono text-title leading-[1.2] font-medium">
            {formatSize(diskTotal(view.toolchains))}
          </b>
          <span className="text-small leading-none text-dim">
            {parts.length === 0 ? 'Nothing installed' : parts.join(', ')}
          </span>
        </div>
        <div className="col-span-full flex flex-wrap gap-x-4 gap-y-1.5 text-small leading-[1.3] text-dim">
          {diskSplit(view.toolchains).map(({ toolchain, name, bytes }) => (
            <span key={toolchain}>
              {name} <b className="font-mono font-medium text-fg">{formatSize(bytes)}</b>
            </span>
          ))}
        </div>
      </div>
    </section>
  );
};

/** What a tool with no entry of its own says: the hub reports a tool this page has no words for. */
const genericImageToolText: ImageToolText = { line: 'Ships with the image, so it’s always on' };

/**
 * What ships with the image: always on, never changed here. Each version is the hub's reading from
 * when it started; a tool it could not read shows the hub's reason where the version goes.
 */
const BuiltIntoImage = ({
  tools,
}: {
  readonly tools: ReadonlyArray<ImageToolView>;
}): ReactElement => (
  <section aria-label="Built into the image" className="flex flex-col gap-3">
    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
      <h3 className="m-0 text-ui leading-[1.2] font-medium text-dim">Built into the image</h3>
      <span className="text-small text-dim">
        Always there, in every project. They can’t be turned off or changed here.
      </span>
    </div>
    <div className="overflow-hidden rounded-control bg-panel ring-1 ring-line ring-inset">
      {tools.map((tool, index) => {
        const text = imageToolText[tool.tool] ?? genericImageToolText;
        return (
          <div
            key={tool.tool}
            id={tool.label.toLowerCase()}
            className={index === 0 ? undefined : 'border-t border-line'}
          >
            <div className="px-1.5 pt-1.5 pb-0.5">
              <Switch
                checked
                locked
                onCheckedChange={() => undefined}
                label={tool.label}
                figure={
                  <span className="inline-flex items-center gap-1.5 text-dim">
                    <Icon name="lock" size={12} className="text-faint" />
                    {tool.version ?? tool.error}
                  </span>
                }
                description={text.line}
              />
            </div>
            {text.extra === undefined ? (
              <div className="pb-1.5" />
            ) : (
              <div className="px-2.5 pr-3 pb-3 pl-[50px] text-small leading-[1.4] text-dim">
                {text.extra}
              </div>
            )}
          </div>
        );
      })}
    </div>
  </section>
);

/** The divider that says who a part of the page is for: the hub's users, or only you. */
const ZoneHead = ({
  title,
  children,
}: {
  readonly title: string;
  readonly children: string;
}): ReactElement => (
  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 border-t border-line-solid pt-3.5">
    <h2 className="m-0 text-ui leading-[1.3] font-medium text-dim">{title}</h2>
    <span className="text-small text-dim">{children}</span>
  </div>
);

/**
 * Settings › Toolchains: what is installed and how much disk it takes, what ships with the image,
 * then a card per catalog toolchain with its switch, its allowed versions and their install state.
 * Everything is read over GET on load and kept live by the toolchains socket (the app shell's):
 * an install finishing or failing arrives as a pushed row, and each write swaps the hub's answer in
 * with no refetch.
 */
export const ToolchainsPage = (): ReactElement => {
  const view = useToolchainsView();
  useHashScroll(view.data !== undefined);
  if (view.isPending) {
    return (
      <div className="flex h-full">
        <Spinner className="m-auto" label="Loading the toolchains" />
      </div>
    );
  }
  if (view.isError) {
    return (
      <EmptyState
        className="h-full"
        title="The toolchains could not be loaded"
        description={view.error.message}
      />
    );
  }
  return (
    <div className="mx-auto flex w-full max-w-[1000px] flex-col gap-5 px-4 pt-5 pb-10 sm:gap-6 sm:px-8 sm:pt-7 sm:pb-16">
      <Header view={view.data} />
      <ZoneHead title="For every user">
        Hub-wide: what you allow here, every user’s projects can use.
      </ZoneHead>
      <DiskPanel view={view.data} />
      <BuiltIntoImage tools={view.data.imageTools} />
      <section aria-label="Catalog" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
          <h2 className="m-0 text-ui leading-[1.2] font-medium text-dim">Catalog</h2>
          <span className="text-small text-dim">
            Turn a toolchain on to let projects pick it, then add the versions you allow. Each card
            lists its versions.
          </span>
        </div>
        {view.data.toolchains.map((toolchain) => (
          <ToolchainCard key={toolchain.toolchain} toolchain={toolchain} />
        ))}
      </section>
      <ZoneHead title="Yours only">
        Set per user. Nobody else sees or uses your servers, keys or log.
      </ZoneHead>
      <SshCard />
    </div>
  );
};
