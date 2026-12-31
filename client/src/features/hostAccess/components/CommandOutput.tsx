import type { ReactElement } from 'react';
import { Link } from 'react-router';

import { Button } from '@/components/ui/Button';
import { CopyButton } from '@/components/ui/CopyButton';
import { Spinner } from '@/components/ui/Spinner';
import { inBackground } from '@/lib/background';
import { describeFailure } from '@/lib/failure';
import type { HostCommandSummary } from '@shared/validation/HostCommand';

import { useHostCommand } from '../api/queries';
import { startedLabel, tookLabel } from '../logic/commandLog';
import { neutraliseTerminalText } from '../logic/terminal';
import { LINK_CLASS_TIGHT } from '@/components/ui/linkClass';

// the hub replaces each secret value it holds with `[secret: <name>]`: marked so it reads as removed
const redaction = /(\[secret: [^\]\n]*\])/u;

/** Output text with the hub's redaction marks highlighted; everything else is plain text, never markup. */
const Scrubbed = ({ text }: { readonly text: string }): ReactElement => (
  <>
    {text.split(redaction).map((part, index) =>
      index % 2 === 1 ? (
        <span key={index} className="rounded-chip bg-warn-soft px-0.5 text-warn">
          {part}
        </span>
      ) : (
        part
      ),
    )}
  </>
);

const Note = ({ children }: { readonly children: React.ReactNode }): ReactElement => (
  <p className="m-0 text-small leading-normal text-dim">{children}</p>
);

/**
 * An opened log row: the whole command, when it started and how long it took, the session that ran
 * it, and its scrubbed output in a captioned block with Copy. Read over GET when opened (the list
 * has no output), then kept live by the pushed row, and by the pieces of output pushed while it runs. Every text a server or an agent supplied goes
 * through `neutraliseTerminalText` before it is drawn or copied.
 */
export const CommandOutput = ({
  row,
  now,
}: {
  readonly row: HostCommandSummary;
  readonly now: number;
}): ReactElement => {
  const view = useHostCommand(row.id);
  const took = tookLabel(row.startedAt, row.finishedAt);
  const command = neutraliseTerminalText(row.command ?? row.probe ?? '');
  const head = (
    <div className="pt-1 text-label leading-normal text-prose">
      <code className="font-mono [overflow-wrap:anywhere] text-fg">{command}</code> · started{' '}
      {startedLabel(row.startedAt, now)}
      {took === null ? '' : ` · ${took}`}
      {row.sessionId === null ? null : (
        <>
          {' '}
          ·{' '}
          <Link
            to={`/sessions?id=${encodeURIComponent(row.sessionId)}`}
            className={LINK_CLASS_TIGHT}
          >
            session
          </Link>
        </>
      )}
    </div>
  );
  const renderBody = (): ReactElement => {
    if (view.isPending) {
      return <Spinner label="Loading the output" />;
    }
    if (view.isError) {
      return (
        <div role="alert" className="flex flex-wrap items-center gap-2.5 text-small text-crit">
          ✕ Couldn’t load the output: {describeFailure(view.error).message}
          <Button variant="secondary" size="sm" onClick={() => inBackground(view.refetch())}>
            Retry
          </Button>
        </div>
      );
    }
    if (row.status === 'detachedPending') {
      return (
        <Note>
          ◌ Running on the server apart from the hub. Its result is collected when it ends, even if
          the hub restarts or the access has ended by then, and is sent to the agent.
        </Note>
      );
    }
    // a running command shows what it has written so far, in the same block; none yet is the note
    if (view.data.output === null || (row.status === 'running' && view.data.output === '')) {
      return (
        <Note>
          {row.status === 'running'
            ? 'Still running. Its output shows here as it arrives.'
            : 'Still running. Its output shows here when it ends.'}
        </Note>
      );
    }
    if (view.data.output === '') {
      return <Note>The command wrote no output.</Note>;
    }
    const output = neutraliseTerminalText(view.data.output);
    return (
      <>
        <div className="min-w-0 overflow-hidden rounded-control bg-bg ring-1 ring-line ring-inset">
          <div className="flex h-[30px] items-center gap-2.5 border-b border-line pr-1.5 pl-2.5 text-meta font-medium text-dim">
            Output, scrubbed
            <span className="flex-1" />
            <CopyButton text={output} idleWord="Copy output" variant="secondary" />
          </div>
          <pre className="m-0 max-h-[220px] overflow-auto px-3 py-2.5 font-mono text-small leading-[1.55] [overflow-wrap:anywhere] whitespace-pre-wrap text-prose">
            <Scrubbed text={output} />
          </pre>
        </div>
        {row.truncated ? (
          <p className="m-0 text-small text-warn">
            ▲ Truncated: the hub keeps the first 256 KiB of a command’s output; the rest was not
            stored.
          </p>
        ) : null}
      </>
    );
  };

  return (
    <div className="grid gap-2 bg-hover px-3.5 pb-3.5 shadow-[inset_2px_0_var(--color-acc)]">
      {head}
      {renderBody()}
    </div>
  );
};
