import type { ReactElement } from 'react';

import { parseDiff } from '@/lib/diffLines';

import { PlainDiffRow } from './DiffRows';

/** The fence tags that mark a block as a diff. */
export const isDiffLanguage = (language: string | undefined): boolean =>
  language === 'diff' || language === 'patch';

/**
 * A diff typed as text, drawn with the Inbox's inline diff rows. It sits inside a CodeBlock's well,
 * which supplies the language tag and Copy, so it leaves room above for them. Long lines wrap.
 * O(n) time and memory in the text's length.
 */
export const DiffLines = ({ code }: { readonly code: string }): ReactElement => (
  <div
    role="table"
    aria-label="Diff"
    className="pt-[30px] pb-2.5 font-mono text-label leading-[1.65] text-fg"
  >
    {parseDiff(code).map((line, index) => (
      // lines have no identity beyond their place in the text, which never reorders
      // oxlint-disable-next-line react/no-array-index-key
      <PlainDiffRow key={index} change={line.change} text={line.text} />
    ))}
  </div>
);
