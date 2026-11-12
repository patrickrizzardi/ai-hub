import type { ReactElement, ReactNode, RefObject, UIEvent } from 'react';
import { Fragment, useEffect, useRef, useState } from 'react';

import type { ServiceInstanceView } from '@shared/validation/Services';

import { Button } from '@/components/ui/Button';
import { CopyButton } from '@/components/ui/CopyButton';
import { Icon } from '@/components/ui/Icon';
import { useNow } from '@/lib/clock';
import { cx } from '@/lib/cx';

import type { StartLog } from '../api/startLogs';
import { isRecovered } from '../api/startLogs';
import type { RecoveryCause } from '../logic/recovery';
import {
  durationWords,
  failureWords,
  lastLineWords,
  logLineParts,
  pausedWords,
  quietReason,
  recoveringLead,
  recoveringNext,
  recoveryClock,
  stopHint,
} from '../logic/recovery';

/*
 * What opens under an instance row while it starts and after: the start's log in a dark well
 * (StartLog in the Services recovery boards), with the line that says why above it. A recovering
 * start's log is live: it follows the newest line, pauses to be read (Pause, or scrolling up), and
 * says how long it has been quiet. A start that recovered keeps its log until the instance stops; a
 * failed one shows the container's last lines.
 */

/** How long with no new line before the log says it has gone quiet. */
export const QUIET_MS = 30_000;

const LogLine = ({ line }: { readonly line: string }): ReactElement => {
  const { stamp, rest, tone } = logLineParts(line);
  return (
    <span className={cx(tone === 'error' && 'text-crit', tone === 'ready' && 'text-fg')}>
      {stamp === '' ? null : <span className="text-faint">{stamp}</span>}
      {rest}
    </span>
  );
};

/** The well's lines, newest at the bottom, with the limit's mark after the last one. */
const LogBody = ({
  lines,
  mark = null,
  empty,
  live,
  fixed,
  label,
  onScroll,
  bodyRef,
}: {
  readonly lines: ReadonlyArray<string>;
  readonly mark?: string | null;
  /** What the well says when there are no lines. */
  readonly empty: string;
  /** A log that grows while it is read: a live region that a screen reader follows politely. */
  readonly live: boolean;
  /** The live log's fixed height; any other well is as tall as its lines, up to the same. */
  readonly fixed: boolean;
  readonly label: string;
  readonly onScroll?: (event: UIEvent<HTMLDivElement>) => void;
  readonly bodyRef?: RefObject<HTMLDivElement | null>;
}): ReactElement => (
  // column-reverse keeps the scroll at the newest line as lines arrive, until it is scrolled up;
  // a scrolling region takes focus so a keyboard can scroll it
  <div
    ref={bodyRef}
    tabIndex={0}
    aria-label={label}
    {...(live ? { role: 'log', 'aria-live': 'polite' as const } : {})}
    onScroll={onScroll}
    className={cx(
      'flex flex-col-reverse overflow-auto focus-visible:outline-offset-[-2px]',
      fixed ? 'h-[196px] max-sm:h-[232px]' : 'max-h-[196px] max-sm:max-h-[232px]',
    )}
  >
    <pre className="m-0 px-3.5 py-2.5 font-mono text-small leading-[1.6] break-words whitespace-pre-wrap text-prose max-sm:px-3 max-sm:text-meta">
      {lines.length === 0 ? <span className="font-sans text-dim">{empty}</span> : null}
      {lines.map((line, index) => (
        // the same text can come twice, so a line is known by its place
        // eslint-disable-next-line react/no-array-index-key
        <Fragment key={index}>
          {index > 0 ? '\n' : null}
          <LogLine line={line} />
        </Fragment>
      ))}
      {mark === null ? null : (
        <>
          {'\n'}
          <span className="my-0.5 inline-block w-full border-t border-dashed border-line-strong pt-[3px] font-sans text-meta text-acc">
            {mark}
          </span>
        </>
      )}
    </pre>
  </div>
);

const LiveDot = (): ReactElement => (
  <span aria-hidden="true" className="size-1.5 flex-none rounded-round bg-ok" />
);

/** The well and its head: a title, a dim note (left out on a phone), and the head's buttons. */
const Well = ({
  label,
  title,
  meta,
  actions,
  children,
}: {
  readonly label: string;
  readonly title: ReactNode;
  readonly meta?: string;
  readonly actions: ReactNode;
  readonly children: ReactNode;
}): ReactElement => (
  <section
    aria-label={label}
    className="flex min-w-0 flex-col rounded-control bg-bg ring-1 ring-line ring-inset"
  >
    <div className="flex min-h-9 items-center gap-2 border-b border-line py-1 pr-1.5 pl-3">
      <span className="inline-flex items-center gap-[7px] text-small leading-none font-medium whitespace-nowrap text-fg">
        {title}
      </span>
      {meta === undefined ? null : (
        <span className="min-w-0 truncate text-small leading-none text-dim max-sm:hidden">
          {meta}
        </span>
      )}
      <span className="grow" />
      {actions}
    </div>
    {children}
  </section>
);

