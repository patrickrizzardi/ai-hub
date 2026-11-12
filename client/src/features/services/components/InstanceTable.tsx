import type { ReactElement } from 'react';
import { useState } from 'react';

import type { AttachmentView } from '@shared/validation/ServiceAttachment';
import type { ServiceInstanceView } from '@shared/validation/Services';

import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { useNow } from '@/lib/clock';
import { cx } from '@/lib/cx';

import type { StartLog } from '../api/startLogs';
import { isRecovered, useStartLog } from '../api/startLogs';
import { holdsWord } from '../logic/catalogText';
import type { InstanceSummary } from '../logic/instances';
import { instanceSummary, isRecovering, memoryLabel } from '../logic/instances';
import { BlockedButton } from './BlockedButton';
import { InstanceBadge } from './InstanceBadge';
import { StartPanel } from './StartPanel';

/** Project, version, state, port, memory, actions; a phone stacks them. */
const columns =
  'sm:grid-cols-[minmax(0,1fr)_60px_minmax(0,1.45fr)_62px_112px_168px] sm:gap-x-3 sm:items-center';

/** Phone buttons are at least 44px tall and share the row. */
const phoneButton = 'max-sm:min-h-11 max-sm:flex-1 max-sm:text-ui';

export interface InstanceUse {
  /** The name of the project the instance is for; undefined until the projects are read. */
  readonly project: string | undefined;
  /** The names of the sessions that hold it now, as its attachments report them. */
  readonly sessions: ReadonlyArray<string>;
  /** Each project's attachment on it, for the wipe's list of what goes. */
  readonly attachments: ReadonlyArray<AttachmentView>;
}

/** Show log or Hide log, for a start's log that can be opened and closed. */
interface LogToggle {
  readonly open: boolean;
  readonly controls: string;
  readonly onToggle: () => void;
}

const StateCell = ({
  summary,
  name,
  toggle,
}: {
  readonly summary: InstanceSummary;
  readonly name: string;
  readonly toggle: LogToggle | null;
}): ReactElement => {
  const { badge, clock } = summary;
  return (
    <span role="cell" className="grid justify-items-start gap-[5px] max-sm:contents">
      <InstanceBadge
        badge={badge}
        repeated={summary.badgeRepeated}
        className="max-sm:order-2 max-sm:self-center max-sm:justify-self-end"
      />
      {clock === null ? (
        <span
          className={cx(
            'flex items-center gap-[5px] text-small leading-[1.35] max-sm:order-3 max-sm:col-span-2',
            summary.lineTone === 'crit' ? 'text-crit' : 'text-dim',
          )}
        >
          {summary.idle ? <Icon name="clock" size={12} /> : null}
          {summary.line}
        </span>
      ) : (
        // a recovering start's clock against the hub's limit, in the line's place
        <span className="inline-flex items-center gap-[5px] text-small leading-[1.35] text-warn max-sm:order-3 max-sm:col-span-2">
          <Icon name="clock" size={12} strokeWidth={1.8} />
          <b className="font-mono font-medium text-fg">{clock.elapsed}</b>
          <span className="text-dim">{clock.limit}</span>
        </span>
      )}
      {toggle === null ? null : (
        <button
          type="button"
          aria-expanded={toggle.open}
          aria-controls={toggle.controls}
          aria-label={`${toggle.open ? 'Hide' : 'Show'} log for ${name}`}
          onClick={toggle.onToggle}
          className="inline-flex items-center gap-[7px] rounded-control border-0 bg-transparent p-0 text-label leading-none font-medium whitespace-nowrap text-acc hover:text-acc-2 max-sm:order-[8] max-sm:col-span-2 max-sm:min-h-8 max-sm:justify-self-start"
        >
          <Icon
            name="chevron"
            size={12}
            strokeWidth={2}
            className={cx(toggle.open && 'rotate-90')}
          />
          {toggle.open ? 'Hide log' : 'Show log'}
        </button>
      )}
    </span>
  );
};

