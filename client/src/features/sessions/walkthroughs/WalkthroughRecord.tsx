import type { ReactElement } from 'react';
import { useId, useState } from 'react';

import type { WalkthroughView } from '@shared/validation/Walkthrough';

import { Icon } from '@/components/ui/Icon';
import { cx } from '@/lib/cx';

import { clockOf, endedWords, outcomeWords, standingSteps } from '../logic/walkthroughModel';
import { StepLine } from './StepLine';
import { StepStations } from './StepStations';

const minutesOf = (view: WalkthroughView): number =>
  Math.max(
    1,
    Math.round((Date.parse(view.endedAt ?? view.createdAt) - Date.parse(view.createdAt)) / 60_000),
  );

const RecordSteps = ({ view }: { readonly view: WalkthroughView }): ReactElement => {
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const id = useId();
  const toggle = (key: string, open: boolean): void => {
    const next = new Set(opened);
    if (open) {
      next.add(key);
    } else {
      next.delete(key);
    }
    setOpened(next);
  };
  const total = standingSteps(view).length;
  return (
    <section
      role="group"
      aria-label={`Walkthrough: ${view.title}`}
      className="@container/wt mt-1 ml-6 grid min-w-0 rounded-control border border-line bg-surface @max-[639px]:ml-0"
    >
      <div className="flex flex-wrap items-center gap-2 px-3 pt-2.5 font-mono text-micro leading-none font-medium tracking-[0.06em] text-dim uppercase">
        <span>{view.state === 'finished' ? 'Finished' : 'Ended'}</span>
        <span className="font-sans text-small font-normal tracking-[0.02em] normal-case">
          {view.agentName} · {clockOf(view.createdAt)}–{clockOf(view.endedAt)}
        </span>
        <span className="ml-auto tracking-[0.04em]">
          {total} of {total} · {minutesOf(view)} min
        </span>
      </div>
      <h3 className="m-0 px-3 pt-1.5 text-body font-semibold [overflow-wrap:anywhere] text-fg">
        {view.title}
      </h3>
      <StepStations
        view={view}
        stuckKey={null}
        waitingKey={null}
        onOpenStep={(key) => toggle(key, !opened.has(key))}
      />
      <div className="border-t border-line">
        {view.steps.map((step) => (
          <StepLine
            key={step.key}
            view={view}
            step={step}
            bare
            open={opened.has(step.key)}
            onOpenChange={(open) => toggle(step.key, open)}
            bodyId={`${id}-${step.key}`}
          />
        ))}
      </div>
      {view.state === 'finished' && view.endReason !== null ? (
        <p className="m-3 mt-2 rounded-control border border-line bg-surface-2 px-2.5 py-2 text-small text-prose">
          {view.agentName}’s closing line: “{view.endReason}”
        </p>
      ) : null}
    </section>
  );
};

export const WalkthroughRecord = ({
  view,
  open,
  onOpenChange,
}: {
  readonly view: WalkthroughView;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}): ReactElement => {
  const id = useId();
  const ended = view.state === 'ended';
  const summary = ended ? endedWords(view) : outcomeWords(view);
  return (
    <div className="@container/wt min-w-0">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => onOpenChange(!open)}
        className={cx(
          'mb-2 ml-6 flex min-h-9 w-[calc(100%-24px)] min-w-0 cursor-pointer items-center gap-2.5 rounded-control border border-line px-2.5 text-left font-sans text-ui text-prose hover:bg-hover @max-[639px]:ml-0 @max-[639px]:min-h-11 @max-[639px]:w-full',
          open ? 'bg-surface-2' : 'bg-transparent',
        )}
      >
        <span aria-hidden="true" className="flex-none text-small">
          {ended ? (
            <span className="text-dim">■</span>
          ) : (
            <Icon name="check" size={13} className="text-ok" />
          )}
        </span>
        <span className="flex-none font-mono text-small text-dim">Walkthrough</span>
        <span className="min-w-0 flex-1 truncate">
          {view.title} · {summary}
        </span>
        <span className="flex-none font-mono text-meta text-dim">{clockOf(view.endedAt)}</span>
        <Icon
          name="chevron"
          size={12}
          className={cx(
            'text-dim transition-transform motion-reduce:transition-none',
            open && 'rotate-90',
          )}
        />
      </button>
      <div id={id} hidden={!open}>
        {open ? <RecordSteps view={view} /> : null}
      </div>
    </div>
  );
};
