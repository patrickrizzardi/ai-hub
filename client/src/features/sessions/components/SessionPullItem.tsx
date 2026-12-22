import type { ReactElement } from 'react';

import { Icon } from '@/components/ui/Icon';
import type { SessionPullRow } from '@shared/validation/SessionPulls';

import { useMergeSetting } from '../../pulls/api/useMergeSetting';
import { VerdictChip } from '../../pulls/list/VerdictChip';
import { whenText } from '../../pulls/logic/pullListModel';

interface SessionPullItemProps {
  readonly pull: SessionPullRow;
  /** The session whose header shows the list: its own PRs carry no agent name. */
  readonly sessionId: string;
  readonly now: Date;
}

/** One row of the PRs menu: number, title, when and drives, who opened it, and the verdict chip. */
export const SessionPullItem = ({ pull, sessionId, now }: SessionPullItemProps): ReactElement => {
  const merge = useMergeSetting(pull.projectId);
  const when = whenText(pull, now);
  const openedBelow = pull.openedBySessionId !== sessionId && pull.openedByAgent !== null;
  return (
    <span
      title={`#${pull.number} ${pull.title}`}
      className="grid min-h-[38px] grid-cols-[48px_minmax(0,1fr)_148px] items-center gap-x-3 gap-y-[5px] [grid-template-areas:'num_ttl_chip'_'num_sub_chip'] max-sm:min-h-[50px] max-sm:grid-cols-[auto_minmax(0,1fr)] max-sm:gap-y-1.5 max-sm:[grid-template-areas:'num_chip'_'ttl_ttl'_'sub_sub']"
    >
      <span className="self-start pt-px font-mono text-ui font-medium text-dim [grid-area:num] max-sm:self-center max-sm:pt-0">
        #{pull.number}
      </span>
      <span className="line-clamp-2 text-row leading-[1.35] font-medium [grid-area:ttl]">
        {pull.draft ? (
          <span className="mr-1.5 inline-block rounded-chip bg-surface-3 px-[5px] py-[3px] align-[1px] text-micro leading-none font-medium text-dim ring-1 ring-line-strong ring-inset">
            Draft
          </span>
        ) : null}
        {pull.title}
      </span>
      <span className="font-mono text-small leading-[1.45] text-dim [grid-area:sub]">
        {when.newPush ? (
          <span className="inline-flex items-center gap-1 text-warn">
            <Icon name="warn" size={12} />
            {when.text}
          </span>
        ) : (
          when.text
        )}
        {' · '}
        <span className="whitespace-nowrap">
          <b className="font-medium text-fg">{pull.driveCount}</b>{' '}
          {pull.driveCount === 1 ? 'drive' : 'drives'}
        </span>
        {openedBelow ? (
          <span className="font-sans whitespace-nowrap"> · by {pull.openedByAgent}</span>
        ) : null}
      </span>
      <span className="flex justify-end [grid-area:chip]">
        <VerdictChip verdict={pull.verdict} merge={merge} />
      </span>
    </span>
  );
};