/** The row's Start or Stop and Wipe data, with what a phone cannot hover for and a failed press. */
const RowActions = ({
  instance,
  summary,
  name,
  busy,
  error,
  onAction,
  onWipe,
}: {
  readonly instance: ServiceInstanceView;
  readonly summary: InstanceSummary;
  readonly name: string;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onAction: (instance: ServiceInstanceView, verb: 'start' | 'stop') => void;
  readonly onWipe: (instance: ServiceInstanceView) => void;
}): ReactElement => {
  const actionLabel = summary.action === 'start' ? 'Start' : 'Stop';
  // the buttons keep focus while they wait (aria-disabled): a pressed Stop turns to Start
  const actionWaits = !summary.actionEnabled || busy;
  const wipeWaits = !summary.wipeEnabled || busy;
  const cutsOff = instance.state === 'running' && instance.leases > 0;
  return (
    <>
      <span
        role="cell"
        className="flex justify-end gap-1.5 max-sm:order-5 max-sm:col-span-2 max-sm:mt-1 max-sm:gap-2"
      >
        <Button
          variant="secondary"
          size="sm"
          aria-label={`${actionLabel} ${name}`}
          aria-disabled={actionWaits || undefined}
          className={phoneButton}
          onClick={() => {
            if (!actionWaits) {
              onAction(instance, summary.action);
            }
          }}
        >
          <Icon name={summary.action === 'start' ? 'play' : 'stop'} size={11} />
          {actionLabel}
        </Button>
        {summary.wipeBlocked === null ? (
          <Button
            variant="danger"
            size="sm"
            aria-label={`Wipe data ${name}`}
            aria-disabled={wipeWaits || undefined}
            className={phoneButton}
            onClick={() => {
              if (!wipeWaits) {
                onWipe(instance);
              }
            }}
          >
            Wipe data
          </Button>
        ) : (
          <BlockedButton
            name={`Wipe data ${name}`}
            reason={summary.wipeBlocked}
            className={phoneButton}
          >
            Wipe data
          </BlockedButton>
        )}
      </span>
      {/* said on screen, not only in a tip: why Wipe data is blocked, and what Stop does now; not
          while it starts, when Wipe data waits for the start anyway and the start's own lines
          say who waits for it (the recovery boards) */}
      {summary.wipeBlocked === null || instance.state === 'starting' ? null : (
        <span
          role="cell"
          className="col-span-full text-small leading-[1.4] text-dim max-sm:order-6 sm:text-right"
        >
          {summary.wipeBlocked}
        </span>
      )}
      {cutsOff || error !== null ? (
        <span role="cell" className="col-span-full grid gap-1 max-sm:order-7 sm:justify-items-end">
          {cutsOff ? (
            <span className="text-small leading-[1.4] text-dim">
              Stop cuts the agent off its database mid-turn; its next turn starts it again.
            </span>
          ) : null}
          {error === null ? null : (
            <span role="alert" className="text-small leading-[1.4] text-crit">
              {error}
            </span>
          )}
        </span>
      ) : null}
    </>
  );
};

/**
 * Whether the row's start log is open: always while the start recovers and after a failure; on
 * the owner's word during a normal start (closed until asked) and after a recovery (open until
 * hidden). The word is kept per start, so a new start begins with the default again.
 */
const useLogOpen = (
  instance: ServiceInstanceView,
  log: StartLog | undefined,
): { readonly open: boolean; readonly toggle: (() => void) | null } => {
  const [chosen, setChosen] = useState<{ readonly start: string; readonly open: boolean } | null>(
    null,
  );
  const start = log?.since ?? 'none';
  const recovered = instance.state === 'running' && isRecovered(log);
  // the owner's word decides only after a recovery and during a normal start
  const ownersCall = recovered || (instance.state === 'starting' && !isRecovering(instance));
  if (!ownersCall) {
    const always =
      isRecovering(instance) || (instance.state === 'failed' && instance.failure !== null);
    return { open: always, toggle: null };
  }
  const open = chosen?.start === start ? chosen.open : recovered;
  return {
    open,
    toggle: () => {
      setChosen({ start, open: !open });
    },
  };
};

