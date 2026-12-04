import type { UnimportableRuleCard } from '@shared/validation/RuleSync';
import type { ReactElement } from 'react';
import { useEffect, useRef } from 'react';
import { Link } from 'react-router';

import { Badge } from '@/components/ui/Badge';
import { ItemId } from '@/components/ui/ItemId';
import { KindTag } from '@/components/ui/KindTag';

import { useProjects } from '../../library/api/queries';
import type { RuleCardOutcome } from '../api/ruleCards';
import type { ApprovalDetailProps } from './ApprovalDetail';
import { Ago, DetailHeader, linkClass } from './DetailParts';
import { RuleCardOutcomeBanner } from './RuleFileBanners';
import { RuleFileEditor } from './RuleFileEditor';

interface RuleFileDetailProps extends Omit<ApprovalDetailProps, 'answered'> {
  /** The card as the hub reads it now; undefined once it has left the list, with `outcome` set. */
  readonly card: UnimportableRuleCard | undefined;
  /** What the owner did to the card here, which the cache keeps for as long as the page is open. */
  readonly outcome: RuleCardOutcome | null;
}

/**
 * An unimportable-rule card in the Inbox (card #519): the header, then either the live editor or,
 * once the owner has fixed or dismissed it, that answer. The answer comes from `outcome`, never from
 * a new read of the card, which may 404 once the fixed file is on the default branch. The parent keys
 * it by card.
 */
export const RuleFileDetail = ({
  task,
  card: held,
  outcome,
  focusTitle,
  onBack,
  onDecided,
}: RuleFileDetailProps): ReactElement | null => {
  const card = held ?? outcome?.card;
  const projects = useProjects().data;
  const titleRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focusTitle) {
      titleRef.current?.focus();
    }
  }, [focusTitle]);
  if (card === undefined) {
    return null;
  }
  const project =
    task.projectId === null
      ? card.projectName
      : (projects?.find((one) => one.id === task.projectId)?.name ?? card.projectName);
  let body: ReactElement | null = null;
  if (outcome !== null) {
    body = (
      <div className="grid min-h-0 flex-1 content-start gap-5 overflow-auto px-5 pt-[18px] pb-6 max-[760px]:px-4 max-[760px]:pt-4">
        <RuleCardOutcomeBanner outcome={outcome} />
      </div>
    );
  } else if (held !== undefined) {
    body = <RuleFileEditor card={held} onDecided={onDecided} titleRef={titleRef} />;
  }
  return (
    <>
      <DetailHeader
        titleRef={titleRef}
        onBack={onBack}
        title={
          <>
            Rule sync can&rsquo;t import <span className="font-mono text-[16px]">{card.path}</span>
          </>
        }
        tags={
          <>
            <KindTag kind="approval" />
            <Badge>{project}</Badge>
          </>
        }
        ownId={<ItemId kind="card" id={task.id} />}
        meta={
          <>
            <b className="font-semibold text-fg">Rules sync</b> filed this{' '}
            <Ago iso={task.statusChangedAt} />
            {card.fileUrl === null ? null : (
              <>
                {' · '}
                <a
                  href={card.fileUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={linkClass}
                >
                  Open the file on GitHub
                </a>
              </>
            )}
            {' · '}
            <Link to={`/board?card=${task.id}`} className={linkClass}>
              Open the card on the board
            </Link>
          </>
        }
      />
      {body}
    </>
  );
};
