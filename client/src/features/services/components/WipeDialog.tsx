import type { ReactElement } from 'react';

import type { ServiceInstanceView, ServiceSettingsView } from '@shared/validation/Services';

import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Icon } from '@/components/ui/Icon';
import { describeFailure } from '@/lib/failure';

import { listNames } from '../../secrets/logic/format';
import { useInstanceAction } from '../api/queries';
import type { InstanceUse } from './InstanceTable';

const howMany = (count: number): string => {
  if (count === 2) {
    return 'both projects that use it';
  }
  return count === 1 ? 'the project that uses it' : `all ${count} projects that use it`;
};

/** The foot: the wipe on its way, its failure, or why Wipe waits for the list of projects. */
const WipeNotice = ({
  pending,
  failure,
  listState,
}: {
  readonly pending: boolean;
  readonly failure: string | null;
  readonly listState: 'ready' | 'loading' | 'failed';
}): ReactElement | undefined => {
  if (failure !== null) {
    return (
      <span role="alert" className="text-small leading-[1.4] text-crit">
        {failure}
      </span>
    );
  }
  if (pending) {
    return (
      <span role="status" className="text-small leading-[1.4] text-dim">
        Stopping it and deleting its data…
      </span>
    );
  }
  if (listState === 'ready') {
    return undefined;
  }
  return (
    <span role="status" className="text-small leading-[1.4] text-dim">
      {listState === 'loading'
        ? 'Reading which projects use it. Wipe waits until the list is here.'
        : 'The projects that use it could not be read, so this cannot say whose data goes. Close and try again.'}
    </span>
  );
};

/**
 * The confirm before an instance's data goes: which projects lose which databases, what is kept,
 * and that it cannot be undone. The wipe stops the instance and deletes its volume; how it ends
 * arrives as a pushed instance, so the dialog closes once the hub has begun.
 */
export const WipeDialog = ({
  instance,
  setting,
  use,
  listState,
  onClose,
}: {
  readonly instance: ServiceInstanceView;
  readonly setting: ServiceSettingsView;
  readonly use: InstanceUse;
  /** Whether the attachments, which say whose data goes, have been read. */
  readonly listState: 'ready' | 'loading' | 'failed';
  readonly onClose: () => void;
}): ReactElement => {
  const wipe = useInstanceAction();
  // the confirm names whose data goes; until the list is read it cannot, so Wipe waits
  const waits = wipe.isPending || listState !== 'ready';
  const shared = setting.isolation === 'shared-instance';
  const name = `${setting.label} ${instance.version}`;
  const owner = use.projects[0] ?? 'This project';
  const title = shared ? `Wipe the data in ${name}?` : `Wipe the data in ${owner}'s ${name}?`;
  const description = shared
    ? `Shared instance · used by ${use.projects.length === 0 ? 'no project' : listNames(use.projects)} · port ${instance.port}`
    : `${owner}'s own instance · port ${instance.port}`;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
      title={title}
      description={description}
      busy={wipe.isPending}
      footer={
        <>
          <Button variant="ghost" disabled={wipe.isPending} onClick={onClose}>
            Keep the data
          </Button>
          <Button
            variant="danger"
            aria-disabled={waits}
            onClick={() => {
              if (!waits) {
                wipe.mutate({ id: instance.id, verb: 'wipe' }, { onSuccess: onClose });
              }
            }}
          >
            {wipe.isPending ? 'Wiping…' : `Wipe ${name}`}
          </Button>
        </>
      }
      notice={
        <WipeNotice
          pending={wipe.isPending}
          failure={wipe.isError ? describeFailure(wipe.error).message : null}
          listState={listState}
        />
      }
    >
      <p className="m-0 text-ui leading-normal text-prose">
        {shared ? (
          <>
            This deletes every database in the shared {name} instance
            {listState === 'ready' ? (
              <>
                , for <b className="font-semibold text-fg">{howMany(use.attachments.length)}</b>:
              </>
            ) : (
              '.'
            )}
          </>
        ) : (
          <>
            This deletes every database in {owner}&apos;s {name} instance:
          </>
        )}
      </p>
      {use.attachments.length === 0 ? null : (
        <div className="overflow-hidden rounded-control bg-panel ring-1 ring-line ring-inset">
          {use.attachments.map((attachment) => (
            <div
              key={attachment.id}
              className="grid grid-cols-[120px_minmax(0,1fr)] items-start gap-3 border-b border-line px-3.5 py-2.5 last:border-b-0"
            >
              <b className="text-row leading-[1.6] font-medium">{attachment.projectName}</b>
              <span className="font-mono text-label leading-[1.6] break-words text-acc-2">
                {attachment.databases.length === 0
                  ? 'every key it holds'
                  : attachment.databases.join(', ')}
                {shared && attachment.databases[0] !== undefined ? (
                  <span className="block font-sans text-small text-dim">
                    and its scratch databases, {attachment.databases[0]}_*
                  </span>
                ) : null}
              </span>
            </div>
          ))}
        </div>
      )}
      <div className="grid gap-[7px]">
        <div className="text-label leading-none font-medium text-dim">Kept</div>
        <span className="text-ui leading-normal text-prose">
          The service settings, each project&apos;s attachment and its connection details. On the
          next start the hub makes the databases again, empty, and each project&apos;s own
          migrations fill them.
        </span>
      </div>
      <div className="flex items-start gap-2.5 rounded-control bg-crit-wash px-3 py-2.5 text-ui leading-normal text-crit ring-1 ring-crit-edge ring-inset">
        <Icon name="warn" size={15} className="mt-0.5" />
        <span>
          <b className="font-semibold">This can&apos;t be undone.</b>{' '}
          <span className="text-fg">
            Tables, rows and test data are gone. The instance stops while the data goes.
          </span>
        </span>
      </div>
    </Dialog>
  );
};
