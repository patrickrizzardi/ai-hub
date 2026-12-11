import { describe, expect, test } from 'bun:test';

import { hubPathLinks } from './hubPathLinks';

interface MarkdownNode {
  type: string;
  value?: string;
  url?: string;
  children?: Array<MarkdownNode>;
}

const linkedPaths = (text: string): Array<string> => {
  const tree: MarkdownNode = {
    type: 'root',
    children: [{ type: 'paragraph', children: [{ type: 'text', value: text }] }],
  };
  hubPathLinks()(tree);
  return (tree.children?.[0]?.children ?? [])
    .filter((node) => node.type === 'link')
    .map((node) => node.url ?? '');
};

// Bug: a path pattern that is too loose links text that is not a hub page (a file path, another
// host's URL, the sentence's full stop), sending Chief to a dead page. Tier: High (parser of
// untrusted agent text).
describe('hubPathLinks', () => {
  const linked: Array<[string, string, Array<string>]> = [
    ['a pull page', 'see /projects/3/pulls/251 now', ['/projects/3/pulls/251']],
    ['a path ending the sentence', 'Open /inbox.', ['/inbox']],
    ['a path before a comma', '/board, then /org', ['/board', '/org']],
    ['a path with a query', 'go to /settings?tab=keys today', ['/settings?tab=keys']],
    ['a path in brackets', 'proof (/artifacts/0b1c-22) done', ['/artifacts/0b1c-22']],
    ['a path on its own', '/hub', ['/hub']],
  ];
  const left: Array<[string, string]> = [
    ['an unknown first word', 'cat /etc/passwd'],
    ['a relative path', 'edit src/projects/3'],
    ['a URL with a host', 'https://other.test/projects/3'],
    ['a protocol-relative URL', 'see //other.test/projects/3'],
    ['a home path', 'in ~/org/notes'],
    ['a route prefix of a longer word', 'the /projectsX page and /inboxes'],
    ['a route inside a longer path', '/var/lib/projects/3'],
  ];

  test.each(linked)('links %s', (_name, text, expected) => {
    expect(linkedPaths(text)).toEqual(expected);
  });

  test.each(left)('leaves %s as text', (_name, text) => {
    expect(linkedPaths(text)).toEqual([]);
  });
});
