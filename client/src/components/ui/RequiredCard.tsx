import type { ReactElement, ReactNode } from 'react';

import { Badge } from './Badge';

interface RequiredCardProps {
  /** The heading's id, for the card's `aria-labelledby`. */
  readonly id: string;
  /** What is missing: "No Claude account yet", "Claude · Work has no token". */
  readonly title: string;
  /** What stops working until it is added. */
  readonly description: ReactNode;
  /** The one way to add it, usually a primary Button. */
  readonly action: ReactNode;
}

/**
 * A dashed amber card in place of something the hub needs and does not have yet: the gap, a
 * "Required" tag, what it blocks, and the one action that fills it.
 */
export const RequiredCard = ({
  id,
  title,
  description,
  action,
}: RequiredCardProps): ReactElement => (
  <article
    aria-labelledby={id}
    className="flex flex-col items-start gap-3 rounded-control border border-dashed border-warn-edge bg-warn-wash px-4 py-3.5"
  >
    <div className="flex flex-wrap items-center gap-2">
      <h4 id={id} className="m-0 text-row leading-[1.3] font-medium">
        {title}
      </h4>
      <Badge tone="warn" size="sm">
        Required
      </Badge>
    </div>
    <p className="m-0 text-label leading-[1.45] text-prose">{description}</p>
    {action}
  </article>
);
