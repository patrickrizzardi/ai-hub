import type { ReactElement } from 'react';
import { Link } from 'react-router';

import { Icon } from '@/components/ui/Icon';
import { cx } from '@/lib/cx';

import type { ListedPull } from '../logic/pullListModel';
import { whenText } from '../logic/pullListModel';
import { FromHubTag } from './FromHubTag';
import { useMergeSetting } from '../api/useMergeSetting';
import { VerdictChip } from './VerdictChip';

const rowGrid = {
  plain:
    "grid-cols-[52px_minmax(0,1fr)_116px_152px_74px_14px] [grid-template-areas:'num_ttl_when_chip_drv_go'] @max-[560px]:grid-cols-[auto_minmax(0,1fr)_auto_14px] @max-[560px]:[grid-template-areas:'num_chip_chip_go'_'ttl_ttl_ttl_go'_'when_when_drv_go']",
  withProject:
    "grid-cols-[104px_46px_minmax(0,1fr)_112px_150px_68px_14px] [grid-template-areas:'proj_num_ttl_when_chip_drv_go'] @max-[560px]:grid-cols-[minmax(0,auto)_auto_1fr_14px] @max-[560px]:[grid-template-areas:'proj_num_chip_go'_'ttl_ttl_ttl_go'_'when_when_drv_go'] @max-[320px]:[grid-template-areas:'proj_num_num_go'_'chip_chip_chip_go'_'ttl_ttl_ttl_go'_'when_when_drv_go']",
};

const rowClass = (withProject: boolean): string =>
  cx(
    'relative grid min-h-[50px] items-center gap-x-3.5 px-3.5 py-[9px] text-fg no-underline hover:bg-hover active:bg-surface-3 focus-visible:rounded-control focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc @max-[560px]:min-h-16 @max-[560px]:gap-y-1.5 @max-[560px]:py-3',
    withProject ? rowGrid.withProject : rowGrid.plain,
  );

export const RuleSyncTitle = ({
  rules,
}: {
  readonly rules: ReadonlyArray<string> | null;
}): ReactElement =>
  rules === null || rules.length === 0 ? (
    <>
      Sync project rules from the hub{' '}
      <span className="font-mono text-small font-normal text-dim">(changed files not listed)</span>
    </>
  ) : (
    <>
      Rules from the hub{' '}
      <span className="font-mono text-small font-medium text-dim">({rules.length})</span>:{' '}
      <span className="font-mono text-small font-normal text-dim">{rules.join(', ')}</span>
    </>
  );

interface PullRowProps {
  readonly listed: ListedPull;
  readonly showProject: boolean;
  readonly now: Date;
}

export const PullRow = ({ listed, showProject, now }: PullRowProps): ReactElement => {
  const { pull, projectId, projectName } = listed;
  const merge = useMergeSetting(projectId);
  const when = whenText(pull, now);
  const ended = pull.state !== 'open';
  const className = rowClass(showProject);
  const projectCell = showProject ? (
    <span className="truncate text-label text-prose [grid-area:proj] @max-[560px]:max-w-[150px]">
      {projectName}
    </span>
  ) : null;
  const number = (
    <span className="font-mono text-ui font-medium text-dim [grid-area:num]">#{pull.number}</span>
  );
  const whenCell = (
    <span
      className={cx(
        'inline-flex items-center gap-1 font-mono text-small whitespace-nowrap [grid-area:when]',
        when.newPush ? 'text-warn' : 'text-dim',
      )}
    >
      {when.newPush ? <Icon name="warn" size={12} /> : null}
      {when.text}
    </span>
  );
  if (pull.ruleSync !== null) {
    return (
      <li>
        <a
          href={pull.ruleSync.filesUrl}
          target="_blank"
          rel="noreferrer noopener"
          title={`#${pull.number} ${pull.title}. Opens its changed files on GitHub, in a new tab.`}
          className={className}
        >
          {projectCell}
          {number}
          <span
            className={cx(
              'min-w-0 text-row leading-[1.35] font-medium [grid-area:ttl]',
              ended && 'text-prose',
            )}
          >
            <span className="line-clamp-2">
              <RuleSyncTitle rules={pull.ruleSync.rules} />
            </span>
          </span>
          {whenCell}
          <FromHubTag />
          <span className="text-right text-small whitespace-nowrap text-dim [grid-area:drv]">
            no drives
          </span>
          <Icon name="external" size={14} className="text-dim [grid-area:go]" />
        </a>
      </li>
    );
  }
  return (
    <li>
      <Link
        to={`/projects/${projectId}/pulls/${pull.number}`}
        title={`#${pull.number} ${pull.title}`}
        className={className}
      >
        {projectCell}
        {number}
        <span
          className={cx(
            'min-w-0 text-row leading-[1.35] font-medium [grid-area:ttl]',
            ended && 'text-prose',
          )}
        >
          <span className="line-clamp-2">
            {pull.draft ? (
              <span className="mr-1.5 inline-block rounded-chip bg-surface-2 px-[5px] py-[3px] align-[1px] text-micro leading-none font-medium text-dim ring-1 ring-line-strong ring-inset">
                Draft
              </span>
            ) : null}
            {pull.title}
          </span>
        </span>
        {whenCell}
        <VerdictChip verdict={pull.verdict} merge={merge} />
        <span className="text-right text-small whitespace-nowrap text-dim [grid-area:drv]">
          <b
            className={cx(
              'font-mono text-ui font-medium',
              pull.driveCount === 0 ? 'text-dim' : 'text-fg',
            )}
          >
            {pull.driveCount}
          </b>{' '}
          {pull.driveCount === 1 ? 'drive' : 'drives'}
        </span>
        <Icon name="chevron" size={14} className="text-dim [grid-area:go]" />
      </Link>
    </li>
  );
};
