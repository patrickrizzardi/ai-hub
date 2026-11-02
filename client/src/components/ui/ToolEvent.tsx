import type { ReactElement, ReactNode } from 'react';
import { useLayoutEffect, useRef } from 'react';

import { cx } from '@/lib/cx';

import { EventRow } from './EventRow';
import type { IconName } from './Icon';
import { Icon } from './Icon';
import { Markdown } from './Markdown';
import { Spinner } from './Spinner';

export type ToolStatus = 'running' | 'done' | 'failed';

/** The icon of each tool the agents call; any other tool gets a plain dash. */
const toolIcons: Record<string, IconName> = {
  Agent: 'agent',
  Read: 'file',
  Grep: 'search',
  Bash: 'terminal',
  Edit: 'edit',
};

export type OutputTone = 'strong' | 'ok' | 'crit' | 'faint';

const outputTones: Record<OutputTone, string> = {
  strong: 'text-fg',
  ok: 'text-ok',
  crit: 'text-crit',
  faint: 'text-faint',
};

/** A run of a tool's output in one colour: a path, a passing line, a removed line, a line number. */
export const OutputText = ({
  tone,
  children,
}: {
  readonly tone: OutputTone;
  readonly children: ReactNode;
}): ReactElement => <span className={outputTones[tone]}>{children}</span>;

// How far from the bottom a live well still counts as following the end of the text.
const FOLLOW_SLACK_PX = 8;

/**
 * A tool's output as a dark mono well that scrolls inside itself. `live` ends it with a blinking
 * cursor, the tool is still writing, and keeps the well at the end of the text as it grows until
 * the reader scrolls up, and again once they scroll back down.
 */
export const ToolOutput = ({
  live = false,
  children,
}: {
  readonly live?: boolean;
  readonly children: ReactNode;
}): ReactElement => {
  const well = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  useLayoutEffect(() => {
    const element = well.current;
    if (live && following.current && element !== null) {
      element.scrollTop = element.scrollHeight;
    }
  }, [live, children]);
  return (
    // focusable so a keyboard user can scroll long output
    <div
      ref={well}
      tabIndex={0}
      onScroll={(event) => {
        const { scrollHeight, scrollTop, clientHeight } = event.currentTarget;
        following.current = scrollHeight - scrollTop - clientHeight <= FOLLOW_SLACK_PX;
      }}
      className={cx(
        'mt-0.5 mb-2 ml-[34px] max-h-[210px] overflow-auto rounded-control bg-bg px-3 py-2.5 font-mono text-label leading-[1.6] break-words whitespace-pre-wrap text-dim ring-1 ring-line ring-inset',
        live &&
          "after:inline-block after:h-[1.1em] after:w-[7px] after:animate-caret after:bg-acc after:align-[-3px] after:content-['']",
      )}
    >
      {children}
    </div>
  );
};

/**
 * A tool output that is another agent's words: each part's status line ("Session …: finished. Ran
 * 21.2 s, used …") small above it, and the reply as markdown at reading size, whole, with no well
 * of its own to scroll.
 */
export const ToolReply = ({
  sections,
}: {
  readonly sections: ReadonlyArray<{ readonly status: string; readonly reply: string }>;
}): ReactElement => (
  <div className="mt-0.5 mb-2 ml-[34px] grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4">
    {sections.map(({ status, reply }, at) => (
      // the parts are fixed once the result arrives, so their place is their identity
      // eslint-disable-next-line react/no-array-index-key
      <div key={at} className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1.5">
        {status === '' ? null : <p className="m-0 text-small break-words text-faint">{status}</p>}
        {reply === '' ? null : <Markdown source={reply} />}
      </div>
    ))}
  </div>
);

interface ToolEventProps {
  /** The tool's name, which picks its icon: "Read", "Bash". */
  readonly tool: string;
  /** The word shown in bold; the tool's name unless a verb reads better ("Ran"). */
  readonly label?: string;
  /** What it was called on: a path, a command, a search. */
  readonly target: string;
  /** A result in few words, such as "212 lines" or "14 pass". */
  readonly result?: string;
  /** How long it ran, or has run so far: "3.2s". */
  readonly duration: string;
  readonly status: ToolStatus;
  /** One sentence on what the status and the time mean, shown on hover and focus of the line. */
  readonly tip: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /**
   * What the model is typing into the call right now (the end of it), shown under the line, folded
   * or not, in a live well that follows it. Absent once the call is whole.
   */
  readonly typing?: string;
  /** The output, as a `ToolOutput`. */
  readonly children?: ReactNode;
}

/** One tool call in the transcript: a line that opens to the tool's output. */
export const ToolEvent = ({
  tool,
  label,
  target,
  result,
  duration,
  status,
  tip,
  open,
  onOpenChange,
  typing,
  children,
}: ToolEventProps): ReactElement => {
  const iconName = toolIcons[tool];
  const figures = result === undefined ? duration : `${result} · ${duration}`;
  let body: ReactNode = open ? children : null;
  if (typing !== undefined) {
    body = <ToolOutput live>{typing}</ToolOutput>;
  }
  return (
    <EventRow
      icon={
        iconName === undefined ? (
          <span className="h-px w-3 bg-faint" />
        ) : (
          <Icon name={iconName} size={14} />
        )
      }
      name={label ?? tool}
      detail={target}
      trailing={
        status === 'running' ? (
          <>
            <span className="flex-none font-mono text-small leading-none text-acc">{duration}</span>
            <Spinner size={12} label="Running" />
          </>
        ) : (
          <>
            <span className="flex-none font-mono text-small leading-none text-dim">{figures}</span>
            {status === 'done' ? (
              <Icon name="check" size={13} className="text-ok" />
            ) : (
              <Icon name="close" size={13} className="text-crit" />
            )}
            <span className="sr-only">{status === 'done' ? 'done' : 'failed'}</span>
          </>
        )
      }
      tip={tip}
      open={open}
      onOpenChange={onOpenChange}
    >
      {body}
    </EventRow>
  );
};
