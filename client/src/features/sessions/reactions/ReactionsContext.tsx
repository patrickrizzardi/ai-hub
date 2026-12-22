import type { ReactElement, ReactNode } from 'react';
import { createContext, useContext, useMemo, useState } from 'react';

import type { ReactionTargetKind, ReactionView } from '@shared/validation/Reaction';

import type { ApiError } from '../../library/api/http';
import { useAddReaction, useRemoveReaction, useRetryReaction } from '../api/reactions';
import { activeByTarget, targetKeyOf } from '../logic/reactions';

export interface ReactionTarget {
  readonly kind: ReactionTargetKind;
  readonly id: string;
}

export interface ReactionQueueState {
  readonly step: string;
  readonly since: number | null;
  readonly canForceSend: boolean;
  readonly held: boolean;
  readonly onForceSend: () => void;
}

interface ReactionProblem {
  readonly targetKey: string;
  readonly message: string;
}

interface ReactionsApi {
  readonly sessionId: string;
  readonly agent: string;
  readonly retired: boolean;
  readonly byTarget: ReadonlyMap<string, ReadonlyArray<ReactionView>>;
  readonly problem: ReactionProblem | null;
  readonly add: (target: ReactionTarget, emoji: string) => void;
  readonly remove: (reaction: ReactionView) => void;
  readonly retry: (reaction: ReactionView) => void;
  readonly jumpTo: (targetKey: string) => void;
}

const ReactionsContext = createContext<ReactionsApi | null>(null);
const ReactionQueueContext = createContext<ReactionQueueState | null>(null);

export const useReactions = (): ReactionsApi | null => useContext(ReactionsContext);
export const useReactionQueue = (): ReactionQueueState | null => useContext(ReactionQueueContext);

interface ReactionsProviderProps {
  readonly sessionId: string;
  readonly agent: string;
  readonly retired: boolean;
  readonly reactions: ReadonlyArray<ReactionView>;
  readonly queue: ReactionQueueState;
  readonly jumpTo: (targetKey: string) => void;
  readonly children: ReactNode;
}

export const ReactionsProvider = ({
  sessionId,
  agent,
  retired,
  reactions,
  queue,
  jumpTo,
  children,
}: ReactionsProviderProps): ReactElement => {
  const [problem, setProblem] = useState<ReactionProblem | null>(null);
  const addReaction = useAddReaction(sessionId);
  const removeReaction = useRemoveReaction();
  const retryReaction = useRetryReaction();
  const { mutate: add } = addReaction;
  const { mutate: remove } = removeReaction;
  const { mutate: retry } = retryReaction;
  const api = useMemo<ReactionsApi>(() => {
    const settle = (
      targetKey: string,
    ): { onSuccess: () => void; onError: (error: ApiError) => void } => ({
      onSuccess: (): void => setProblem(null),
      onError: (error: ApiError): void => setProblem({ targetKey, message: error.message }),
    });
    const keyOf = (reaction: ReactionView): string =>
      targetKeyOf(reaction.targetKind, reaction.targetId);
    return {
      sessionId,
      agent,
      retired,
      byTarget: activeByTarget(reactions),
      problem,
      add: (target, emoji): void =>
        add(
          { targetKind: target.kind, targetId: target.id, emoji },
          settle(targetKeyOf(target.kind, target.id)),
        ),
      remove: (reaction): void => remove(reaction, settle(keyOf(reaction))),
      retry: (reaction): void => retry(reaction, settle(keyOf(reaction))),
      jumpTo,
    };
  }, [sessionId, agent, retired, reactions, problem, add, remove, retry, jumpTo]);
  return (
    <ReactionsContext value={api}>
      <ReactionQueueContext value={queue}>{children}</ReactionQueueContext>
    </ReactionsContext>
  );
};
