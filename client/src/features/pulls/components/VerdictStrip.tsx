import type { ReactElement } from 'react';

import { Icon } from '@/components/ui/Icon';
import { cx } from '@/lib/cx';
import type { MergeApproval } from '@shared/validation/Project';

import type { CiSummary, CoverageSummary, VerdictKind } from '../logic/proofModel';
import { ciLook } from './ciLook';
import { verdictLookOf } from './verdictLook';

const ciWords = (ci: CiSummary): { readonly text: string; readonly count: string | null } => {
  if (ci.state === 'passed') {
    return { text: 'CI passed', count: `${ci.done}/${ci.total}` };
  }
  if (ci.state === 'failed') {
    return { text: 'CI failed', count: `${ci.failing.length} of ${ci.total}` };
  }
  if (ci.state === 'running') {
    return { text: 'CI running', count: `${ci.done} of ${ci.total} done` };
  }
  return { text: 'No CI result', count: null };
};

const Divider = (): ReactElement => (
  <span aria-hidden="true" className="h-5 w-px flex-none bg-line-strong max-lg:hidden" />
);

interface VerdictStripProps {
  readonly verdict: VerdictKind;
  readonly merge: MergeApproval | null;
  readonly reasons: ReadonlyArray<string>;
  readonly ci: CiSummary;
  readonly coverage: CoverageSummary;
  readonly touchesNoScreen: boolean;
  readonly olderHeadSha: string | null;
}

export const VerdictStrip = ({
  verdict,
  merge,
  reasons,
  ci,
  coverage,
  touchesNoScreen,
  olderHeadSha,
}: VerdictStripProps): ReactElement => {
  const look = verdictLookOf(verdict, merge);
  const ciAppearance = ciLook[ci.state];
  const covered = touchesNoScreen || (coverage.touched > 0 && coverage.undriven.length === 0);
  const verdictBox = olderHeadSha === null ? look.box : 'bg-transparent border-line-strong';
  return (
    <section
      aria-label="Merge verdict"
      className={cx(
        'flex flex-wrap items-center gap-x-3.5 gap-y-2 border-b px-5 py-3 max-sm:px-3.5',
        verdictBox,
      )}
    >
      <span
        className={cx(
          'flex items-center gap-2 text-title font-semibold whitespace-nowrap',
          look.text,
        )}
        title={look.title ?? undefined}
      >
        <Icon name={look.icon} size={18} />
        {look.word}
      </span>
      {olderHeadSha === null ? null : (
        <span className="rounded-chip bg-surface-3 px-1.5 py-1 text-small text-dim">
          for older head <span className="font-mono">{olderHeadSha}</span>
        </span>
      )}
      <ul className="m-0 grid min-w-0 flex-1 basis-[280px] list-none gap-0.5 p-0 text-row leading-normal text-prose">
        {reasons.length === 0 ? (
          <li>
            Two-way door: no changed file matches a door path and every touched path was driven on
            this head.
          </li>
        ) : (
          reasons.map((reason) => <li key={reason}>{reason}</li>)
        )}
      </ul>
      <Divider />
      <span className="flex items-center gap-1.5 text-ui whitespace-nowrap">
        <Icon name={ciAppearance.icon} size={14} className={ciAppearance.tone} />
        {ciWords(ci).text}
        {ciWords(ci).count === null ? null : (
          <span className="font-mono text-dim">{ciWords(ci).count}</span>
        )}
        {ci.why === null ? null : <span className="text-dim">· {ci.why}</span>}
      </span>
      <Divider />
      <span className="flex items-center gap-1.5 text-ui whitespace-nowrap">
        <Icon
          name={covered ? 'checkCircle' : 'crossCircle'}
          size={14}
          className={covered ? 'text-ok' : 'text-crit'}
        />
        {coverage.driven} of {coverage.touched} paths driven
      </span>
      <span className="ml-auto flex max-w-[300px] items-start gap-1.5 text-small leading-snug text-dim max-lg:ml-0 max-lg:max-w-none">
        <Icon name="lock" size={12} className="mt-px" />
        The hub holds the merge until every front-end path is driven on this head.
      </span>
    </section>
  );
};
