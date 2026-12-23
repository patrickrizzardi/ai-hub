import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, test } from 'bun:test';
import { MemoryRouter, Route, Routes } from 'react-router';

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

// Bug: an agent's prompt marked into sections with bare tags (`<role>` … `</role>`) renders as a dozen html code blocks with its text and lists trapped inside them. Tier: High (the HTML-as-text path for untrusted input).
test('a section tag on its own line is a tag label and the text between tags reads as markdown', () => {
  const { container } = render(
    <Markdown
      source={[
        '<role>',
        'You are the **chief of staff**.',
        '</role>',
        '',
        '<personality>',
        'Four characters:',
        '- **Donna**: command',
        '- **Harley**: the mouth',
        '</personality>',
        '',
        '```xml',
        '<role>',
        'kept as written',
        '</role>',
        '```',
        '',
        '<div>',
        'a real element stays code',
        '</div>',
      ].join('\n')}
    />,
  );

  // the tags are labels, never elements, and the prose and the list between them are markdown
  expect(screen.getByText('<role>').tagName).toBe('CODE');
  expect(screen.getByText('</personality>').tagName).toBe('CODE');
  expect(container.querySelector('role, personality')).toBeNull();
  expect(screen.getByText('chief of staff').tagName).toBe('STRONG');
  expect(screen.getAllByRole('listitem')).toHaveLength(2);
  // one code block for the fence, kept whole, and one for the real HTML element: nothing else
  const blocks = [...container.querySelectorAll('pre')].map((block) => block.textContent);
  expect(blocks).toEqual([
    '<role>\nkept as written\n</role>',
    '<div>\na real element stays code\n</div>',
  ]);
});

// Bug: a ```diff block an agent writes in chat shows as flat text, so the reader cannot tell removed
// from added lines the way the Inbox diff shows them. Tier: Medium (user flow).
test('a diff block marks removed and added lines and leaves other blocks as written', () => {
  render(
    <Markdown
      source={[
        '```diff',
        '@@ -1,2 +1,2 @@',
        '-const limit = 5',
        '+const limit = 50',
        '```',
        '',
        '```bash',
        '-not a diff',
        '```',
      ].join('\n')}
    />,
  );

  const diff = screen.getByRole('table', { name: 'Diff' });
  expect(within(diff).getByRole('row', { name: /Removed: const limit = 5$/ })).toBeTruthy();
  expect(within(diff).getByRole('row', { name: /Added: const limit = 50$/ })).toBeTruthy();
  expect(screen.getByText('-not a diff').tagName).toBe('CODE');
});

// Bug: an agent's bare hub path (/projects/3/pulls/251) in chat is dead text, so Chief cannot click
// to a proof page. Tier: Medium (user flow).
test('a bare hub path is a link to that page, and code and other paths are left as written', () => {
  const artifactId = '0b1c2d3e-4f50-4617-8899-aabbccddeeff';
  const { container } = render(
    <Markdown
      source={[
        `Proof: /projects/3/pulls/251 and /artifacts/${artifactId}.`,
        '',
        'In code: `/projects/3/pulls/251`',
        '',
        '```',
        '/projects/3/pulls/251',
        '```',
        '',
        'Not hub pages: src/projects/3, https://other.test/projects/3 and /etc/passwd',
      ].join('\n')}
    />,
  );

  const pull = screen.getByRole('link', { name: '/projects/3/pulls/251' });
  expect(pull.getAttribute('href')).toBe('/projects/3/pulls/251');
  expect(pull.getAttribute('target')).toBe('_blank');
  expect(screen.getByRole('link', { name: `/artifacts/${artifactId}` }).getAttribute('href')).toBe(
    `/artifacts/${artifactId}`,
  );
  const links = screen.getAllByRole('link').map((link) => link.getAttribute('href'));
  expect(links).toEqual([
    '/projects/3/pulls/251',
    `/artifacts/${artifactId}`,
    'https://other.test/projects/3',
  ]);
  expect(container.querySelectorAll('code a, pre a')).toHaveLength(0);
});

// Bug: a pull request's proof page or an artifact opens over the conversation and loses it, a
// board link opens in a new tab instead of inside the app, or a `//host` link is taken for a hub
// page. Tier: Medium (user flow).
test('a PR or artifact link opens a new tab, another hub link moves inside the app, and a //host link opens a new tab', () => {
  render(
    <MemoryRouter initialEntries={['/sessions/1']}>
      <Routes>
        <Route
          path="/sessions/1"
          element={
            <Markdown source="Proof: /projects/3/pulls/251, /artifacts/0f6e1c2a-aaaa-4bbb-8ccc-123456789abc and /board, and [out](//other.test/x)" />
          }
        />
        <Route path="/board" element={<p>board page</p>} />
      </Routes>
    </MemoryRouter>,
  );

  expect(screen.getByRole('link', { name: 'out' }).getAttribute('target')).toBe('_blank');
  for (const name of ['/projects/3/pulls/251', '/artifacts/0f6e1c2a-aaaa-4bbb-8ccc-123456789abc']) {
    expect(screen.getByRole('link', { name }).getAttribute('target')).toBe('_blank');
  }
  fireEvent.click(screen.getByRole('link', { name: '/board' }));
  expect(screen.getByText('board page')).toBeTruthy();
});

test('a double-click on inline code selects the whole span and leaves other clicks alone', () => {
  render(<Markdown source="Use `reviewline-ghcr-read` now, or `other-token`." />);
  const span = screen.getByText('reviewline-ghcr-read');

  expect(fireEvent.mouseDown(span, { detail: 1 })).toBe(true);
  expect(window.getSelection()?.toString()).toBe('');

  expect(fireEvent.mouseDown(span, { detail: 2 })).toBe(false);
  expect(window.getSelection()?.toString()).toBe('reviewline-ghcr-read');
});

test('a tick or box emoji and a real task item become checklist items with no bullet, plain bullets keep theirs', () => {
  const { container } = render(
    <Markdown
      size="chat"
      source={[
        '- ☑️ Dev restored: `one_sign_in` off',
        '- ✅ Admin sign-in once',
        '- ⬜ Seed run on dev',
        '- [x] Real task item',
        '- [ ] Real open item',
        '- ❌ Failed stays emoji',
        '- A plain bullet',
      ].join('\n')}
    />,
  );

  const items = screen.getAllByRole('listitem');
  expect(items.map((item) => item.textContent.replace(/\s+/g, ' '))).toEqual([
    'Done: Dev restored: one_sign_in off',
    'Done: Admin sign-in once',
    'Not done: Seed run on dev',
    'Done: Real task item',
    'Not done: Real open item',
    '❌ Failed stays emoji',
    'A plain bullet',
  ]);
  expect(container.querySelector('input')).toBeNull();
  expect(items[0]?.className).toContain('list-none');
  expect(items[6]?.className).not.toContain('list-none');
  expect(container.querySelector('ul[data-checklist]')).toBeNull();
});

test('a list of only checklist items hangs its marks, a nested one stays inside', () => {
  const { container } = render(
    <Markdown
      size="chat"
      source={['- ✅ One', '- ⬜ Two', '', 'Prose', '', '- Plain', '  - ✅ Nested'].join('\n')}
    />,
  );

  expect(container.querySelectorAll('ul[data-checklist]')).toHaveLength(2);
  expect(screen.getByText('Plain').closest('ul')?.hasAttribute('data-checklist')).toBe(false);
});
