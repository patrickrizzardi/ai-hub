import { Banner } from '@/components/ui/Banner';
import type { ReactElement } from 'react';
import { useState } from 'react';

import type { AttachmentView } from '@shared/validation/ServiceAttachment';
import type { ServiceInstanceView, ServiceSettingsView } from '@shared/validation/Services';

import { EmptyState } from '@/components/ui/EmptyState';
import { Icon } from '@/components/ui/Icon';
import { Spinner } from '@/components/ui/Spinner';
import { describeFailure } from '@/lib/failure';
import { useHashScroll } from '@/lib/useHashScroll';

import { useProjects } from '../library/api/queries';
import { ledgerColumns, ledgerTable, ledgerWide } from '../settings/components/LedgerRow';
import {
  useAllAttachments,
  useClearWhenMoved,
  useInstanceAction,
  useServiceInstances,
  useServicesView,
} from './api/queries';
import { IdleTimeoutRow } from './components/IdleTimeoutRow';
import type { InstanceUse } from './components/InstanceTable';
import { ServiceCard } from './components/ServiceCard';
import { WipeDialog } from './components/WipeDialog';
import { TESTING_ONLY } from './logic/catalogText';
import { instanceCounts, isRecovering } from './logic/instances';

/** Whose each instance is (its project) and what holds it, from the attachments on it. */
const instanceUsages =
  (
    attachments: ReadonlyArray<AttachmentView>,
    projectName: (id: number) => string | undefined,
  ): ((instance: ServiceInstanceView) => InstanceUse) =>
  (instance) => {
    const on = attachments.filter((attachment) => attachment.instance.id === instance.id);
    return {
      project: projectName(instance.projectId) ?? on[0]?.projectName,
      sessions: on.flatMap((attachment) => attachment.sessionsUsing.map((session) => session.name)),
      attachments: on,
    };
  };

/** The instance after the one the address points at, so a header link walks them all. */
const nextOf = (list: ReadonlyArray<ServiceInstanceView>, hash: string): number | undefined => {
  const at = list.findIndex((instance) => `#service-instance-${instance.id}` === hash);
  return (list[at + 1] ?? list[0])?.id;
};

