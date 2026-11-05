import type { ReactElement, ReactNode } from 'react';

import type { AttachmentView } from '@shared/validation/ServiceAttachment';
import type { ServiceInstanceView, ServiceIsolation } from '@shared/validation/Services';

import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { CodeBlock } from '@/components/ui/CodeBlock';
import { Icon } from '@/components/ui/Icon';
import { Tooltip } from '@/components/ui/Tooltip';
import { useNow } from '@/lib/clock';
import { cx } from '@/lib/cx';

import type { InstanceSummary } from '../logic/instances';
import { instanceSummary, memoryLabel } from '../logic/instances';

/** Project, version, state, port, memory, actions; a phone stacks them. */
const columns =
  'sm:grid-cols-[minmax(0,1fr)_60px_minmax(0,1.45fr)_62px_112px_168px] sm:gap-x-3 sm:items-center';

/** Phone buttons are at least 44px tall and share the row. */
const phoneButton = 'max-sm:min-h-11 max-sm:flex-1 max-sm:text-ui';

export interface InstanceUse {
  /** The projects on the instance, by name: one for a per-project instance. */
  readonly projects: ReadonlyArray<string>;
  /** The names of the sessions that hold it now, as its attachments report them. */
  readonly sessions: ReadonlyArray<string>;
  /** Each project's attachment on it, for the wipe's list of what goes. */
  readonly attachments: ReadonlyArray<AttachmentView>;
}

/**
 * A button that cannot be pressed for a reason the owner can act on: a disabled button takes no
 * focus or pointer, so a wrapper carries the tooltip and the name and state a focus stop needs.
 */
const BlockedButton = ({
  name,
  reason,
  children,
}: {
  readonly name: string;
  readonly reason: string;
  readonly children: ReactNode;
}): ReactElement => (
  <Tooltip content={reason}>
    <span
      role="button"
      tabIndex={0}
      aria-disabled="true"
      aria-label={`${name}, unavailable`}
      aria-description={reason}
      className="inline-flex rounded-control max-sm:flex-1"
    >
      <Button
        variant="danger"
        size="sm"
        disabled
        aria-hidden="true"
        tabIndex={-1}
        className={phoneButton}
      >
        {children}
      </Button>
    </span>
  </Tooltip>
);

const StateCell = ({ summary }: { readonly summary: InstanceSummary }): ReactElement => {
  const { badge } = summary;
  return (
    <span role="cell" className="grid justify-items-start gap-[5px] max-sm:contents">
      <Badge
        tone={badge.tone}
        size="sm"
        role="status"
        className="max-sm:order-2 max-sm:self-center max-sm:justify-self-end"
      >
        {badge.dot ? <span aria-hidden="true" className="size-1.5 rounded-round bg-ok" /> : null}
        {badge.spinner ? (
          <span
            aria-hidden="true"
            className="size-2.5 animate-spinner rounded-round border-[1.5px] border-transparent border-t-current"
          />
        ) : null}
        {badge.label}
      </Badge>
      <span
        className={cx(
          'flex items-center gap-[5px] text-small leading-[1.35] max-sm:order-3 max-sm:col-span-2',
          summary.lineTone === 'crit' ? 'text-crit' : 'text-dim',
        )}
      >
        {summary.idle ? <Icon name="clock" size={12} /> : null}
        {summary.line}
      </span>
    </span>
  );
};

