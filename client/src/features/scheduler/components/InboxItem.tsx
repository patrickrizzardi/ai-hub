import type { ScheduledRunDetail } from '@shared/validation/Scheduler';
import type { ReactElement, ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';

import { Badge } from '@/components/ui/Badge';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Highlight } from '@/components/ui/Highlight';
import { ItemId } from '@/components/ui/ItemId';
import { KindTag } from '@/components/ui/KindTag';
import { ListItem } from '@/components/ui/ListItem';
import { describeFailure } from '@/lib/failure';
import { formatTokens } from '@/lib/tokens';
import {
  Ago,
  DetailHeader,
  linkClass,
  QuotedMarkdown,
  Section,
} from '../../inbox/components/DetailParts';
import { RowDot } from '../../inbox/components/RowParts';
import { matchesId } from '../../library/logic/libraryLists';
import { sessionPath } from '../../notes/components/CleanupSlot';
import { browserTimeZone } from '../../usage/api/queries';
import { useMarkRead } from '../api/queries';
import { formatDuration, shortMoment } from '../logic/words';
import { ContextShare } from './ContextShare';
import { OutcomeChip } from './OutcomeChip';

/** When the item reached the Inbox: the run's end, else its due time. */
export const reportedAt = (run: ScheduledRunDetail): string => run.settledAt ?? run.dueAt;

/** The Inbox list's row for a run: the job's name, the agent, how long ago, the outcome and the project. */
export const ScheduledRow = ({
  run,
  query,
  selected,
  onSelect,
}: {
  readonly run: ScheduledRunDetail;
  /** The Inbox search, so what it found is marked. */
  readonly query: string;
  readonly selected: boolean;
  readonly onSelect: () => void;
}): ReactElement => (
  <ListItem
    title={
      <span className="flex items-center gap-2 text-ui leading-[1.35] font-normal text-prose">
        <KindTag kind="scheduled" />
        <span className="truncate">
          <Highlight text={run.agentName} query={query} />
        </span>
      </span>
    }
    trailing={<Ago iso={reportedAt(run)} short />}
    meta={
      <span className="truncate text-row leading-[1.35] text-fg">
        <Highlight text={run.jobName} query={query} />
      </span>
    }
    footer={
      <span className="flex items-center gap-2 font-sans leading-[1.4] text-dim">
        <ItemId id={run.id} marked={matchesId(query, run.id)} />
        <RowDot />
        {run.outcome === null ? null : <OutcomeChip outcome={run.outcome} />}
        <span className="truncate">{run.projectName ?? 'no project'}</span>
      </span>
    }
    selected={selected}
    onSelect={onSelect}
  />
);

const Figure = ({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}): ReactElement => (
  <div className="grid gap-1">
    <dt className="text-dim">{label}</dt>
    <dd className="m-0 font-mono font-medium">{children}</dd>
  </div>
);

/** What a run that did not end in a report says: why it failed, or that its closing reply named no outcome. */
const EndedBadly = ({ run }: { readonly run: ScheduledRunDetail }): ReactElement | null => {
  if (run.outcome === 'failed') {
    return (
      <Banner tone="crit" role="note">
        <b>The run failed.</b> {run.error ?? 'No reason was recorded.'}
      </Banner>
    );
  }
  if (run.outcome === 'unreported') {
    return (
      <Banner tone="warn" role="note">
        <b>The agent ended its reply with no outcome line,</b> so what the run found is not known.
        Its closing reply is below.
      </Banner>
    );
  }
  return null;
};

/**
 * A "Scheduled job" item (docs/mockups frame 11): the job's closing report. Its header names the
 * job, the outcome and the project, with links to the session and the job; the figures say what
 * the run cost across its whole agent tree; then the report and the assumptions the agent made.
 * Done moves the item to Read and sends nothing to the agent.
 */