const Header = ({
  instances,
}: {
  readonly instances: ReadonlyArray<ServiceInstanceView>;
}): ReactElement => {
  const counts = instanceCounts(instances);
  const failed = instances.filter((instance) => instance.state === 'failed');
  const [hash, setHash] = useState(() => window.location.hash);
  const target = nextOf(failed, hash);
  const recovering = nextOf(instances.filter(isRecovering), hash);
  return (
    <header className="flex flex-col gap-1.5 sm:flex-row sm:flex-wrap sm:items-end sm:justify-between sm:gap-x-8 sm:gap-y-3">
      <div className="flex max-w-[640px] min-w-0 flex-col gap-1.5">
        {/* where a dialog returns focus when what opened it is gone or cannot take it */}
        <h1 data-focus-landing tabIndex={-1} className="m-0 text-title font-semibold outline-none">
          Services
        </h1>
        <p className="m-0 text-ui leading-normal text-dim">
          Databases and caches the hub runs for agents, so a project&apos;s tests and dev server
          have something to talk to. Each instance is a container on the hub&apos;s own Docker.
          Agents get connection details as environment variables and never touch Docker.
        </p>
      </div>
      {/* the one announcement of instance states: the rows' badges stay quiet */}
      <div
        role="status"
        aria-label="Instances"
        className="flex flex-wrap items-center gap-x-3.5 gap-y-2 text-label leading-none whitespace-nowrap text-dim max-sm:mt-1"
      >
        {counts.running === 0 ? null : (
          <span className="flex items-center gap-2 text-ok">
            <span aria-hidden="true" className="size-[7px] rounded-round bg-ok" />
            {counts.running} running
          </span>
        )}
        {recovering === undefined ? null : (
          <a
            href={`#service-instance-${recovering}`}
            onClick={() => {
              setHash(`#service-instance-${recovering}`);
            }}
            className="flex min-h-6 items-center gap-2 text-warn no-underline hover:underline max-sm:min-h-11"
          >
            <span aria-hidden="true" className="size-[7px] rounded-round bg-warn" />
            {counts.recovering} recovering
            {counts.recovering > 1 ? <span className="sr-only">, go to the next</span> : null}
          </a>
        )}
        {target === undefined ? null : (
          <a
            href={`#service-instance-${target}`}
            onClick={() => {
              setHash(`#service-instance-${target}`);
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
          {counts.total} {counts.total === 1 ? 'instance' : 'instances'}
        </span>
      </div>
    </header>
  );
};

/**
 * Settings › Services: the idle timeout as a Limits-style row, then a card per catalog service with
 * its switch, its allowed versions and its instances. Everything is read over GET on load and kept
 * live by the services socket (the app shell's); each write swaps the hub's answer in with no
 * refetch.
 */
export const ServicesPage = (): ReactElement => {
  const view = useServicesView();
  const instances = useServiceInstances();
  const attachments = useAllAttachments();
  const projects = useProjects();
  const action = useInstanceAction();
  useClearWhenMoved(
    action.isError,
    instances.data?.find((instance) => instance.id === action.variables?.id)?.state,
    action.reset,
  );
  useHashScroll(view.data !== undefined && instances.data !== undefined);
  const [wiping, setWiping] = useState<
    { instance: ServiceInstanceView; setting: ServiceSettingsView } | undefined
  >(undefined);
  const usageOf = instanceUsages(
    attachments.data ?? [],
    (id) => projects.data?.find((project) => project.id === id)?.name,
  );
  if (view.isPending || instances.isPending) {
    return (
      <div className="flex h-full">
        <Spinner className="m-auto" label="Loading the services" />
      </div>
    );
  }
  if (view.isError || instances.isError) {
    return (
      <EmptyState
        className="h-full"
        title="The services could not be loaded"
        description={(view.error ?? instances.error)?.message ?? ''}
      />
    );
  }
  const all = instances.data;
  // a failed Start or Stop shows on the row that was pressed
  const errorOf = (instance: ServiceInstanceView): string | null =>
    action.isError && action.variables.id === instance.id
      ? describeFailure(action.error).message
      : null;
  let listState: 'ready' | 'loading' | 'failed' = 'ready';
  if (attachments.data === undefined) {
    listState = attachments.isError ? 'failed' : 'loading';
  }
  return (
    <div className="mx-auto flex w-full max-w-[1000px] flex-col gap-5 px-4 pt-5 pb-10 sm:gap-6 sm:px-8 sm:pt-7 sm:pb-16">
      <Header instances={all} />
      <Banner tone="crit" role="note">
        <b>{TESTING_ONLY.lead}</b> {TESTING_ONLY.rest}
      </Banner>
      <div
        role="table"
        aria-label="Services settings"
        className={`${ledgerTable} [&>[role=row]:nth-child(2)]:border-t-0`}
      >
        <div
          role="row"
          className={`grid h-[30px] items-center gap-x-6 border-b border-line px-4 text-meta leading-none font-medium text-dim ${ledgerWide} ${ledgerColumns}`}
        >
          <span role="columnheader">Setting</span>
          <span role="columnheader">In force</span>
          <span role="columnheader">Source</span>
          <span role="columnheader" className="sr-only">
            Actions
          </span>
        </div>
        <IdleTimeoutRow setting={view.data.idleMinutes} />
      </div>
      <section aria-label="Catalog" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
          <h2 className="m-0 text-ui leading-[1.2] font-medium text-dim">Catalog</h2>
          <span className="text-small text-dim">
            Turn a service on to let projects attach it. Each card lists its instances.
          </span>
        </div>
        {view.data.services.map((setting) => (
          <ServiceCard
            key={setting.service}
            setting={setting}
            instances={all.filter((instance) => instance.service === setting.service)}
            usageOf={usageOf}
            busyId={action.isPending ? action.variables.id : null}
            errorOf={errorOf}
            onAction={(instance, verb) => {
              action.mutate({ id: instance.id, verb });
            }}
            onWipe={(instance) => {
              setWiping({ instance, setting });
            }}
          />
        ))}
      </section>
      <p className="m-0 text-small leading-[1.45] text-dim">
        An instance starts when a session needs it and stops after the idle timeout. Start warms one
        up ahead of a session, Stop keeps its data (Postgres starts empty after a stop), and Wipe
        data deletes its databases and nothing else. Projects attach a service on their Credentials
        tab.
      </p>
      {wiping === undefined ? null : (
        <WipeDialog
          instance={all.find((instance) => instance.id === wiping.instance.id) ?? wiping.instance}
          setting={wiping.setting}
          use={usageOf(wiping.instance)}
          listState={listState}
          onClose={() => {
            setWiping(undefined);
          }}
        />
      )}
    </div>
  );
};
