import type { ReactElement } from 'react';

import { Icon } from '@/components/ui/Icon';

import type { ShareRefusal as Refusal } from '../logic/sharedMedia';

export const ShareRefusal = ({
  refusal,
  agentName,
}: {
  readonly refusal: Refusal;
  readonly agentName: string;
}): ReactElement => (
  <div className="min-w-0 pl-6 max-sm:pl-0">
    <div
      role="status"
      className="flex w-full max-w-[420px] items-start gap-2.5 rounded-control bg-crit-soft px-3 py-2.5 text-ui leading-[1.4] text-fg ring-1 ring-crit-edge ring-inset"
    >
      <Icon name="close" size={14} className="mt-px flex-none text-crit" />
      <div className="min-w-0">
        <b className="font-semibold [overflow-wrap:anywhere]">{refusal.name}</b> · {refusal.reason}
        {refusal.overLimit ? (
          <span className="mt-0.5 block text-prose">
            {agentName} was told and can share a smaller one.
          </span>
        ) : null}
      </div>
    </div>
  </div>
);
