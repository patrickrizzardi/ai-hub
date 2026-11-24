import type { ReactElement } from 'react';

/** The filled pause and play marks of the Pause all frame; they take the colour of the text. */
export const PauseGlyph = ({ size }: { readonly size: number }): ReactElement => (
  <svg width={size} height={size} viewBox="0 0 12 12" aria-hidden="true" className="flex-none">
    <rect x="2" y="1.5" width="2.8" height="9" rx=".6" fill="currentColor" />
    <rect x="7.2" y="1.5" width="2.8" height="9" rx=".6" fill="currentColor" />
  </svg>
);

export const PlayGlyph = ({ size }: { readonly size: number }): ReactElement => (
  <svg width={size} height={size} viewBox="0 0 12 12" aria-hidden="true" className="flex-none">
    <path d="M3 1.6v8.8L10.2 6z" fill="currentColor" />
  </svg>
);
