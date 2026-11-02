import type { TaskView } from '@shared/validation/Board';

/* What the board and the Inbox both say about a card. */

/** A card blocked with the owner as the one who unblocks it: an approval waiting on him. */
export const isWaiting = (task: TaskView): boolean =>
  task.status === 'blocked' && task.blockedBy === 'patrick';

/** A link on a card that opens in the browser (https only), as opposed to a repo path with no viewer. */
export const isWebLink = (link: string): boolean => /^https:\/\//i.test(link);
