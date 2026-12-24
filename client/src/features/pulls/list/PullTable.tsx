import type { ReactElement, ReactNode } from 'react';
import { useRef } from 'react';
import { Link, useNavigate } from 'react-router';

import { inBackground } from '@/lib/background';
import { cx } from '@/lib/cx';
import { useElementSize } from '@/lib/useElementSize';
import type { MergeApproval } from '@shared/validation/Project';

import { useMergeSettings } from '../api/useMergeSetting';
import type { ListedPull } from '../logic/pullListModel';
import { whenText } from '../logic/pullListModel';
import { CiMark, GithubLink, GithubState, HubChip, ProofMark } from '../status/PrStatusMarks';
import { isOpen, updatedTextOf } from '../status/prStatusModel';
import { FromHubTag } from './FromHubTag';
import { RuleSyncTitle } from './PullRow';

const headCell =
  'sticky top-0 z-10 h-8 border-b border-line-strong bg-surface-2 px-2 text-left text-small font-medium whitespace-nowrap text-dim';

const CARDS_BELOW_PX = 640;

const WIDE_FROM_PX = 1100;

const NotRead = (): ReactElement => (
  <span aria-label="not read" role="img" className="text-dim">
    —
  </span>
);

const TitleText = ({ listed }: { readonly listed: ListedPull }): ReactElement => {
  const { pull } = listed;
  return (
    <span
      title={`#${pull.number} ${pull.title}`}
      className={cx(
        'line-clamp-2 text-ui leading-[1.35] font-medium',
        isOpen(pull) ? 'text-fg' : 'text-prose',
      )}
    >
      {pull.ruleSync === null ? (
        <>
          <span className="mr-1.5 inline-block rounded-chip border border-line-strong px-1 py-0.5 align-[1px] font-mono text-micro leading-none text-dim">
            {pull.baseRef}
          </span>
          {pull.title}
        </>
      ) : (
        <RuleSyncTitle rules={pull.ruleSync.rules} />
      )}
    </span>
  );
};

const HubCell = ({
  listed,
  merge,
}: {
  readonly listed: ListedPull;
  readonly merge: MergeApproval | null;
}): ReactNode => {
  const { pull } = listed;
  if (pull.ruleSync !== null) {
    return <FromHubTag />;
  }
  return isOpen(pull) ? <HubChip pull={pull} merge={merge} /> : <NotRead />;
};

const RowTitleLink = ({
  listed,
  children,
}: {
  readonly listed: ListedPull;
  readonly children: ReactNode;
}): ReactElement => {
  const { pull, projectId } = listed;
  return pull.ruleSync === null ? (
    <Link
      to={`/projects/${projectId}/pulls/${pull.number}`}
      className="block text-fg no-underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acc"
    >
      {children}
    </Link>
  ) : (
    <a
      href={pull.ruleSync.filesUrl}
      target="_blank"
      rel="noreferrer noopener"
      className="block text-fg no-underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acc"
    >
      {children}
    </a>
  );
};

const TableRow = ({
  listed,
  merge,
  now,
  wide,
}: {
  readonly listed: ListedPull;
  readonly merge: MergeApproval | null;
  readonly now: Date;
  readonly wide: boolean;
}): ReactElement => {
  const { pull, projectId } = listed;
  const navigate = useNavigate();
  const open = isOpen(pull);
  const proofRead = open && pull.ruleSync === null;
  const cellClass = 'h-10 border-b border-line p-2 align-middle';
  return (
    <tr
      onClick={(event) => {
        if (pull.ruleSync === null && !(event.target as HTMLElement).closest('a')) {
          inBackground(Promise.resolve(navigate(`/projects/${projectId}/pulls/${pull.number}`)));
        }
      }}
      className="cursor-pointer hover:bg-hover [&:hover>td]:bg-hover"
    >
      <td className={cx(cellClass, 'w-[52px] font-mono text-ui font-medium text-dim')}>
        #{pull.number}
      </td>
      <td className={cx(cellClass, 'max-w-0 min-w-[240px]')}>
        <RowTitleLink listed={listed}>
          <TitleText listed={listed} />
        </RowTitleLink>
      </td>
      {wide ? (
        <>
          <td className={cx(cellClass, 'font-mono text-small whitespace-nowrap text-dim')}>
            {whenText(pull, now).text.replace(/^updated /, '')}
          </td>
          <td className={cx(cellClass, 'text-small text-dim')}>{pull.openedBy ?? '—'}</td>
        </>
      ) : null}
      <td className={cellClass}>
        <GithubState pull={pull} />
      </td>
      <td className={cellClass}>{open ? <CiMark pull={pull} /> : <NotRead />}</td>
      <td className={cellClass}>{proofRead ? <ProofMark pull={pull} /> : <NotRead />}</td>
      <td className={cellClass}>
        <HubCell listed={listed} merge={merge} />
      </td>
      <td className={cx(cellClass, 'text-right')}>
        <GithubLink pull={pull} look="icon" />
      </td>
    </tr>
  );
};

