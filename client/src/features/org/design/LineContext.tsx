import type { ReactElement } from 'react';
import { useState } from 'react';

import { Icon } from '@/components/ui/Icon';
import type { useAgent } from '@/features/library/api/queries';
import { cx } from '@/lib/cx';

/* The hub's text about the seat's agent's lines, as the server worked it out (the agent's own GET). */
export const LineContext = ({
  agent,
}: {
  readonly agent: ReturnType<typeof useAgent>;
}): ReactElement => {
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set([0]));
  if (!agent.isSuccess) {
    return (
      <p className="m-0 px-3.5 py-3.5 text-label text-dim">
        {agent.isError ? 'The line context could not be loaded.' : 'Loading the line context…'}
      </p>
    );
  }
  const blocks = agent.data.contextBreakdown.lineContext;
  if (blocks.length === 0) {
    return (
      <p className="m-0 px-3.5 py-3.5 text-label leading-normal text-dim">
        This seat has no lines yet, so the hub adds nothing to its prompt.
      </p>
    );
  }
  return (
    <div>
      {blocks.map((block, index) => (
        <div key={`${block.kind}${index}`} className="border-b border-line">
          <button
            type="button"
            aria-expanded={open.has(index)}
            onClick={() =>
              setOpen((was) => {
                const next = new Set(was);
                if (next.has(index)) {
                  next.delete(index);
                } else {
                  next.add(index);
                }
                return next;
              })
            }
            className="grid w-full cursor-pointer grid-cols-[14px_minmax(0,1fr)_auto] items-center gap-2 border-0 bg-transparent px-3.5 py-[9px] text-left text-ui hover:bg-surface-2"
          >
            <Icon
              name="chevron"
              size={13}
              className={cx('text-faint transition-transform', open.has(index) && 'rotate-90')}
            />
            <span>{block.title}</span>
            <span className="font-mono text-small text-dim">
              {block.tokens === null ? 'measuring' : `${block.tokens} tok`}
            </span>
          </button>
          {open.has(index) ? (
            <pre className="mx-3.5 mt-0 mb-2.5 overflow-auto rounded-control bg-bg px-2.5 py-[9px] font-mono text-small leading-[1.6] break-words whitespace-pre-wrap text-dim shadow-[inset_2px_0_0_var(--color-acc-deep)]">
              {block.text}
            </pre>
          ) : null}
        </div>
      ))}
      <div className="grid gap-1.5 px-3.5 pt-2.5 pb-3 text-label text-dim">
        <div className="flex justify-between text-ui text-fg">
          <span>Added by the hub</span>
          <b className="font-mono font-medium">
            {blocks.reduce((sum, block) => sum + (block.tokens ?? 0), 0)} tok · {blocks.length}{' '}
            {blocks.length === 1 ? 'block' : 'blocks'}
          </b>
        </div>
        <span>A chart edit reaches a running session with its next message.</span>
      </div>
    </div>
  );
};
