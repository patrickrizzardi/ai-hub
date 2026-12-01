import { screen } from '@testing-library/react';

/**
 * The elements showing `text` in the transcript. The Contents outline lists the same messages; real
 * browsers hide it below a wide chat area, but happy-dom ignores that CSS, so a message "shown once"
 * is counted outside the contents nav.
 */
export const inTranscript = (text: string): Array<HTMLElement> =>
  screen
    .getAllByText(text)
    .filter((match) => match.closest('nav[aria-label="Session contents"]') === null);
