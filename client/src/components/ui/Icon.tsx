import type { ReactElement } from 'react';

import { cx } from '@/lib/cx';

/** Line icons drawn on a 24px grid, the paths taken from the mockup's icon set. */
const paths = {
  hubRing: <circle cx="12" cy="12" r="6.5" strokeWidth="3.2" />,
  hub: (
    <>
      <circle cx="12" cy="12" r="3" />
      <ellipse cx="12" cy="12" rx="9.5" ry="4" transform="rotate(-20 12 12)" />
    </>
  ),
  library: (
    <>
      <path d="M4 4h4v16H4zM10 4h4v16h-4z" />
      <path d="M16.5 5l3.5 1-3.6 14-3.4-1" />
    </>
  ),
  org: (
    <>
      <rect x="9" y="3" width="6" height="5" rx="1" />
      <rect x="3" y="16" width="6" height="5" rx="1" />
      <rect x="15" y="16" width="6" height="5" rx="1" />
      <path d="M12 8v4M6 16v-4h12v4" />
    </>
  ),
  projects: <path d="M3 7h7l2 2h9v10H3z" />,
  chat: <path d="M4 5h16v11H9l-5 4z" />,
  session: (
    <>
      <path d="M4 5h16v11H9l-5 4z" />
      <path d="M8 9h8M8 12h5" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="6" />
      <path d="M20 20l-4.5-4.5" />
    </>
  ),
  chevron: <path d="M9 6l6 6-6 6" />,
  more: <path d="M5 12h.01M12 12h.01M19 12h.01" strokeWidth="3" />,
  // three lines of different lengths: a list of jump points, the session's contents
  contents: <path d="M4 7h16M4 12h16M4 17h10" />,
  close: <path d="M6 6l12 12M18 6L6 18" />,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  plus: <path d="M12 5v14M5 12h14" />,
  minus: <path d="M6 12h12" />,
  edit: (
    <>
      <path d="M4 20h4L19 9l-4-4L4 16z" />
      <path d="M13 7l4 4" />
    </>
  ),
  user: (
    <>
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6" />
    </>
  ),
  agent: <path d="M12 3l8 4.5v9L12 21l-8-4.5v-9zM12 12l8-4.5M12 12v9M12 12L4 7.5" />,
  file: <path d="M6 3h9l4 4v14H6zM14 3v5h5" />,
  terminal: <path d="M4 6l5 5-5 5M11 17h9" />,
  bulb: <path d="M12 3a6 6 0 0 0-3 11v3h6v-3a6 6 0 0 0-3-11zM10 21h4" />,
  inbox: (
    <>
      <path d="M3 13l3-8h12l3 8v6H3z" />
      <path d="M3 13h5l1 2h6l1-2h5" />
    </>
  ),
  send: <path d="M4 12l16-7-6 15-2.5-6z" />,
  // three bars on a baseline: the Usage page
  usage: <path d="M4 20V10M10 20V4M16 20v-7M21 20H3" />,
  // an open book: the lessons after action reviews wrote
  lessons: (
    <>
      <path d="M3.75 5.25c3-1.2 5.7-1.2 8.25.75 2.55-1.95 5.25-1.95 8.25-.75v13.5c-3-1.2-5.7-1.2-8.25.75-2.55-1.95-5.25-1.95-8.25-.75Z" />
      <path d="M12 6v13.5" />
    </>
  ),
  // a sheet with a folded corner and two lines of text: an agent's note
  notes: (
    <>
      <path d="M4.5 3.75h11.25L19.5 7.5v12.75h-15Z" />
      <path d="M15.75 3.75V7.5h3.75M8.25 11.25h7.5M8.25 15h5.25" />
    </>
  ),
  // a lidded box: archive a note, which is kept and can be restored
  archive: (
    <>
      <rect x="3" y="4.5" width="18" height="4.5" rx="0.9" />
      <path d="M4.5 9v10.5h15V9M9.75 13.5h4.5" />
    </>
  ),
  // an arrow turning back: bring an archived note back
  restore: (
    <>
      <path d="M4.5 12a7.5 7.5 0 1 0 2.4-5.55" />
      <path d="M4.5 3.75v4.5h4.5" />
    </>
  ),
  board: (
    <>
      <path d="M4 4h16v16H4z" />
      <path d="M9.5 4v16M14.5 4v16" />
    </>
  ),
  settings: (
    <>
      <path d="M4 7h9M17 7h3M4 17h3M11 17h9" />
      <circle cx="15" cy="7" r="2" />
      <circle cx="9" cy="17" r="2" />
    </>
  ),
  warn: (
    <>
      <path d="M12 3l10 18H2z" />
      <path d="M12 10v5M12 18v.5" />
    </>
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v6M12 7.5v.5" />
    </>
  ),
  // a padlock: what the hub keeps sealed
  lock: (
    <>
      <rect x="5" y="11" width="14" height="9" rx="1.5" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
    </>
  ),
  // the same padlock with its shackle lifted: a root VS Code can write to
  unlock: (
    <>
      <rect x="5" y="11" width="14" height="9" rx="1.5" />
      <path d="M8 11V8a4 4 0 0 1 7.6-1.7" />
    </>
  ),
  key: (
    <>
      <circle cx="8" cy="15" r="4" />
      <path d="M11 12l8-8M16 7l2 2" />
    </>
  ),
  // a terminal window: what a project's sessions run with
  console: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="1.5" />
      <path d="M7 10l3 2-3 2M13 14h4" />
    </>
  ),
  // a file with an arrow into it: bring a file in
  upload: (
    <>
      <path d="M14 3H7a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V7z" />
      <path d="M14 3v4h4M12 17v-6M9.5 13.5L12 11l2.5 2.5" />
    </>
  ),
  publish: <path d="M12 16.5V3.75M6.75 9 12 3.75 17.25 9M3.75 15.75v4.5h16.5v-4.5" />,
  // a stack of disks: the databases and caches the hub runs
  database: (
    <>
      <ellipse cx="12" cy="6" rx="7" ry="3" />
      <path d="M5 6v12c0 1.7 3.1 3 7 3s7-1.3 7-3V6" />
      <path d="M5 12c0 1.7 3.1 3 7 3s7-1.3 7-3" />
    </>
  ),
  play: <path d="M8 5.5l10 6.5-10 6.5z" />,
  stop: <rect x="7" y="7" width="10" height="10" rx="1" />,
  pause: <path d="M9 6v12M15 6v12" />,
  // an arrow straight down: follow a log to its newest line
  down: <path d="M12 5v14M6 13l6 6 6-6" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="M12 8v4l2.5 1.5" />
    </>
  ),
  // two sheets, one over the other: copy to the clipboard
  copy: (
    <>
      <rect x="9" y="9" width="11" height="11" rx="1.5" />
      <path d="M5 15V5a1 1 0 0 1 1-1h10" />
    </>
  ),
  // a box with an arrow leaving it: the link opens another site
  external: <path d="M14 5h5v5M19 5l-8 8M17 14v5H5V7h5" />,
  // three stacked sheets: the toolchains an agent can run
  layers: (
    <>
      <path d="M12 4l9 4.5-9 4.5-9-4.5z" />
      <path d="M3 12.5l9 4.5 9-4.5" />
      <path d="M3 16.5l9 4.5 9-4.5" />
    </>
  ),
  // images in a chat (docs/mockups/chat-images.html)
  clip: (
    <path d="M20 11.5l-7.8 7.8a5 5 0 0 1-7.1-7.1l8.2-8.2a3.4 3.4 0 0 1 4.8 4.8l-8.1 8.1a1.7 1.7 0 0 1-2.4-2.4l7.4-7.4" />
  ),
  image: (
    <>
      <rect x="3.5" y="5" width="17" height="14" rx="1.5" />
      <circle cx="9" cy="10" r="1.6" />
      <path d="M4 17l5-4.5 4 3.5 3-2.5 4 3.5" />
    </>
  ),
  media: (
    <>
      <rect x="3.5" y="7" width="13" height="11" rx="1.5" />
      <path d="M7.5 4h11.5a1.5 1.5 0 0 1 1.5 1.5v9" />
      <path d="M8.5 10.2v4.6l4-2.3z" />
    </>
  ),
  grid: (
    <>
      <rect x="4" y="4" width="7" height="7" rx="1" />
      <rect x="13" y="4" width="7" height="7" rx="1" />
      <rect x="4" y="13" width="7" height="7" rx="1" />
      <rect x="13" y="13" width="7" height="7" rx="1" />
    </>
  ),
  download: <path d="M12 4v11M7 10l5 5 5-5M5 20h14" />,
  fullscreen: <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />,
  exitFullscreen: <path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" />,
  left: <path d="M15 5l-7 7 7 7" />,
  right: <path d="M9 5l7 7-7 7" />,
  jump: <path d="M7 17L17 7M9 7h8v8" />,
  // an arrow turning back on itself: try again
  retry: (
    <>
      <path d="M20 12a8 8 0 1 1-2.6-5.9" />
      <path d="M20 4v5h-5" />
    </>
  ),
  // artifacts and the markup tools (docs/mockups/artifacts.html)
  art: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M3 8h18M8 14.5l3 2.5 5-6" />
    </>
  ),
  html: <path d="M8 8l-4 4 4 4M16 8l4 4-4 4M13.5 6l-3 12" />,
  markdown: (
    <>
      <rect x="2.5" y="5" width="19" height="14" rx="2" />
      <path d="M6 15V9l3 3 3-3v6M16 9v6M14 13l2 2 2-2" />
    </>
  ),
  pointer: <path d="M5 3l14 7-6 2-2 6z" />,
  // an artifact's versions as tabs, or side by side (docs/mockups/artifact-tabs.html)
  tabs: (
    <>
      <rect x="3" y="7" width="18" height="13" rx="1.5" />
      <path d="M3 7V5.5A1.5 1.5 0 014.5 4H10v3" />
    </>
  ),
  columns: (
    <>
      <rect x="3" y="4" width="5" height="16" rx="1" />
      <rect x="9.5" y="4" width="5" height="16" rx="1" />
      <rect x="16" y="4" width="5" height="16" rx="1" />
    </>
  ),
  circle: <ellipse cx="12" cy="12" rx="9" ry="6.5" />,
  arrow: <path d="M5 19L19 5M10 5h9v9" />,
  freehand: <path d="M3 16c3-6 5-8 7-5s3 6 6 2 3-7 5-6" />,
  pin: (
    <>
      <path d="M12 21s-7-6-7-11a7 7 0 0 1 14 0c0 5-7 11-7 11z" />
      <path d="M9 10h6" />
    </>
  ),
  eye: (
    <>
      <path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  trash: <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />,
  // where a rule or runbook applies, and how it is loaded
  globe: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18" />
    </>
  ),
  bolt: <path d="M13 3L5 14h6l-1 7 8-11h-6z" />,
  spark: (
    <>
      <circle cx="12" cy="12" r="3.5" />
      <path d="M12 3v2.5M12 18.5V21M3 12h2.5M18.5 12H21M5.6 5.6l1.8 1.8M16.6 16.6l1.8 1.8M5.6 18.4l1.8-1.8M16.6 7.4l1.8-1.8" />
    </>
  ),
  list: <path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01" />,
  users: (
    <>
      <circle cx="9" cy="8.5" r="3" />
      <path d="M3 19c.6-3.3 3-4.7 6-4.7s5.4 1.4 6 4.7" />
      <circle cx="17" cy="9.5" r="2.3" />
      <path d="M16.5 14.4c2.4 0 4 1.2 4.5 4" />
    </>
  ),
  door: (
    <>
      <path d="M5 21V3h9v18M3 21h18" />
      <path d="M14 3l4 2v16" />
      <circle cx="11.5" cy="12.5" r=".6" />
    </>
  ),
  shield: <path d="M12 3l7 3v5.5c0 4.5-3 8-7 9.5-4-1.5-7-5-7-9.5V6z" />,
  branch: (
    <>
      <circle cx="6.5" cy="5.5" r="2" />
      <circle cx="6.5" cy="18.5" r="2" />
      <circle cx="17.5" cy="8" r="2" />
      <path d="M6.5 7.5v9M17.5 10c0 4.5-11 3-11 6.5" />
    </>
  ),
  checkCircle: (
    <>
      <circle cx="12" cy="12" r="9.5" />
      <path d="M7.5 12.3l3 3 6-6.5" />
    </>
  ),
  crossCircle: (
    <>
      <circle cx="12" cy="12" r="9.5" />
      <path d="M8.5 8.5l7 7M15.5 8.5l-7 7" />
    </>
  ),
  repo: (
    <>
      <path d="M5 4h13v14H6.5A1.5 1.5 0 0 0 5 19.5z" />
      <path d="M5 19.5A1.5 1.5 0 0 1 6.5 18H18" />
    </>
  ),
  userPlus: (
    <>
      <circle cx="9" cy="8" r="3.5" />
      <path d="M2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6" />
      <path d="M19 8v6M16 11h6" />
    </>
  ),
  userGuest: (
    <>
      <circle cx="9" cy="8.25" r="3.75" />
      <path d="M2.7 20.7c.9-4 3.3-6.15 6.3-6.15 1.5 0 2.85.45 3.9 1.35" />
      <path d="M16.5 14.1a2.4 2.4 0 1 1 3.3 2.25c-.75.3-1.05.9-1.05 1.65M18.75 21v.15" />
    </>
  ),
  commit: (
    <>
      <circle cx="12" cy="12" r="3.5" />
      <path d="M2 12h6.5M15.5 12H22" />
    </>
  ),
  react: (
    <>
      <path d="M20 12.5a8.5 8.5 0 1 1-8.5-8.5" />
      <path d="M8.5 14.5c.8 1.4 1.9 2 3 2s2.2-.6 3-2M9 10h.01M14 10h.01" />
      <path d="M19 2.5v5M16.5 5h5" />
    </>
  ),
  unfold: (
    <path d="M12 2.25v6M8.25 5.25 12 1.5l3.75 3.75M12 21.75v-6M8.25 18.75 12 22.5l3.75-3.75M4.5 12h15" />
  ),
  fold: (
    <path d="M12 1.5v6M8.25 3.75 12 7.5l3.75-3.75M12 22.5v-6M8.25 20.25 12 16.5l3.75 3.75M4.5 12h15" />
  ),
  prOpen: (
    <>
      <circle cx="12" cy="12" r="3.3" />
      <path d="M12 2.25v6.45M12 15.3v6.45" />
    </>
  ),
  prDraft: <circle cx="12" cy="12" r="9" strokeDasharray="3.6 3" />,
  prMerged: (
    <>
      <circle cx="6.75" cy="5.25" r="2.4" />
      <circle cx="6.75" cy="18.75" r="2.4" />
      <circle cx="17.25" cy="12.75" r="2.4" />
      <path d="M6.75 7.65v8.7M6.75 8.25c0 3.9 3.6 4.5 8.1 4.5" />
    </>
  ),
  prClosed: (
    <>
      <circle cx="6.75" cy="5.25" r="2.4" />
      <circle cx="6.75" cy="18.75" r="2.4" />
      <path d="M6.75 7.65v8.7M15 9l4.5 4.5M19.5 9 15 13.5" />
    </>
  ),
  pauseCircle: (
    <>
      <circle cx="12" cy="12" r="9.75" />
      <path d="M9.75 8.25v7.5M14.25 8.25v7.5" />
    </>
  ),
  minusCircle: (
    <>
      <circle cx="12" cy="12" r="9.75" />
      <path d="M8.25 12h7.5" />
    </>
  ),
} as const;

export type IconName = keyof typeof paths;

interface IconProps {
  readonly name: IconName;
  /** Pixel size; the mockup uses 15, 16 and 18. */
  readonly size?: number;
  /** The line weight; the mockup draws a check mark heavier than the rest. */
  readonly strokeWidth?: number;
  readonly className?: string;
}

/** Decorative: the control that holds it carries the accessible name. */
export const Icon = ({
  name,
  size = 18,
  strokeWidth = 1.6,
  className,
}: IconProps): ReactElement => (
  <svg
    aria-hidden="true"
    viewBox="0 0 24 24"
    width={size}
    height={size}
    fill="none"
    stroke="currentColor"
    strokeWidth={strokeWidth}
    strokeLinecap="round"
    strokeLinejoin="round"
    className={cx('flex-none', className)}
  >
    {paths[name]}
  </svg>
);
