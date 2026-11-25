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

/** The filled square of Stop; amber where the verb is shown, so the glyph and the colour say Stop. */
export const StopGlyph = ({ size }: { readonly size: number }): ReactElement => (
  <svg width={size} height={size} viewBox="0 0 12 12" aria-hidden="true" className="flex-none">
    <rect x="2" y="2" width="8" height="8" rx="1" fill="currentColor" />
  </svg>
);

/** The cross of Kill; red where the verb is shown. */
export const KillGlyph = ({ size }: { readonly size: number }): ReactElement => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 12 12"
    aria-hidden="true"
    className="flex-none"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
  >
    <path d="M2.5 2.5l7 7M9.5 2.5l-7 7" />
  </svg>
);

/** The triangle-and-bar warning mark of the Kill dialog. */
export const WarnGlyph = ({ size }: { readonly size: number }): ReactElement => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 16 16"
    aria-hidden="true"
    className="flex-none"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinejoin="round"
    strokeLinecap="round"
  >
    <path d="M8 1.8l6.6 11.6H1.4z" />
    <path d="M8 6.3v3.4M8 11.6v.1" />
  </svg>
);
