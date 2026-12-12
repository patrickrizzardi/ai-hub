import type { ReactElement, ReactNode } from 'react';

import { Badge } from '@/components/ui/Badge';
import { Tooltip } from '@/components/ui/Tooltip';

/*
 * What the org chart's lines look like, as swatches with their meaning on hover. One place, so the
 * Design view's key, the Running view's key and the States view's cards never disagree.
 */

export const TIP_DELEGATE =
  "Delegate: work flows down. The delegate may ask its delegator, send a back brief and send a debrief up, never assign work up. A seat can have several leaders; a loop is refused. Draw it: drag from a seat's bottom handle onto another seat.";
export const TIP_CONSULT =
  "Consult: communication only, in any direction, including up and sideways. The arrowhead sits on the consultant, whose session is read-only, cannot dispatch and keeps memory across the exchange. Draw it: drag from a seat's side handle onto another seat.";
export const TIP_OBSERVE =
  "Observe: the observer reads what the watched agent says in its sessions, thinking included, and what you and other agents say to it. It can only send suggestions into those sessions; it cannot stop, change or dispatch anything. A seat can watch several agents. Draw it: hold Alt (Option on a Mac) and drag from a seat's side handle onto the seat to watch.";
export const TIP_TRANSITIVE =
  'Transitive delegate: a seat delegates to a seat further down through the one between, skipping the middle seat. It cannot coexist with a direct delegate line between the same pair. Parked; not available yet.';
export const TIP_MESSAGE =
  'A chevron moving along a line is a message, travelling in the direction it points.';

const swatch = 'h-2.5 w-[34px] flex-none overflow-visible';

export const DelegateSwatch = (): ReactElement => (
  <svg viewBox="0 0 34 10" className={swatch} aria-hidden="true">
    <path d="M1 5H24" className="stroke-line-delegate" strokeWidth="1.75" fill="none" />
    <path d="M23.5 1.5L32 5L23.5 8.5z" className="fill-line-delegate" />
    <circle cx="1.8" cy="5" r="2.2" className="fill-line-delegate" />
  </svg>
);

export const ConsultSwatch = (): ReactElement => (
  <svg viewBox="0 0 34 10" className={swatch} aria-hidden="true">
    <path
      d="M4.5 5H25"
      className="stroke-line-consult"
      strokeWidth="1.75"
      strokeDasharray="5 3.5"
      fill="none"
    />
    <path
      d="M24 1.8L31 5L24 8.2"
      className="stroke-line-consult"
      strokeWidth="1.6"
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <circle cx="2.4" cy="5" r="2.2" className="fill-region stroke-line-consult" strokeWidth="1.3" />
  </svg>
);

export const ObserveSwatch = (): ReactElement => (
  <svg viewBox="0 0 34 10" className={swatch} aria-hidden="true">
    <path
      d="M6 5H25"
      className="stroke-line-observe"
      strokeWidth="2"
      strokeDasharray="0.01 5"
      strokeLinecap="round"
      fill="none"
    />
    <path d="M24 5L28 1.6L32 5L28 8.4z" className="fill-line-observe" />
    <rect x="0" y="3" width="4.4" height="4.4" className="fill-line-observe" />
  </svg>
);

/** A message: a chevron on a grey line, in the colour of the line it travels. */
export const MessageSwatch = (): ReactElement => (
  <svg viewBox="0 0 34 10" className={swatch} aria-hidden="true">
    <path d="M1 5H33" className="stroke-dim" strokeWidth="1.25" />
    <path d="M14 0.5L23 5L14 9.5z" className="fill-line-delegate" />
  </svg>
);

export const TransitiveSwatch = (): ReactElement => (
  <svg viewBox="0 0 34 10" className={swatch} aria-hidden="true">
    <path
      d="M1 5H24"
      className="stroke-faint"
      strokeWidth="1.25"
      strokeDasharray="2 2"
      fill="none"
    />
    <path d="M23.5 1.5L32 5L23.5 8.5z" className="fill-faint" />
  </svg>
);

const legendItem = 'inline-flex cursor-help items-center gap-1.5 whitespace-nowrap';

export const LineLegend = ({
  transitive = false,
  hint,
}: {
  /** Also shows the parked transitive line. */
  readonly transitive?: boolean;
  readonly hint: ReactNode;
}): ReactElement => (
  <div className="flex min-h-[42px] flex-none flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-3 py-1.5 text-label text-dim">
    <Tooltip content={TIP_DELEGATE}>
      <span tabIndex={0} className={legendItem}>
        <DelegateSwatch />
        Delegate · blue, solid
      </span>
    </Tooltip>
    <Tooltip content={TIP_CONSULT}>
      <span tabIndex={0} className={legendItem}>
        <ConsultSwatch />
        Consult · purple, dashed
      </span>
    </Tooltip>
    <Tooltip content={TIP_OBSERVE}>
      <span tabIndex={0} className={legendItem}>
        <ObserveSwatch />
        Observe · teal, dotted
      </span>
    </Tooltip>
    {transitive ? (
      <Tooltip content={TIP_TRANSITIVE}>
        <span tabIndex={0} className="inline-flex cursor-help">
          <Badge tone="outline" className="[border-style:dashed] opacity-60">
            Transitive delegate · later
          </Badge>
        </span>
      </Tooltip>
    ) : null}
    <span className="flex-1" />
    <span className="text-faint">{hint}</span>
  </div>
);
