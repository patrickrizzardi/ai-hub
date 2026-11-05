import type { ReactElement } from 'react';
import { useState } from 'react';
import { Link } from 'react-router';

import type { ToolchainVersionView, ToolchainView } from '@shared/validation/Toolchains';

import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { CodeBlock } from '@/components/ui/CodeBlock';
import { Icon } from '@/components/ui/Icon';
import { useNow } from '@/lib/clock';
import { cx } from '@/lib/cx';

import { useProjects } from '../../library/api/queries';
import { BlockedButton } from './BlockedButton';
import { useInstallVersion, useRemoveFiles, useRemoveVersion } from '../api/queries';
import { catalogText } from '../logic/catalogText';
import { agoWords, formatSize } from '../logic/format';
import { failureWords, inUseReason, refusalWords } from '../logic/refusals';
import { versionAnchor } from '../logic/summary';
import { StateBadge } from './StateBadge';

/** Version, state, disk, used by, actions; a phone stacks them. */
export const versionColumns =
  'sm:grid-cols-[92px_minmax(0,1fr)_84px_156px_244px] sm:gap-x-3 sm:items-center';

/** Phone buttons are at least 44px tall and share the row. */
const phoneButton = 'max-sm:min-h-11 max-sm:flex-1 max-sm:text-ui';

const lineClass = 'flex items-center gap-[5px] text-small leading-[1.35]';