const InstanceRow = ({
  instance,
  use,
  isolation,
  onAction,
  onWipe,
  busy,
}: {
  readonly instance: ServiceInstanceView;
  readonly use: InstanceUse;
  readonly isolation: ServiceIsolation;
  readonly onAction: (instance: ServiceInstanceView, verb: 'start' | 'stop') => void;
  readonly onWipe: (instance: ServiceInstanceView) => void;
  readonly busy: boolean;
}): ReactElement => {
  const now = useNow();
  const summary = instanceSummary(instance, use.sessions, now);
  const name = use.projects.length === 0 ? `instance ${instance.id}` : use.projects.join(' · ');
  const running = instance.state === 'running' || instance.state === 'starting';
  const memory = running ? memoryLabel(instance.memoryMb) : 'none';
  const failed = instance.state === 'failed' && instance.failure !== null;
  const actionLabel = summary.action === 'start' ? 'Start' : 'Stop';
  const row = (
    <div
      role="row"
      aria-label={name}
      className={cx(
        'grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1.5 px-4 py-3 sm:py-2.5',
        columns,
        !failed && 'border-b border-line last:border-b-0',
      )}
    >
      <span
        role="cell"
        className="min-w-0 max-sm:order-1 max-sm:flex max-sm:items-baseline max-sm:gap-1.5"
      >
        {isolation === 'shared-instance' ? (
          <span className="flex flex-wrap gap-1">
            {use.projects.length === 0 ? (
              <span className="text-small text-dim">No project yet</span>
            ) : (
              use.projects.map((project) => (
                <Badge key={project} tone="strong" size="sm">
                  {project}
                </Badge>
              ))
            )}
          </span>
        ) : (
          <span className="text-row font-medium">{name}</span>
        )}
        <span className="font-mono text-label text-acc-2 sm:hidden">{instance.version}</span>
      </span>
      <span role="cell" className="font-mono text-label text-acc-2 max-sm:hidden">
        {instance.version}
      </span>
      <StateCell summary={summary} />
      <span role="cell" className="font-mono text-meta text-dim max-sm:order-4 max-sm:col-span-2">
        <span className="sm:hidden">port </span>
        {instance.port}
        <span className="sm:hidden"> · {memory}</span>
      </span>
      <span role="cell" className="font-mono text-meta max-sm:hidden">
        {running ? memoryLabel(instance.memoryMb) : <span className="text-dim">none</span>}
      </span>
      <span
        role="cell"
        className="flex justify-end gap-1.5 max-sm:order-5 max-sm:col-span-2 max-sm:mt-1 max-sm:gap-2"
      >
        <Button
          variant="secondary"
          size="sm"
          aria-label={`${actionLabel} ${name}`}
          disabled={!summary.actionEnabled || busy}
          className={phoneButton}
          onClick={() => {
            onAction(instance, summary.action);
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
            disabled={!summary.wipeEnabled || busy}
            className={phoneButton}
            onClick={() => {
              onWipe(instance);
            }}
          >
            Wipe data
          </Button>
        ) : (
          <BlockedButton name={`Wipe data ${name}`} reason={summary.wipeBlocked}>
            Wipe data
          </BlockedButton>
        )}
      </span>
    </div>
  );
  if (!failed) {
    return row;
  }
  const projects = use.projects.length === 0 ? 'Its projects' : `${use.projects.join(' and ')}`;
  return (
    <div
      id={`service-instance-${instance.id}`}
      role="rowgroup"
      className="border-b border-line shadow-[inset_2px_0_0_var(--color-crit)] last:border-b-0"
    >
      {row}
      <div className="grid gap-2.5 px-4 pt-0.5 pb-3.5">
        <CodeBlock code={instance.failure ?? ''} caption="Last lines from the container" />
        <span className="text-small leading-[1.4] text-dim">
          {projects}&apos;s sessions wait for it: no agent turn runs without its database. Start
          tries again; Wipe data starts it empty if the data itself is the problem.
        </span>
      </div>
    </div>
  );
};

/**
 * A service's instances as a table under its card: one row each, the state with what it is doing,
 * the port and memory, and Start or Stop beside Wipe data. A failed instance opens under its row
 * with the container's last lines.
 */
export const InstanceTable = ({
  label,
  isolation,
  instances,
  usageOf,
  onAction,
  onWipe,
  busyId,
}: {
  readonly label: string;
  readonly isolation: ServiceIsolation;
  readonly instances: ReadonlyArray<ServiceInstanceView>;
  readonly usageOf: (instance: ServiceInstanceView) => InstanceUse;
  readonly onAction: (instance: ServiceInstanceView, verb: 'start' | 'stop') => void;
  readonly onWipe: (instance: ServiceInstanceView) => void;
  /** The instance whose action is on its way, so its buttons wait. */
  readonly busyId: number | null;
}): ReactElement => {
  const shared = isolation === 'shared-instance';
  return (
    <div role="table" aria-label={`${label} instances`} className="border-t border-line">
      <div
        role="row"
        className={cx(
          'grid h-[30px] items-center px-4 text-meta leading-none font-medium text-dim max-sm:hidden',
          columns,
        )}
      >
        <span role="columnheader">{shared ? 'Projects on it' : 'Project'}</span>
        <span role="columnheader">Version</span>
        <span role="columnheader">State</span>
        <span role="columnheader">Port</span>
        <span role="columnheader">Memory</span>
        <span role="columnheader" className="sr-only">
          Actions
        </span>
      </div>
      <div className="flex h-[34px] items-center border-b border-line px-4 text-label font-medium text-dim sm:hidden">
        {shared ? 'Projects share one instance per version' : 'One instance per project'}
      </div>
      {instances.map((instance) => (
        <InstanceRow
          key={instance.id}
          instance={instance}
          use={usageOf(instance)}
          isolation={isolation}
          onAction={onAction}
          onWipe={onWipe}
          busy={busyId === instance.id}
        />
      ))}
    </div>
  );
};
