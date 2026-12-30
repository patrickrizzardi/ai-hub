import { expect, test } from 'bun:test';

import { describeElement, locateElement } from '../../../../../hub-share/viewerMarks/frameReporter';

// Bug: a mark on an empty area of an html frame lands on the html element, whose text includes the
// injected reporter script, so the "Points at" snippet (sent to agents) was script source. This is
// the hub-share viewer's copy of the reporter; its tsconfig and test DOM live here with the client.
// Tier: Medium (what the owner's feedback says it points at).
test('hub-share: the empty page is described by its page text, never the reporter script', () => {
  document.head.innerHTML = '<script type="text/plain">const viewer = window.parent;</script>';
  document.body.innerHTML = '<style>p { color: red }</style><p>Pricing plans</p>';
  const page = document.documentElement;
  expect(describeElement(page).snippet).toBe('Pricing plans');
  expect(locateElement('html', 'Pricing plans', describeElement)).toBe(page);
});
