import { useEffect } from 'react';
import { useSearchParams } from 'react-router';

import type { OrgGroup } from '../api/types';

/** The address parameter that opens the chart with one group selected (`/org?group=<id>`). */
export const GROUP_PARAM = 'group';

/**
 * Selects the group the address names (a link from an agent's Projects tab), once the chart holds
 * it, then drops the parameter so a later click on the chart is not undone by it. A group the
 * chart does not have leaves the chart as it is.
 */
export const useOpenGroupFromAddress = (
  groups: ReadonlyArray<OrgGroup>,
  selectGroup: (groupId: number) => void,
): void => {
  const [params, setParams] = useSearchParams();
  const wanted = Number(params.get(GROUP_PARAM));
  const found = groups.some((group) => group.id === wanted);
  useEffect(() => {
    if (!found) {
      return;
    }
    selectGroup(wanted);
    const rest = new URLSearchParams(params);
    rest.delete(GROUP_PARAM);
    setParams(rest, { replace: true });
    // selectGroup is a fresh closure each render, so only the address decides when this runs
  }, [found, wanted]);
};
