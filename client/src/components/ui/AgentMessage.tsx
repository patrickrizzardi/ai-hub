import type { ReactElement, ReactNode } from 'react';

import { cx } from '@/lib/cx';

import { Markdown } from './Markdown';

/** The head of an agent's turn: its name over a cyan ring mark. */
export const AgentName = ({ name }: { readonly name: string }): ReactElement => (
  <span className="flex items-center gap-2 text-small leading-none font-semibold text-fg">
    <span
      aria-hidden="true"
      className="grid size-4 place-items-center rounded-round border-[1.5px] border-acc"
    >
      <span className="size-[5px] rounded-round bg-acc" />
    </span>
    {name}
  </span>
);

/**
 * An agent's turn: its name over a cyan ring mark, then what it said, unboxed on the left. The
 * children are its narration (`Narration`), dispatch cards and `FinalAnswer`. Place it in a grid
 * column, the way the transcript lays out its messages.
 */
export const AgentMessage = ({
  name,
  children,
}: {
  readonly name: string;
  readonly children: ReactNode;
}): ReactElement => (
  <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1.5">
    <AgentName name={name} />
    {children}
  </div>
);

/** A line of text the model never saw (cut): small, dim and marked with an arrow. Narration is `Narration`. */
export const InterimLine = ({ children }: { readonly children: ReactNode }): ReactElement => (
  <div className="flex items-baseline gap-2 pl-6 text-ui leading-normal text-dim">
    <span aria-hidden="true" className="text-faint">
      ↳
    </span>
    <span className="min-w-0">{children}</span>
  </div>
);

// The caret a live tool output has (ToolOutput), after the last paragraph, or after the last list
// item when the text ends in a list. Written out in full: Tailwind only finds class names that
// appear whole in the source.
const writingCaret = [
  "[&>div>p:last-child]:after:ml-0.5 [&>div>p:last-child]:after:inline-block [&>div>p:last-child]:after:h-[1.05em] [&>div>p:last-child]:after:w-[7px] [&>div>p:last-child]:after:animate-caret [&>div>p:last-child]:after:bg-acc [&>div>p:last-child]:after:align-[-3px] [&>div>p:last-child]:after:content-['']",
  "[&>div>:is(ul,ol):last-child>li:last-child]:after:ml-0.5 [&>div>:is(ul,ol):last-child>li:last-child]:after:inline-block [&>div>:is(ul,ol):last-child>li:last-child]:after:h-[1.05em] [&>div>:is(ul,ol):last-child>li:last-child]:after:w-[7px] [&>div>:is(ul,ol):last-child>li:last-child]:after:animate-caret [&>div>:is(ul,ol):last-child>li:last-child]:after:bg-acc [&>div>:is(ul,ol):last-child>li:last-child]:after:align-[-3px] [&>div>:is(ul,ol):last-child>li:last-child]:after:content-['']",
].join(' ');

/**
 * Narration: the agent's text between tool calls, drawn as markdown at body size with a grey rule
 * on its left. It sits close to the answer in size, so the rule, the missing footer and its place
 * above the answer are what mark it as not the answer.
 */
export const Narration = ({
  source,
  writing = false,
}: {
  readonly source: string;
  /** The agent is still writing it: a blinking caret ends the text, as a live tool output has. */
  readonly writing?: boolean;
}): ReactElement => (
  <div
    className={cx(
      'ml-6 min-w-0 border-0 border-l-2 border-solid border-line-strong py-px pl-3',
      writing && writingCaret,
    )}
  >
    <Markdown source={source} size="narration" />
  </div>
);