const headButton = 'gap-1.5 max-sm:min-h-9';

const CopyLog = ({ lines }: { readonly lines: ReadonlyArray<string> }): ReactElement => (
  <CopyButton text={lines.join('\n')} label="Copy the log" icon className={headButton} />
);

const LiveTitle = ({ following }: { readonly following: boolean }): ReactElement =>
  following ? (
    <>
      <LiveDot />
      Live log
    </>
  ) : (
    <>
      <Icon name="pause" size={13} strokeWidth={2} className="text-acc" />
      Paused
    </>
  );

/** Pause, or Follow while paused. */
const PauseButton = ({
  following,
  onPause,
  onFollow,
}: {
  readonly following: boolean;
  readonly onPause: () => void;
  readonly onFollow: () => void;
}): ReactElement =>
  following ? (
    <Button
      variant="ghost"
      size="sm"
      aria-label="Pause the log"
      className={headButton}
      onClick={onPause}
    >
      <Icon name="pause" size={13} strokeWidth={2} />
      Pause
    </Button>
  ) : (
    <Button
      variant="ghost"
      size="sm"
      aria-label="Follow new lines"
      className={headButton}
      onClick={onFollow}
    >
      <Icon name="down" size={13} strokeWidth={2} />
      Follow
    </Button>
  );

/** In the foot's place once no line has come for a while: how long, why, and the limit. */
const QuietNote = ({
  quietFor,
  reason,
  waited,
}: {
  readonly quietFor: number;
  readonly reason: string;
  readonly waited: { readonly elapsed: string; readonly limit: string };
}): ReactElement => (
  <div className="grid gap-2.5 border-t border-line bg-surface py-3 pr-3 pl-3.5">
    <div className="flex items-center gap-[7px] text-ui leading-[1.3] font-medium text-fg">
      <Icon name="clock" size={14} strokeWidth={1.8} className="text-dim" />
      No new lines for {durationWords(quietFor)}
    </div>
    <p className="m-0 text-label leading-normal text-prose">{reason}</p>
    <dl className="m-0 grid grid-cols-[96px_minmax(0,1fr)] gap-x-3.5 gap-y-1.5 text-label leading-[1.45] max-sm:grid-cols-1 max-sm:gap-y-0.5">
      <dt className="text-dim">Waited</dt>
      <dd className="m-0 min-w-0 text-fg">
        {waited.elapsed} <span className="text-dim">{waited.limit}, then the hub stops it</span>
      </dd>
    </dl>
  </div>
);

/** The foot: following with the last line's age, or paused with what came since and Jump. */
const LiveFoot = ({
  fresh,
  quietFor,
  onFollow,
}: {
  /** Lines since the pause, or null while following. */
  readonly fresh: number | null;
  readonly quietFor: number;
  readonly onFollow: () => void;
}): ReactElement => (
  <div
    className={cx(
      'flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-line px-3 py-2 text-small leading-[1.4] text-dim',
      fresh !== null && 'bg-acc-wash',
    )}
  >
    {fresh === null ? (
      <>
        <span className="inline-flex items-center gap-1.5 text-prose">
          <LiveDot />
          Following new lines
        </span>
        <span>{lastLineWords(quietFor)}</span>
      </>
    ) : (
      <>
        <span className="text-acc">{pausedWords(fresh)}</span>
        <span className="grow" />
        <Button variant="secondary" size="sm" className="gap-1.5" onClick={onFollow}>
          <Icon name="down" size={13} strokeWidth={2} />
          Jump to latest
        </Button>
      </>
    )}
  </div>
);

const NOTHING_YET =
  'Nothing yet: the hub reads the container’s log once a start has taken a minute. Most starts finish before then.';

