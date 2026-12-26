import type { ReactElement } from 'react';

export const McpRefusalBox = ({ message }: { readonly message: string }): ReactElement => (
  <div
    role="alert"
    className="flex items-start gap-2.5 rounded-control bg-crit-soft px-3 py-2.5 text-ui leading-normal text-fg ring-1 ring-crit-edge ring-inset"
  >
    <span aria-hidden="true" className="font-bold text-crit">
      ✕
    </span>
    <span>{message}</span>
  </div>
);