const Card = ({
  listed,
  merge,
  now,
}: {
  readonly listed: ListedPull;
  readonly merge: MergeApproval | null;
  readonly now: Date;
}): ReactElement => {
  const { pull } = listed;
  const open = isOpen(pull);
  return (
    <li className="grid min-h-16 grid-cols-[auto_minmax(0,1fr)] gap-x-2.5 gap-y-1.5 border-b border-line px-3 py-2.5 [grid-template-areas:'num_hub'_'ttl_ttl'_'facts_facts'_'link_link']">
      <span className="font-mono text-ui font-medium text-dim [grid-area:num]">#{pull.number}</span>
      <span className="justify-self-end [grid-area:hub]">
        <HubCell listed={listed} merge={merge} />
      </span>
      <span className="[grid-area:ttl]">
        <RowTitleLink listed={listed}>
          <TitleText listed={listed} />
        </RowTitleLink>
      </span>
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-small text-dim [grid-area:facts]">
        <GithubState pull={pull} />
        {open ? (
          <>
            ·<CiMark pull={pull} />
            {pull.ruleSync === null ? (
              <>
                ·<ProofMark pull={pull} />
              </>
            ) : null}
          </>
        ) : (
          <>· {updatedTextOf(pull, now)}</>
        )}
      </span>
      <GithubLink pull={pull} look="long" className="min-h-11 [grid-area:link]" />
    </li>
  );
};

const HeadCell = ({
  children,
  className,
}: {
  readonly children: ReactNode;
  readonly className?: string;
}): ReactElement => (
  <th scope="col" className={cx(headCell, className)}>
    {children}
  </th>
);

export const PullTable = ({
  rows,
  now,
  label,
}: {
  readonly rows: ReadonlyArray<ListedPull>;
  readonly now: Date;
  readonly label: string;
}): ReactElement => {
  const mergeOf = useMergeSettings();
  const frame = useRef<HTMLDivElement>(null);
  const { width } = useElementSize(frame);
  const asCards = width !== 0 && width < CARDS_BELOW_PX;
  return (
    <div ref={frame} className="overflow-clip rounded-control bg-panel ring-1 ring-line ring-inset">
      {asCards ? (
        <ul aria-label={label} className="m-0 list-none p-0">
          {rows.map((listed) => (
            <Card
              key={`${listed.projectId}-${listed.pull.number}`}
              listed={listed}
              merge={mergeOf(listed.projectId)}
              now={now}
            />
          ))}
        </ul>
      ) : (
        <table aria-label={label} className="w-full border-collapse text-small">
          <thead>
            <tr>
              <HeadCell>#</HeadCell>
              <HeadCell>Title</HeadCell>
              {width >= WIDE_FROM_PX ? (
                <>
                  <HeadCell>Updated</HeadCell>
                  <HeadCell>Opened by</HeadCell>
                </>
              ) : null}
              <HeadCell>GitHub</HeadCell>
              <HeadCell>CI</HeadCell>
              <HeadCell>Proof</HeadCell>
              <HeadCell>Hub</HeadCell>
              <HeadCell className="text-right">
                <span className="sr-only">View in GitHub</span>
              </HeadCell>
            </tr>
          </thead>
          <tbody>
            {rows.map((listed) => (
              <TableRow
                key={`${listed.projectId}-${listed.pull.number}`}
                listed={listed}
                merge={mergeOf(listed.projectId)}
                now={now}
                wide={width >= WIDE_FROM_PX}
              />
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
};
