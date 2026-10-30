import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test } from 'bun:test';

import { Markdown } from './Markdown';

afterEach(cleanup);

// Bug: agent-written HTML (a script, an onerror image, a styled div) is injected into the page
// instead of shown as text. Tier: High (untrusted input).
test('HTML an agent writes is shown as code and never becomes an element', () => {
  const { container } = render(
    <Markdown
      source={[
        'Run it:',
        '',
        '<div onclick="steal()">click me</div>',
        '',
        'Inline <img src=x onerror="steal()"> and <script>steal()</script> too.',
        '',
        '<script>',
        'steal();',
        '</script>',
      ].join('\n')}
    />,
  );

  expect(container.querySelector('script, img, iframe, style, [onclick], [onerror]')).toBeNull();
  // the markup is on screen, in the code style, so the reader sees what the agent wrote
  expect(screen.getByText('<img src=x onerror="steal()">').tagName).toBe('CODE');
  expect(screen.getByText('<script>').tagName).toBe('CODE');
  const blocks = [...container.querySelectorAll('pre code')].map((code) => code.textContent);
  expect(blocks).toContain('<script>\nsteal();\n</script>');
  expect(screen.getByText('<div onclick="steal()">click me</div>').tagName).toBe('CODE');
  expect(screen.getAllByText('html')).toHaveLength(2);
});

// Bug: a javascript: link or a remote image in agent markdown runs code or phones home the moment
// the answer renders. Tier: High (untrusted input).
test('a javascript: link has no address and an image is never loaded', () => {
  const { container } = render(
    <Markdown
      source={[
        '[run](javascript:steal())',
        '',
        '![tracker](https://evil.test/p.png)',
        '',
        '[docs](https://example.test/docs)',
      ].join('\n')}
    />,
  );

  expect(container.querySelector('img')).toBeNull();
  expect(screen.queryByRole('link', { name: 'run' })).toBeNull();
  expect(screen.getByText('run')).toBeTruthy();
  const docs = screen.getByRole('link', { name: 'docs' });
  expect(docs.getAttribute('href')).toBe('https://example.test/docs');
  expect(docs.getAttribute('rel')).toContain('noopener');
});
