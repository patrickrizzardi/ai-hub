import type { ReactElement } from 'react';

import { parseDiff } from '@/lib/diffLines';

import { PlainDiffRow } from './DiffRows';

export const isDiffLanguage = (language: string | undefined): boolean =>
  language === 'diff' || language === 'patch';

export const DiffLines = ({ code }: { readonly code: string }): ReactElement => (
  <div
    role="table"
    aria-label="Diff"
    className="pt-[30px] pb-2.5 font-mono text-label leading-[1.65] text-fg"
  >
    {parseDiff(code).map((line, index) => (
      // oxlint-disable-next-line react/no-array-index-key
      <PlainDiffRow key={index} change={line.change} text={line.text} />
    ))}
  </div>
);
