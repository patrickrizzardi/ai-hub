import { useState } from 'react';

import { cx } from '@/lib/cx';
import { BELOW_DESKTOP_QUERY, useMediaQuery } from '@/lib/useMediaQuery';

import type { RailPrefs } from './railPlacement';
import type { ProjectSection } from './sections';
import { readRailPrefs, writeRailPrefs } from './railPlacement';

/** The width at and below which the rail stacks above the project instead of beside it. */
const STACKED_QUERY = '(max-width: 1040px)';

/** How the page lays the project rail out for the section it shows. */
export interface EditorRail {
  /** The rail hides behind a tab: on the Editor, where it is beside the project. */
  readonly tabbed: boolean;
  /** The rail is out of the layout (tabbed, and closed). */
  readonly hidden: boolean;
  readonly bounded: boolean;
  readonly open: boolean;
  /** The page grid's columns and classes: the rail's column goes while it is hidden. */
  readonly columns: string;
  readonly className: string;
  /** Where the tab sits in its range, 0 to 1. */
  readonly fraction: number;
  readonly toggle: () => void;
  readonly move: (fraction: number) => void;
}

/**
 * The Editor tab's project rail: closed by default and remembered in this browser, with the tab's
 * height, across projects. `openSection` is the open project's section, null when none; other
 * sections keep the always-open rail and stacked layouts have no tab.
 */
export const useEditorRail = (openSection: ProjectSection | null): EditorRail => {
  const [prefs, setPrefs] = useState<RailPrefs>(readRailPrefs);
  const stacked = useMediaQuery(STACKED_QUERY);
  const belowDesktop = useMediaQuery(BELOW_DESKTOP_QUERY);
  const change = (difference: Partial<RailPrefs>): void => {
    const next = { ...prefs, ...difference };
    setPrefs(next);
    writeRailPrefs(next);
  };
  const tabbed = openSection === 'editor' && !stacked;
  const bounded = openSection === 'sessions' && belowDesktop;
  const hidden = bounded || (tabbed && !prefs.open);
  return {
    tabbed,
    hidden,
    bounded,
    columns: hidden ? 'minmax(0,1fr)' : '248px minmax(0,1fr)',
    className: cx(
      'relative max-[1040px]:grid-cols-1',
      !bounded && 'max-[1040px]:h-auto',
      !hidden && 'max-[1360px]:grid-cols-[232px_minmax(0,1fr)]',
    ),
    open: prefs.open,
    fraction: prefs.fraction,
    toggle: () => change({ open: !prefs.open }),
    move: (fraction) => change({ fraction }),
  };
};
