import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';

import type { SessionView } from './api/types';

export interface FollowedHandOff {
  /** Set on the visit that began with the switch: the session the open one replaced. */
  readonly handedOffFrom: string | null;
  readonly dismiss: () => void;
}

/**
 * Opens a session's successor the moment the open session's row says it has one
 * (`replacedBySessionId` arrives). Only a change seen on this page counts: a session opened already
 * handed off stays open, with its "Continued in" link, so the earlier session can still be read.
 * `handedOffFrom` is the earlier session while the successor's visit lasts, until dismissed or left.
 */
export const useFollowHandOff = (
  session: SessionView | undefined,
  selectedId: string | null,
): FollowedHandOff => {
  const [, setParams] = useSearchParams();
  const replacedWas = useRef(new Map<string, string | null>());
  const [followed, setFollowed] = useState<{
    readonly earlierId: string;
    readonly successorId: string;
  } | null>(null);
  const openId = session?.id;
  const replacedBy = session?.replacedBySessionId;
  useEffect(() => {
    if (openId === undefined || replacedBy === undefined) {
      return;
    }
    if (replacedWas.current.get(openId) === null && replacedBy !== null) {
      setFollowed({ earlierId: openId, successorId: replacedBy });
      setParams({ id: replacedBy });
    }
    replacedWas.current.set(openId, replacedBy);
  }, [openId, replacedBy, setParams]);
  // leaving the successor ends the visit the notice belongs to
  const previousSelectedId = useRef<string | null>(null);
  useEffect(() => {
    if (
      followed !== null &&
      previousSelectedId.current === followed.successorId &&
      selectedId !== followed.successorId
    ) {
      setFollowed(null);
    }
    previousSelectedId.current = selectedId;
  }, [followed, selectedId]);
  return {
    handedOffFrom:
      followed !== null && followed.successorId === selectedId ? followed.earlierId : null,
    dismiss: () => setFollowed(null),
  };
};
