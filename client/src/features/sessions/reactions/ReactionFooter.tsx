import type { ReactElement } from 'react';

import type { ReactionView } from '@shared/validation/Reaction';

import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { InlineNotice } from '@/components/ui/InlineNotice';
import { QueuedWait } from '@/components/ui/QueuedMessage';
import { ReactionChip } from '@/components/ui/ReactionChip';
import { useNow } from '@/lib/clock';
import { formatElapsed } from '@/lib/duration';

import { chipStateOf, chipTip, failureOf, targetKeyOf } from '../logic/reactions';
import type { ReactionTarget } from './ReactionsContext';
import { useReactionQueue, useReactions } from './ReactionsContext';

const stateWords = { delivered: 'Delivered', queued: 'Queued', failed: 'Not delivered' } as const;

const reactionsOf = (
  byTarget: ReadonlyMap<string, ReadonlyArray<ReactionView>>,
  target: ReactionTarget,
): ReadonlyArray<ReactionView> => byTarget.get(targetKeyOf(target.kind, target.id)) ?? [];

export const ReactionChips = ({
  target,
}: {
  readonly target: ReactionTarget;
}): ReactElement | null => {
  const reactions = useReactions();
  if (reactions === null) {
    return null;
  }
  const held = reactionsOf(reactions.byTarget, target);
  if (held.length === 0) {
    return null;
  }
  return (
    <span role="group" aria-label="Your reactions" className="flex flex-wrap items-center gap-1.5">
      {held.map((reaction) => {
        const state = chipStateOf(reaction);
        return (
          <span key={reaction.id} className="inline-flex items-center gap-1.5">
            <ReactionChip
              emoji={reaction.emoji}
              state={state}
              tip={chipTip(reaction, reactions.agent, reactions.retired)}
              name={
                reactions.retired
                  ? `You reacted ${reaction.emoji}`
                  : `You reacted ${reaction.emoji}. ${stateWords[state]}. Remove`
              }
              onRemove={reactions.retired ? undefined : () => reactions.remove(reaction)}
            />
            {state === 'failed' && !reactions.retired ? (
              <Button
                variant="secondary"
                size="sm"
                aria-label={`Retry ${reaction.emoji}`}
                onClick={() => reactions.retry(reaction)}
                className="min-h-[26px] py-0 @max-[620px]/pane:min-h-11"
              >
                <Icon name="retry" size={13} />
                Retry
              </Button>
            ) : null}
          </span>
        );
      })}
    </span>
  );
};

const QueueNote = (): ReactElement | null => {
  const queue = useReactionQueue();
  const reactions = useReactions();
  const now = useNow();
  if (queue === null || reactions === null) {
    return null;
  }
  const elapsed = queue.since === null ? '' : `, ${formatElapsed(now - queue.since)}`;
  return (
    <QueuedWait
      agent={reactions.agent}
      step={`${queue.step}${elapsed}`}
      canForceSend={queue.canForceSend}
      onForceSend={queue.onForceSend}
      held={queue.held}
      align="start"
    />
  );
};

export const ReactionStatus = ({
  target,
}: {
  readonly target: ReactionTarget;
}): ReactElement | null => {
  const reactions = useReactions();
  if (reactions === null) {
    return null;
  }
  const held = reactionsOf(reactions.byTarget, target);
  const queued = held.some((reaction) => chipStateOf(reaction) === 'queued');
  const failed = held.filter((reaction) => chipStateOf(reaction) === 'failed');
  const failures = [...new Set(failed.map((reaction) => failureOf(reaction)))];
  const problem =
    reactions.problem?.targetKey === targetKeyOf(target.kind, target.id)
      ? reactions.problem.message
      : null;
  if (!queued && failed.length === 0 && problem === null) {
    return null;
  }
  return (
    <div className="grid justify-items-start gap-1 text-small leading-[1.3] text-dim">
      {queued ? <QueueNote /> : null}
      {failures.map((failure) => (
        <p key={failure} className="m-0">
          {failure}
        </p>
      ))}
      {problem === null ? null : (
        <InlineNotice tone="warn" boxed>
          {problem}
        </InlineNotice>
      )}
    </div>
  );
};
