import type { ReactElement } from 'react';
import { useState } from 'react';

import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { Spinner } from '@/components/ui/Spinner';
import { inBackground } from '@/lib/background';
import { useNow } from '@/lib/clock';
import { cx } from '@/lib/cx';

import type { Project } from '../../library/api/types';
import { useSecretEvents } from '../api/queries';
import type { Part } from '../logic/events';
import { logLines } from '../logic/events';
import { whenLabel } from '../logic/format';

const PartText = ({ part }: { readonly part: Part }): ReactElement => {
  if (part.look === 'variable') {
    return <b className="font-mono text-label font-medium">{part.text}</b>;
  }
  return part.look === 'name' ? <b className="font-medium">{part.text}</b> : <>{part.text}</>;
};

/** How many of the newest lines show before the full history is asked for. */
const LATEST = 4;

/**
 * The change log: who changed what and when, newest first. The latest four show; "Show the full
 * history" reveals the rest, a page at a time. It never holds a value. `projectId` narrows it to
 * one project's lines, as its Credentials section shows them.
 */
export const RecentChanges = ({
  projectId,
  projects,
  title,
}: {
  readonly projectId: number | null;
  readonly projects: ReadonlyArray<Project>;
  readonly title: string;
}): ReactElement => {
  const events = useSecretEvents(projectId);
  const now = useNow();
  const name = (id: number | null): string =>
    projects.find((project) => project.id === id)?.name ?? 'a deleted project';
  const [full, setFull] = useState(false);
  const lines = logLines(events.data?.pages.flatMap((page) => page.events) ?? [], name);
  const shown = full ? lines : lines.slice(0, LATEST);
  const more = lines.length > LATEST || events.hasNextPage;
  const headingId = projectId === null ? 'g-log' : `g-log-${projectId}`;
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
        <h3 id={headingId} className="m-0 text-ui leading-[1.3] font-medium text-dim">
          {title}
        </h3>
        <span className="text-small leading-[1.3] text-dim">
          Who, what and when. It never holds a value.
        </span>
      </div>
      {events.isPending ? <Spinner label="Loading the change log" /> : null}
      {events.isError ? (
        <p role="alert" className="m-0 text-small text-crit">
          The change log could not be loaded: {events.error.message}
        </p>
      ) : null}
      {events.isSuccess && lines.length === 0 ? (
        <p className="m-0 text-ui leading-normal text-dim">No changes yet.</p>
      ) : null}
      {lines.length === 0 ? null : (
        <ol
          aria-label={title}
          className="m-0 list-none overflow-hidden rounded-control bg-panel p-0 ring-1 ring-line ring-inset"
        >
          {shown.map((line, index) => (
            <li
              key={line.id}
              className={cx(
                'grid grid-cols-[22px_minmax(0,1fr)_auto] items-center gap-2.5 px-3.5 py-2.5 text-ui leading-[1.4]',
                index > 0 && 'border-t border-line',
              )}
            >
              <span
                aria-hidden="true"
                className="grid size-[22px] place-items-center rounded-round bg-hover text-dim"
              >
                <Icon name="user" size={12} />
              </span>
              <span className="min-w-0">
                {line.parts.map((part, at) => (
                  <PartText key={at} part={part} />
                ))}
              </span>
              <span className="font-mono text-meta text-dim">{whenLabel(line.at, now)}</span>
            </li>
          ))}
        </ol>
      )}
      {more ? (
        <span className="flex flex-wrap gap-2">
          <Button
            variant="ghost"
            size="sm"
            className="text-acc"
            aria-expanded={full}
            onClick={() => setFull(!full)}
          >
            {full ? `Show only the latest ${LATEST}` : 'Show the full history'}
          </Button>
          {full && events.hasNextPage ? (
            <Button
              variant="ghost"
              size="sm"
              className="text-acc"
              aria-disabled={events.isFetchingNextPage}
              onClick={() => {
                if (!events.isFetchingNextPage) {
                  inBackground(events.fetchNextPage());
                }
              }}
            >
              {events.isFetchingNextPage ? 'Loading…' : 'Show older changes'}
            </Button>
          ) : null}
        </span>
      ) : null}
    </section>
  );
};