/** Each project the message names, linked to its Toolchains tab. */
const LinkedProjects = ({ message }: { readonly message: string }): ReactElement => {
  const projects = useProjects();
  const named = (projects.data ?? [])
    .filter((project) => project.name !== '' && message.includes(project.name))
    .sort((a, b) => b.name.length - a.name.length);
  if (named.length === 0) {
    return <>{message}</>;
  }
  const escaped = named.map((project) => project.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return (
    <>
      {message.split(new RegExp(`(${escaped.join('|')})`)).map((part, index) => {
        const project = named.find((one) => one.name === part);
        return project === undefined ? (
          part
        ) : (
          <Link
            key={index}
            to={`/projects/${project.id}/toolchains`}
            className="text-acc no-underline hover:text-acc-2"
          >
            {part}
          </Link>
        );
      })}
    </>
  );
};

/** A refusal, with the project names in it linked to their Toolchains tabs. */
export const Refusal = ({
  message,
  className,
}: {
  readonly message: string;
  readonly className?: string;
}): ReactElement => (
  <span role="alert" className={cx('text-small leading-[1.4] text-crit', className)}>
    <LinkedProjects message={message} />
  </span>
);

/** What the state cell says under the chip. */
const stateLine = (
  toolchain: ToolchainView,
  version: ToolchainVersionView,
  now: number,
  freed: number | null,
): { readonly text: string; readonly tone: 'dim' | 'crit' } => {
  const { vendor } = catalogText(toolchain);
  switch (version.state) {
    case 'installed': {
      const ago =
        version.installedAt === null ? '' : ` ${agoWords(now - Date.parse(version.installedAt))}`;
      return {
        text: version.allowed
          ? `Installed${ago}`
          : `Not on the list. Installed${ago}; its files stay until you remove them.`,
        tone: 'dim',
      };
    }
    case 'installing':
      return { text: 'Downloading, checking and unpacking', tone: 'dim' };
    case 'failed': {
      const { title } = failureWords(
        version.failure ?? { code: 'installFailed', message: '', at: null },
        toolchain,
        version.usedBy,
      );
      const at = version.failure?.at ?? null;
      return {
        text: at === null ? title : `${title} · ${agoWords(now - Date.parse(at))}`,
        tone: 'crit',
      };
    }
    case 'notInstalled':
    default:
      if (freed !== null) {
        return {
          text: `Files removed · ${formatSize(freed)} freed. The next use downloads it again.`,
          tone: 'dim',
        };
      }
      return {
        text:
          version.verified === false
            ? `Saved while ${vendor} could not be reached. Checked at first use.`
            : 'Downloaded the first time a project uses it',
        tone: 'dim',
      };
  }
};

const InstallBar = ({ label }: { readonly label: string }): ReactElement => (
  <span
    role="progressbar"
    aria-label={label}
    className="relative block h-1 w-full max-w-[260px] overflow-hidden rounded-round bg-hover"
  >
    <i className="absolute inset-y-0 left-0 block w-2/5 animate-sweep rounded-round bg-acc" />
  </span>
);

const StateCell = ({
  toolchain,
  version,
  name,
  freed,
}: {
  readonly toolchain: ToolchainView;
  readonly version: ToolchainVersionView;
  readonly name: string;
  readonly freed: number | null;
}): ReactElement => {
  const now = useNow();
  const line = stateLine(toolchain, version, now, freed);
  return (
    <span role="cell" className="grid min-w-0 justify-items-start gap-[5px] max-sm:contents">
      <StateBadge
        version={version}
        className="max-sm:order-2 max-sm:self-center max-sm:justify-self-end"
      />
      {version.state === 'installing' ? (
        <span className="w-full max-sm:order-3 max-sm:col-span-full">
          <InstallBar label={`${name} install`} />
        </span>
      ) : null}
      <span
        className={cx(
          lineClass,
          'max-sm:order-3 max-sm:col-span-full',
          line.tone === 'crit' ? 'text-crit' : 'text-dim',
        )}
      >
        {line.text}
      </span>
    </span>
  );
};

const UsedByCell = ({
  users,
}: {
  readonly users: ToolchainVersionView['usedBy'];
}): ReactElement => (
  <span
    role="cell"
    className="flex flex-wrap items-center gap-1 text-small leading-[1.2] text-dim max-sm:order-5 max-sm:col-span-full"
  >
    {users.length === 0 ? (
      'No project yet'
    ) : (
      <>
        <span className="sm:hidden">Used by</span>
        {users.map((project) => (
          <Badge key={project.projectId} tone="strong" size="sm">
            {project.name}
          </Badge>
        ))}
      </>
    )}
  </span>
);

/** The failed version's detail under its row: what the hub found, and what to do. */
const FailureDetail = ({
  toolchain,
  version,
  name,
}: {
  readonly toolchain: ToolchainView;
  readonly version: ToolchainVersionView;
  readonly name: string;
}): ReactElement | null => {
  if (version.failure === null) {
    return null;
  }
  const words = failureWords(version.failure, toolchain, version.usedBy);
  return (
    <div role="row" aria-label={`Why ${name} failed`}>
      <div role="cell" className="grid gap-2.5 px-4 pt-0.5 pb-3.5">
        <CodeBlock
          code={version.failure.message}
          caption="What the hub found"
          copyLabel={`Copy ${name}’s details`}
          copyIcon
        />
        <span className="text-small leading-[1.4] text-dim">{words.advice}</span>
      </div>
    </div>
  );
};

interface Presses {
  readonly removeFiles: ReturnType<typeof useRemoveFiles>;
  readonly retry: ReturnType<typeof useInstallVersion>;
  readonly removeVersion: ReturnType<typeof useRemoveVersion>;
}

/** Remove from list, or the blocked button that says why it cannot be pressed. */
const RemoveFromList = ({
  name,
  blocked,
  busy,
  onPress,
}: {
  readonly name: string;
  readonly blocked: string | null;
  readonly busy: boolean;
  readonly onPress: () => void;
}): ReactElement => {
  if (blocked !== null) {
    return (
      <BlockedButton name={`Remove from list ${name}`} reason={blocked} className={phoneButton}>
        Remove from list
      </BlockedButton>
    );
  }
  return (
    <Button
      variant="danger"
      size="sm"
      aria-label={`Remove ${name} from the list`}
      aria-disabled={busy || undefined}
      className={phoneButton}
      onClick={() => {
        if (!busy) {
          onPress();
        }
      }}
    >
      Remove from list
    </Button>
  );
};

/**
 * The row's buttons. Remove files shows once something is on disk, Retry on a failed install (not
 * over a folder the hub did not install: its files go first), and Remove from list while the
 * version is on the list. The buttons keep focus while a press is on its way (aria-disabled).
 */
const RowActions = ({
  version,
  name,
  blocked,
  presses,
  onFreed,
  onRemoved,
}: {
  readonly version: ToolchainVersionView;
  readonly name: string;
  readonly blocked: string | null;
  readonly presses: Presses;
  /** Files were removed: the size they took, for the row's line. */
  readonly onFreed: (bytes: number | null) => void;
  readonly onRemoved: (version: string) => void;
}): ReactElement => {
  const { removeFiles, retry, removeVersion } = presses;
  const busy = removeFiles.isPending || retry.isPending || removeVersion.isPending;
  const failed = version.state === 'failed';
  const retryable = failed && version.failure?.code !== 'notHubInstall';
  const filesOnDisk = version.state === 'installed' || version.failure?.code === 'notHubInstall';
  return (
    <span
      role="cell"
      className="flex justify-end gap-1.5 max-sm:order-6 max-sm:col-span-full max-sm:mt-1 max-sm:gap-2"
    >
      {filesOnDisk ? (
        <Button
          variant="secondary"
          size="sm"
          aria-label={`Remove files ${name}`}
          aria-disabled={busy || undefined}
          className={phoneButton}
          onClick={() => {
            if (!busy) {
              const before = version.diskBytes;
              removeFiles.mutate(undefined, { onSuccess: () => onFreed(before) });
            }
          }}
        >
          Remove files
        </Button>
      ) : null}
      {retryable ? (
        <Button
          variant="secondary"
          size="sm"
          aria-label={`Retry ${name}`}
          aria-disabled={busy || undefined}
          className={phoneButton}
          onClick={() => {
            if (!busy) {
              onFreed(null);
              retry.mutate();
            }
          }}
        >
          <Icon name="retry" size={13} strokeWidth={2} />
          Retry
        </Button>
      ) : null}
      {version.allowed ? (
        <RemoveFromList
          name={name}
          blocked={blocked}
          busy={busy}
          onPress={() => {
            removeVersion.mutate(undefined, { onSuccess: () => onRemoved(version.version) });
          }}
        />
      ) : null}
    </span>
  );
};

/**
 * One version of a toolchain: its number, its install state, its size on disk, the projects that
 * pick it, and what can be done to it. Remove from list is blocked, with the reason on the row and
 * in a tip, while a project picks the version. A refusal of what was pressed shows under the row.
 */
export const VersionRow = ({
  toolchain,
  version,
  onRemoved,
}: {
  readonly toolchain: ToolchainView;
  readonly version: ToolchainVersionView;
  /** The version left the list: the card moves focus to its Add version button. */
  readonly onRemoved: (version: string) => void;
}): ReactElement => {
  const { name: toolchainName } = catalogText(toolchain);
  const name = `${toolchainName} ${version.version}`;
  const presses: Presses = {
    removeFiles: useRemoveFiles(toolchain.toolchain, version.version),
    retry: useInstallVersion(toolchain.toolchain, version.version),
    removeVersion: useRemoveVersion(toolchain.toolchain, version.version),
  };
  // what the files took, kept from the press until the next install: the row says it was freed
  const [freed, setFreed] = useState<number | null>(null);
  const failed = version.state === 'failed' && version.failure !== null;
  const blocked =
    version.allowed && version.usedBy.length > 0
      ? inUseReason(version.version, version.usedBy)
      : null;
  const error = presses.removeFiles.error ?? presses.retry.error ?? presses.removeVersion.error;
  const anchor = versionAnchor(toolchain.toolchain, version.version);
  const none = version.diskBytes === null;
  const row = (
    <div
      role="row"
      aria-label={name}
      {...(failed ? {} : { id: anchor })}
      className={cx(
        'grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1.5 px-4 py-3 sm:py-2.5',
        versionColumns,
        !failed && 'border-b border-line last:border-b-0',
      )}
    >
      <span role="cell" className="font-mono text-label leading-normal text-acc-2 max-sm:order-1">
        {version.version}
      </span>
      <StateCell toolchain={toolchain} version={version} name={name} freed={freed} />
      <span
        role="cell"
        className={cx(
          'font-mono text-meta max-sm:order-4 max-sm:col-span-full',
          none && 'text-dim max-sm:hidden',
        )}
      >
        {none ? 'none' : formatSize(version.diskBytes ?? 0)}
        {none ? null : <span className="text-dim sm:hidden"> on disk</span>}
      </span>
      <UsedByCell users={version.usedBy} />
      <RowActions
        version={version}
        name={name}
        blocked={blocked}
        presses={presses}
        onFreed={setFreed}
        onRemoved={onRemoved}
      />
      {/* said on screen, not only in a tip: why Remove from list is blocked, and what a press was refused for */}
      {blocked === null && error === null ? null : (
        <span
          role="cell"
          className="col-span-full grid gap-1 text-small leading-[1.4] text-dim max-sm:order-7 sm:justify-items-end sm:text-right"
        >
          {blocked === null ? null : <span>In use: {blocked}</span>}
          {error === null ? null : (
            <Refusal message={refusalWords(error, toolchain, version.version)} />
          )}
        </span>
      )}
    </div>
  );
  if (!failed) {
    return row;
  }
  return (
    <div
      id={anchor}
      role="rowgroup"
      className="border-b border-line shadow-[inset_2px_0_0_var(--color-crit)] last:border-b-0"
    >
      {row}
      <FailureDetail toolchain={toolchain} version={version} name={name} />
    </div>
  );
};
