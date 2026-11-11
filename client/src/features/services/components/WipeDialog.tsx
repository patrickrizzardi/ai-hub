import type { ReactElement } from 'react';

import type { ServiceInstanceView, ServiceSettingsView } from '@shared/validation/Services';

import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Icon } from '@/components/ui/Icon';
import { describeFailure } from '@/lib/failure';

import { useInstanceAction } from '../api/queries';
import type { InstanceUse } from './InstanceTable';

/** The foot's result line: the wipe on its way, or why Wipe waits for the list of databases. */
const wipeStatus = (
  pending: boolean,
  listState: 'ready' | 'loading' | 'failed',
): string | undefined => {
  if (pending) {
    return 'Stopping it and deleting its data…';
  }
  if (listState === 'ready') {
    return undefined;
  }
  return listState === 'loading'
    ? 'Reading which databases it holds. Wipe waits until the list is here.'
    : 'Its databases could not be read, so this cannot say what goes. Close and try again.';
};

/**
 * The confirm before an instance's data goes: which databases the project loses, what is kept,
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
  // the confirm names the databases that go; until the list is read it cannot, so Wipe waits
  const waits = wipe.isPending || listState !== 'ready';
  const line = wipe.isError ? undefined : wipeStatus(wipe.isPending, listState);
  const name = `${setting.label} ${instance.version}`;
  const owner = use.project ?? 'This project';
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
      title={`Wipe the data in ${owner}'s ${name}?`}
      description={`${owner}'s own instance · port ${instance.port}`}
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
        wipe.isError ? (
          <span role="alert" className="text-small leading-[1.4] text-crit">
            {describeFailure(wipe.error).message}
          </span>
        ) : undefined
      }
      status={
        line === undefined ? null : (
          <span className="text-small leading-[1.4] text-dim">{line}</span>
        )
      }
    >
      <p className="m-0 text-ui leading-normal text-prose">
        This deletes every database in {owner}&apos;s {name} instance:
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
              </span>
            </div>
          ))}
        </div>
      )}
      <div className="grid gap-[7px]">
        <div className="text-label leading-none font-medium text-dim">Kept</div>
        <span className="text-ui leading-normal text-prose">
          The service settings, the project&apos;s attachment and its connection details. On the
          next start the hub makes the databases again, empty, and the project&apos;s own migrations
          fill them.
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