const InstanceRow = ({
  instance,
  label,
  use,
  onAction,
  onWipe,
  busy,
  error,
}: {
  readonly instance: ServiceInstanceView;
  /** The service's name: "Postgres". */
  readonly label: string;
  readonly use: InstanceUse;
  readonly onAction: (instance: ServiceInstanceView, verb: 'start' | 'stop') => void;
  readonly onWipe: (instance: ServiceInstanceView) => void;
  readonly busy: boolean;
  /** Why the last Start or Stop pressed on this row failed, shown on the row. */
  readonly error: string | null;
}): ReactElement => {
  const now = useNow();
  const log = useStartLog(instance.id);
  const summary = instanceSummary(instance, use.sessions, now, { project: use.project, log });
  const name = use.project ?? `instance ${instance.id}`;
  const running = instance.state === 'running' || instance.state === 'starting';
  const memory = running ? memoryLabel(instance.memoryMb) : 'none';
  const logOpen = useLogOpen(instance, log);
  // every row is a link's target (Settings links, the header's counts); one with its panel open
  // gives the anchor to its group, so the lines under it come into view with it
  const anchor = `service-instance-${instance.id}`;
  const panelId = `service-instance-${instance.id}-start`;
  const grouped = logOpen.open;
  const row = (
    <div
      role="row"
      aria-label={name}
      {...(grouped ? {} : { id: anchor })}
      className={cx(
        'grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1.5 px-4 py-3 sm:py-2.5',
        columns,
        !grouped && 'border-b border-line last:border-b-0',
      )}
    >
      <span
        role="cell"
        className="min-w-0 max-sm:order-1 max-sm:flex max-sm:items-baseline max-sm:gap-1.5"
      >
        <span className="text-row font-medium">{name}</span>
        <span className="font-mono text-label text-acc-2 sm:hidden">{instance.version}</span>
      </span>
      <span role="cell" className="font-mono text-label text-acc-2 max-sm:hidden">
        {instance.version}
      </span>
      <StateCell
        summary={summary}
        name={name}
        toggle={
          logOpen.toggle === null
            ? null
            : { open: logOpen.open, controls: panelId, onToggle: logOpen.toggle }
        }
      />
      <span role="cell" className="font-mono text-meta text-dim max-sm:order-4 max-sm:col-span-2">
        <span className="sm:hidden">port </span>
        {instance.port}
        <span className="sm:hidden"> · {memory}</span>
      </span>
      <span role="cell" className="font-mono text-meta max-sm:hidden">
        {running ? memoryLabel(instance.memoryMb) : <span className="text-dim">none</span>}
      </span>
      <RowActions
        instance={instance}
        summary={summary}
        name={name}
        busy={busy}
        error={error}
        onAction={onAction}
        onWipe={onWipe}
      />
    </div>
  );
  if (!grouped) {
    return row;
  }
  const failed = instance.state === 'failed';
  return (
    <div
      id={anchor}
      role="rowgroup"
      className={cx(
        'border-b border-line last:border-b-0',
        failed && 'shadow-[inset_2px_0_0_var(--color-crit)]',
        isRecovering(instance) && 'shadow-[inset_2px_0_0_var(--color-warn)]',
      )}
    >
      {row}
      <div id={panelId} role="row" aria-label={failed ? `Why ${name} failed` : `${name}’s start`}>
        <div role="cell">
          <StartPanel
            instance={instance}
            label={label}
            name={name}
            project={use.project}
            holds={holdsWord(instance.service)}
            log={log}
          />
        </div>
      </div>
    </div>
  );
};

/**
 * A service's instances as a table under its card: one row each, the state with what it is doing,
 * the port and memory, and Start or Stop beside Wipe data. A start's log opens under its row
 * (StartPanel): on its own while the start recovers, which can be stopped then, on Show log during
 * a normal start, and with the container's last lines when a start failed.
 */
export const InstanceTable = ({
  label,
  instances,
  usageOf,
  onAction,
  onWipe,
  busyId,
  errorOf,
}: {
  readonly label: string;
  readonly instances: ReadonlyArray<ServiceInstanceView>;
  readonly usageOf: (instance: ServiceInstanceView) => InstanceUse;
  readonly onAction: (instance: ServiceInstanceView, verb: 'start' | 'stop') => void;
  readonly onWipe: (instance: ServiceInstanceView) => void;
  /** The instance whose action is on its way, so its buttons wait. */
  readonly busyId: number | null;
  /** Why the last Start or Stop pressed on an instance failed, or null. */
  readonly errorOf: (instance: ServiceInstanceView) => string | null;
}): ReactElement => (
  <div role="table" aria-label={`${label} instances`} className="border-t border-line">
    <div
      role="row"
      className={cx(
        'grid h-[30px] items-center px-4 text-meta leading-none font-medium text-dim max-sm:hidden',
        columns,
      )}
    >
      <span role="columnheader">Project</span>
      <span role="columnheader">Version</span>
      <span role="columnheader">State</span>
      <span role="columnheader">Port</span>
      <span role="columnheader">Memory</span>
      <span role="columnheader" className="sr-only">
        Actions
      </span>
    </div>
    <div className="flex h-[34px] items-center border-b border-line px-4 text-label font-medium text-dim sm:hidden">
      One instance per project
    </div>
    {instances.map((instance) => (
      <InstanceRow
        key={instance.id}
        instance={instance}
        label={label}
        use={usageOf(instance)}
        onAction={onAction}
        onWipe={onWipe}
        busy={busyId === instance.id}
        error={errorOf(instance)}
      />
    ))}
  </div>
);
