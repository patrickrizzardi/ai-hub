import type { ReactElement } from 'react';

import type { BadgeTone } from '@/components/ui/Badge';
import { Badge } from '@/components/ui/Badge';
import { KeyValueList } from '@/components/ui/KeyValueList';
import { formatCallTime } from '@/lib/duration';
import type { BackupStatus } from '@shared/validation/Backup';

import { formatSize } from '../../toolchains/logic/format';

const stateBadges: Record<
  BackupStatus['state'],
  { readonly tone: BadgeTone; readonly label: string; readonly spinner: boolean }
> = {
  never: { tone: 'neutral', label: 'Never run', spinner: false },
  running: { tone: 'accent', label: 'Running', spinner: true },
  succeeded: { tone: 'ok', label: 'Succeeded', spinner: false },
  failed: { tone: 'crit', label: 'Failed', spinner: false },
};

/** A moment as the hub's UTC clock reads it: "2026-11-30 03:00 UTC"; "—" while it has not happened. */
export const formatUtc = (iso: string | null): string =>
  iso === null ? '—' : `${new Date(iso).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

/**
 * The last run as the hub holds it: its result chip (the same chip look as the Services states),
 * and when it started and finished, its size, its duration and, for a failure, the error text. The
 * page keeps the status live, so this is a live region: a run that ends is announced.
 */
export const LastRun = ({ status }: { readonly status: BackupStatus }): ReactElement => {
  const badge = stateBadges[status.state];
  return (
    <section
      aria-label="Last run"
      className="grid gap-3.5 rounded-control border border-line bg-panel p-4"
    >
      <div className="flex items-center justify-between gap-3">
        <h2 className="m-0 text-row font-semibold">Last run</h2>
        <span role="status">
          <Badge tone={badge.tone} size="sm">
            {badge.spinner ? (
              <span
                aria-hidden="true"
                className="size-2.5 animate-spinner rounded-round border-[1.5px] border-transparent border-t-current"
              />
            ) : null}
            {badge.label}
          </Badge>
        </span>
      </div>
      {status.state === 'never' ? (
        <p className="m-0 text-ui leading-normal text-dim">No backup has run yet.</p>
      ) : (
        <KeyValueList
          items={[
            { label: 'Started', value: formatUtc(status.startedAt) },
            { label: 'Finished', value: formatUtc(status.finishedAt) },
            {
              label: 'Size',
              value: status.sizeBytes === null ? '—' : formatSize(status.sizeBytes),
            },
            {
              label: 'Duration',
              value: status.durationMs === null ? '—' : formatCallTime(status.durationMs),
            },
          ]}
        />
      )}
      {status.error === null ? null : (
        <p className="m-0 text-ui leading-normal break-words text-crit">{status.error}</p>
      )}
    </section>
  );
};