/** The live log of a start in flight, with Pause and the quiet clock. */
const LiveLog = ({
  name,
  label,
  log,
  cause,
}: {
  readonly name: string;
  /** The service's name: "Postgres". */
  readonly label: string;
  readonly log: StartLog | undefined;
  readonly cause: RecoveryCause;
}): ReactElement => {
  const now = useNow();
  // what was on screen when it paused, and how many lines the log had then
  const [paused, setPaused] = useState<{
    readonly total: number;
    readonly lines: ReadonlyArray<string>;
  } | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const following = paused === null;
  useEffect(() => {
    // back to the newest line, which is the scroll's start in a column-reverse well
    if (following) {
      body.current?.scrollTo({ top: 0 });
    }
  }, [following]);
  const pause = (): void => {
    setPaused({ total: log?.total ?? 0, lines: log?.lines ?? [] });
  };
  const follow = (): void => {
    setPaused(null);
  };
  const quietFor = log === undefined ? 0 : now - log.lastLineAt;
  const quiet = following && quietFor >= QUIET_MS;
  return (
    <Well
      label={`${name} live log`}
      title={<LiveTitle following={following} />}
      meta={following && !quiet ? 'from this start · newest at the bottom' : 'from this start'}
      actions={
        // nothing to pause or copy before the first lines arrive
        log === undefined ? null : (
          <>
            <PauseButton following={following} onPause={pause} onFollow={follow} />
            <CopyLog lines={log.lines} />
          </>
        )
      }
    >
      <LogBody
        lines={paused?.lines ?? log?.lines ?? []}
        empty={NOTHING_YET}
        live
        fixed={log !== undefined}
        label={`${name} log lines`}
        bodyRef={body}
        onScroll={(event) => {
          // scrolled up off the newest line (negative in a column-reverse well): hold the view
          if (following && log !== undefined && event.currentTarget.scrollTop < -24) {
            pause();
          }
        }}
      />
      {log !== undefined && quiet ? (
        <QuietNote
          quietFor={quietFor}
          reason={quietReason(label, cause)}
          waited={recoveryClock(log.since, now)}
        />
      ) : null}
      {log !== undefined && !quiet ? (
        <LiveFoot
          fresh={paused === null ? null : log.total - paused.total}
          quietFor={quietFor}
          onFollow={follow}
        />
      ) : null}
    </Well>
  );
};

const Why = ({ lead, next }: { readonly lead: string; readonly next: string }): ReactElement => (
  <div className="grid gap-[3px]">
    <b className="text-ui leading-normal font-medium text-fg">{lead}</b>
    <span className="text-label leading-normal text-dim">{next}</span>
  </div>
);

const Hint = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <span className="text-small leading-[1.4] text-dim">{children}</span>
);

const clockTime = (iso: string): string =>
  new Date(iso).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });

interface PanelProps {
  readonly instance: ServiceInstanceView;
  /** The service's name as the catalog card shows it: "Postgres". */
  readonly label: string;
  /** What the row is called: its project's name. */
  readonly name: string;
  readonly project: string | undefined;
  /** What a project keeps in it: "database", "cache". */
  readonly holds: string;
  readonly log: StartLog | undefined;
}

const FailedPanel = ({ instance, label, name, project, holds }: PanelProps): ReactElement => {
  const words = failureWords(label, instance.service, instance.failure ?? '');
  return (
    <>
      <Why lead={words.lead} next={words.next} />
      <Well
        label={`${name} last lines`}
        title="Last lines before it stopped"
        actions={<CopyLog lines={words.lines} />}
      >
        <LogBody
          lines={words.lines}
          mark={words.mark}
          empty="The container left no log lines."
          live={false}
          fixed={false}
          label={`${name} last lines`}
        />
      </Well>
      <Hint>
        {project === undefined
          ? 'Nothing attaches it yet.'
          : `${project}’s sessions wait for it: no agent turn runs without its ${holds}.`}
      </Hint>
    </>
  );
};

const RecoveredLog = ({
  name,
  log,
}: {
  readonly name: string;
  readonly log: StartLog & { readonly endedAt: string };
}): ReactElement => (
  <Well
    label={`${name} log from this start`}
    title="Log from this start"
    meta="kept until it stops"
    actions={<CopyLog lines={log.lines} />}
  >
    <LogBody
      lines={log.lines}
      empty="The start wrote no log lines."
      live={false}
      fixed
      label={`${name} log lines`}
    />
    <div className="border-t border-line px-3 py-2 text-small leading-[1.4] text-dim">
      Started at {clockTime(log.endedAt)}, so the log stopped following. Stop or start it again to
      clear it.
    </div>
  </Well>
);

const StartingPanel = ({ instance, label, name, project, log }: PanelProps): ReactElement => {
  const cause = log?.cause ?? 'unknown';
  if (instance.recovery === null) {
    return <LiveLog name={name} label={label} log={log} cause={cause} />;
  }
  return (
    <>
      <Why lead={recoveringLead(label, cause)} next={recoveringNext(project, instance.leases)} />
      <LiveLog name={name} label={label} log={log} cause={cause} />
      <Hint>{stopHint(cause)}</Hint>
    </>
  );
};

/**
 * The panel under an instance row: a recovering start's lines and log, a normal start's log (empty
 * until a minute has passed), a recovered start's kept log, or a failed start's last lines.
 */
export const StartPanel = (props: PanelProps): ReactElement => {
  const { instance, name, log } = props;
  let body = <StartingPanel {...props} />;
  if (instance.state === 'failed') {
    body = <FailedPanel {...props} />;
  } else if (instance.state === 'running' && isRecovered(log)) {
    body = <RecoveredLog name={name} log={log} />;
  }
  return <div className="grid gap-2.5 px-4 pt-0.5 pb-3.5">{body}</div>;
};
