import type { RuleFileProblem, RuleFilePublished } from '@shared/validation/RuleSync';
import type { ReactElement } from 'react';
import { Link } from 'react-router';

import { Banner } from '@/components/ui/Banner';

import type { RuleCardOutcome } from '../api/ruleCards';
import { Ago, linkClass } from './DetailParts';

/** Where the file change went, as a clause of the Done banner. */
const PublishedWords = ({ published }: { readonly published: RuleFilePublished }): ReactElement => {
  if (published.kind === 'pullRequest') {
    return (
      <>
        The file change is on{' '}
        <a href={published.url} target="_blank" rel="noopener noreferrer" className={linkClass}>
          rules-sync PR #{published.number}
        </a>
        .
      </>
    );
  }
  if (published.kind === 'branch') {
    return (
      <>
        The file change is on the branch <span className="font-mono">{published.branch}</span>; its
        merge waits in your Inbox.
      </>
    );
  }
  if (published.kind === 'landed') {
    return <>The file change is on the default branch already.</>;
  }
  return <>The file change has not been sent yet: the hub sends it on its next sync.</>;
};

/** What the owner did to the card, confirmed at the top of its body: Done, or Dismissed. */
export const RuleCardOutcomeBanner = ({
  outcome,
}: {
  readonly outcome: RuleCardOutcome;
}): ReactElement =>
  outcome.kind === 'fixed' ? (
    <Banner tone="ok">
      <b>Imported.</b> <span className="font-mono">{outcome.result.ruleName}</span> is in{' '}
      {outcome.card.projectName}&rsquo;s library.{' '}
      <PublishedWords published={outcome.result.published} />
    </Banner>
  ) : (
    <Banner tone="neutral">
      <b>Dismissed</b> <Ago iso={outcome.at} />. The file stays out of the library until it changes
      in the repository.
    </Banner>
  );

/** What is wrong with the file, first on the card: each problem's own sentence, as the hub words it. */
export const RuleProblemBanner = ({
  problems,
  fixable,
}: {
  readonly problems: ReadonlyArray<RuleFileProblem>;
  readonly fixable: boolean;
}): ReactElement => (
  <Banner tone="crit" role="note">
    <span className="grid gap-1">
      {problems.map((problem) => (
        <span key={`${problem.kind}-${problem.field}`}>
          <b>{problem.message}</b>
          {problem.kind === 'nameTaken' ? (
            <>
              {' '}
              <Link to={`/library?section=rules&id=${problem.clash.ruleId}`} className={linkClass}>
                Open the existing rule
              </Link>
              .
            </>
          ) : null}
        </span>
      ))}
      <span>
        The hub left the file out of the library.{' '}
        {fixable
          ? 'Correct it below, or fix the file in the repository and dismiss this.'
          : 'This card cannot fix it: fix the file in the repository and dismiss this.'}
      </span>
    </span>
  </Banner>
);