export const ScheduledDetail = ({
  run,
  focusTitle,
  onBack,
  onDone,
}: {
  readonly run: ScheduledRunDetail;
  readonly focusTitle: boolean;
  readonly onBack: () => void;
  /** Done went through, so the list's folded group should be showing the item. */
  readonly onDone: () => void;
}): ReactElement => {
  const markRead = useMarkRead();
  const titleRef = useRef<HTMLHeadingElement>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const timeZone = browserTimeZone();
  const open = run.inboxState === 'open';

  useEffect(() => {
    if (focusTitle) {
      titleRef.current?.focus();
    }
  }, [focusTitle]);

  return (
    <>
      <DetailHeader
        titleRef={titleRef}
        onBack={onBack}
        title={run.jobName}
        tags={
          <>
            <KindTag kind="scheduled" />
            {run.outcome === null ? null : <OutcomeChip outcome={run.outcome} />}
            {run.projectName === null ? null : <Badge>{run.projectName}</Badge>}
          </>
        }
        ownId={<ItemId kind="run" id={run.id} />}
        meta={
          <>
            <b className="font-semibold text-fg">{run.agentName}</b> reported{' '}
            <Ago iso={reportedAt(run)} />
            {run.sessionId === null ? null : (
              <>
                {' · '}
                <Link to={sessionPath(run.sessionId)} className={linkClass}>
                  Open the session
                </Link>
              </>
            )}
            {run.jobId === null ? null : (
              <>
                {' · '}
                <Link to={`/scheduler?job=${run.jobId}`} className={linkClass}>
                  Open the job
                </Link>
              </>
            )}
          </>
        }
      />
      <div className="grid min-h-0 flex-1 content-start gap-5 overflow-auto px-5 pt-[18px] pb-6 max-[760px]:px-4">
        {open ? null : (
          <Banner tone="ok" role="status">
            <b>Done.</b>{' '}
            {run.jobId === null
              ? 'The session is still linked above.'
              : 'The session and the job are still linked above.'}
          </Banner>
        )}
        <EndedBadly run={run} />
        <dl className="m-0 grid grid-cols-[repeat(4,auto)] justify-start gap-x-[22px] gap-y-1 text-label max-[760px]:grid-cols-2 max-[760px]:gap-y-3">
          <Figure label="Ran">
            {shortMoment(run.startedAt ?? run.dueAt, timeZone)}
            {run.durationMs === null ? null : ` · ${formatDuration(run.durationMs)}`}
          </Figure>
          <Figure label="Agents">{run.agentCount ?? '—'}</Figure>
          <Figure label="Tokens, whole run">
            {run.totalTokens === null ? '—' : formatTokens(run.totalTokens)}
          </Figure>
          <Figure label="Largest context">
            <ContextShare run={run} />
          </Figure>
        </dl>
        {run.report === null || run.report.trim() === '' ? null : (
          <Section title="Report" caps>
            <QuotedMarkdown source={run.report} />
          </Section>
        )}
        <Section title="Assumptions the agent made" caps>
          {run.assumptions.length === 0 ? (
            <p className="m-0 text-ui text-dim">None stated.</p>
          ) : (
            <ul className="m-0 grid gap-1 pl-[18px] text-ui leading-[1.7] text-prose">
              {run.assumptions.map((assumption) => (
                <li key={assumption}>{assumption}</li>
              ))}
            </ul>
          )}
        </Section>
      </div>
      {open ? (
        <footer className="flex flex-none flex-wrap items-center gap-2.5 border-t border-line-solid bg-region px-5 py-3 pb-[max(12px,env(safe-area-inset-bottom))] max-[760px]:px-4">
          {problem === null ? (
            <span className="min-w-[220px] flex-1 text-small text-dim">
              Done moves it to Read. Nothing is sent to the agent.
            </span>
          ) : (
            <span role="alert" className="min-w-[220px] flex-1 text-small text-warn">
              Not marked done: {problem}
            </span>
          )}
          <Button
            aria-disabled={markRead.isPending || undefined}
            className="max-[760px]:min-h-11 max-[760px]:flex-1"
            onClick={() => {
              if (markRead.isPending) {
                return;
              }
              setProblem(null);
              markRead.mutate(run.id, {
                onSuccess: onDone,
                onError: (error) => setProblem(describeFailure(error).message),
              });
            }}
          >
            {markRead.isPending ? 'Working…' : 'Done'}
          </Button>
        </footer>
      ) : null}
    </>
  );
};
